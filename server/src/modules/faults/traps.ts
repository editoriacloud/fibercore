/**
 * SNMP trap receiver (FR-FLT-001, poller role). Traps are matched to an OLT
 * by source address (its management host, or `driver_settings.trap_source`);
 * traps from anything else are dropped. Each trap is recorded as an event and
 * makes the OLT's next status poll happen now, so ONU and OLT state changes
 * reach FiberCore within seconds whatever the vendor's trap format: the poll,
 * not the trap text, decides the state (vendor trap decoders can refine it).
 */
import { sql } from 'kysely';
import netSnmp from 'net-snmp';
import type { Database } from '../../platform/db.ts';
import { enqueue } from '../../platform/jobs.ts';
import { recordEvent, type Severity } from './engine.ts';

export type Notification = { pdu: { type: number; varbinds?: { oid: string; value: unknown }[]; enterprise?: string; genericTrap?: number; specificTrap?: number }; rinfo: { address: string; port: number } };

const TRAP_OID = '1.3.6.1.6.3.1.1.4.1.0';
/** Standard traps (SNMPv2-MIB / IF-MIB) and v1 generic codes. */
const STANDARD: Record<string, { type: string; severity: Severity }> = {
  '1.3.6.1.6.3.1.1.5.1': { type: 'olt.restarted', severity: 'warning' }, '1.3.6.1.6.3.1.1.5.2': { type: 'olt.restarted', severity: 'warning' },
  '1.3.6.1.6.3.1.1.5.3': { type: 'olt.link_down', severity: 'minor' }, '1.3.6.1.6.3.1.1.5.4': { type: 'olt.link_up', severity: 'info' },
};
const GENERIC = ['1.3.6.1.6.3.1.1.5.1', '1.3.6.1.6.3.1.1.5.2', '1.3.6.1.6.3.1.1.5.3', '1.3.6.1.6.3.1.1.5.4'];

export function classify(n: Notification): { oid: string; type: string; severity: Severity } {
  const vb = n.pdu.varbinds ?? [];
  let oid = String(vb.find((v) => v.oid === TRAP_OID)?.value ?? '');
  if (!oid && n.pdu.genericTrap !== undefined) oid = n.pdu.genericTrap < 4 ? GENERIC[n.pdu.genericTrap]! : `${n.pdu.enterprise ?? ''}.0.${n.pdu.specificTrap ?? 0}`;
  return { oid, ...(STANDARD[oid] ?? { type: 'olt.trap', severity: 'info' as Severity }) };
}

export interface TrapStats { received: number; unknown_source: number; dropped: number; recorded: number }

/**
 * Trap handling shared by the local receiver and traps forwarded by remote
 * collectors. With tenantId, only that tenant's OLTs match (a collector
 * belongs to one tenant).
 */
export function trapHandler(db: Database, log: { warn(o: object, m?: string): void }, tenantId: string | null = null) {
  const stats: TrapStats = { received: 0, unknown_source: 0, dropped: 0, recorded: 0 };
  const cache = new Map<string, { at: number; olt: { id: string; tenant_id: string; status_cap: boolean } | null }>();
  const window = new Map<string, { start: number; n: number }>();
  let unknownLogged = 0;

  const oltFor = async (ip: string) => {
    const c = cache.get(ip);
    if (c && Date.now() - c.at < 60_000) return c.olt;
    const olt = await db.system(async (tx) => (await sql<{ id: string; tenant_id: string; status_cap: boolean }>`SELECT id, tenant_id, coalesce(capabilities->'onu.status.read'->>'support', 'none') <> 'none' AS status_cap
        FROM inv.olt WHERE deleted_at IS NULL ${tenantId ? sql`AND tenant_id = ${tenantId}` : sql``} AND lifecycle IN ('staging', 'active', 'maintenance') AND (mgmt_host = ${ip} OR driver_settings->>'trap_source' = ${ip}) ORDER BY created_at LIMIT 1`.execute(tx)).rows[0] ?? null);
    cache.set(ip, { at: Date.now(), olt });
    return olt;
  };

  const handle = async (n: Notification) => {
    stats.received++;
    const olt = await oltFor(n.rinfo.address);
    if (!olt) {
      stats.unknown_source++;
      if (Date.now() - unknownLogged > 60_000) { unknownLogged = Date.now(); log.warn({ source: n.rinfo.address }, 'SNMP trap from an address that is no OLT; dropped (set driver_settings.trap_source if the OLT sends from another address)'); }
      return;
    }
    // At most 50 recorded traps per OLT per 10 s; a storm still triggers its poll.
    const w = window.get(olt.id);
    const now = Date.now();
    const busy = w && now - w.start < 10_000 && w.n >= 50;
    if (!w || now - w.start >= 10_000) window.set(olt.id, { start: now, n: 1 }); else w.n++;
    const c = classify(n);
    await db.tenant(olt.tenant_id, async (tx) => {
      if (busy) stats.dropped++;
      else {
        await recordEvent(tx, { tenantId: olt.tenant_id, objectType: 'olt', objectId: olt.id, oltId: olt.id, type: c.type, severity: c.severity, source: 'trap',
          attributes: { trap_oid: c.oid }, raw: (n.pdu.varbinds ?? []).slice(0, 20).map((v) => ({ oid: v.oid, value: Buffer.isBuffer(v.value) ? v.value.toString('latin1') : String(v.value) })) });
        stats.recorded++;
      }
      if (!olt.status_cap) return;
      const pending = (await sql`SELECT 1 FROM ops.job WHERE olt_id = ${olt.id} AND kind = 'olt.poll_status' AND (status IN ('queued', 'running') OR queued_at > now() - interval '15 seconds') LIMIT 1`.execute(tx)).rows.length;
      if (!pending) await enqueue(tx, { tenantId: olt.tenant_id, kind: 'olt.poll_status', oltId: olt.id, target: { type: 'olt', id: olt.id }, priority: 2, maxAttempts: 1, requestedBy: { type: 'system' }, input: { trigger: 'trap', trap_oid: c.oid } });
    });
  };

  return { stats, handle };
}

export async function startTrapReceiver(db: Database, log: { warn(o: object, m?: string): void; info(o: object, m?: string): void }, opts: { port: number; host: string }) {
  const { stats, handle } = trapHandler(db, log);
  const snmp = netSnmp as unknown as { createReceiver(o: object, cb: (e: Error | null, n?: Notification) => void): { close(cb?: () => void): void } };
  const receiver = snmp.createReceiver({ port: opts.port, address: opts.host, transport: 'udp4', disableAuthorization: true }, (err, n) => {
    if (err || !n) return;
    void handle(n).catch((e) => log.warn({ err: (e as Error).message }, 'trap handling failed'));
  });
  log.info({ port: opts.port, host: opts.host }, 'SNMP trap receiver listening');
  return { stats, stop: () => new Promise<void>((r) => receiver.close(() => r())) };
}
