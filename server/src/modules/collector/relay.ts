/**
 * The core side of polling through remote collectors (FC-P10-009). A worker
 * that must reach an OLT with a collector_id opens a remote link: each raw
 * channel operation becomes a row in ops.collector_call, the collector takes
 * it through a long poll on any API process, and the worker waits for the
 * result (NOTIFY, with a 2 s re-check in case a notification was missed).
 * Driver choice, the device-command audit and the driver run in the worker
 * exactly as for a local link.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { sealTo } from '../../platform/crypto.ts';
import type { Database } from '../../platform/db.ts';
import { linkTimeout, type DeviceLink, type Target } from '../drivers/runtime.ts';
import { DriverError, type SnmpChannel } from '../drivers/sdk.ts';
import {
  CALL_CHANNEL, decodeError, decodeVarbind, encodeVarbind,
  type CallArgs, type OpenResult, type SealedCredentials, type WireError, type WireVarbind,
} from './wire.ts';

/** How long a queued call may wait for its collector to take it, on top of the operation's own time. */
const PICKUP_MS = 30_000;
const RECHECK_MS = 2_000;
const WALK_MS = 120_000;
/** A collector that has not been heard from for this long is offline. */
export const OFFLINE_AFTER_MS = 180_000;

type Log = { warn(o: object, m?: string): void };

export class CollectorRelay {
  private readonly db: Database;
  private readonly log: Log;
  private readonly waiters = new Map<string, () => void>();
  readonly stats = { calls: 0, failed: 0, timeouts: 0, sessions: 0 };

  constructor(db: Database, log: Log) { this.db = db; this.log = log; }

  /** NOTIFY fc_collector_result handler: the payload is a call id. */
  resultReady(id: string) { this.waiters.get(id)?.(); }
  /** After the listener reconnects: every waiter checks its row now. */
  resync() { for (const w of [...this.waiters.values()]) w(); }

  /** One relayed operation: queue it, wait for the result. Throws a DriverError on failure. */
  async call(t: { tenantId: string; collectorId: string }, session: string, c: CallArgs, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    const deadline = Date.now() + timeoutMs + PICKUP_MS;
    const id = await this.db.tenant(t.tenantId, async (tx) => {
      const r = (await sql<{ id: string }>`INSERT INTO ops.collector_call (tenant_id, collector_id, session, op, args, deadline_at)
        VALUES (${t.tenantId}, ${t.collectorId}, ${session}, ${c.op}, ${JSON.stringify(c.args)}, ${new Date(deadline)}) RETURNING id::text`.execute(tx)).rows[0]!.id;
      await sql`SELECT pg_notify(${CALL_CHANNEL}, ${t.collectorId})`.execute(tx);
      return r;
    });
    this.stats.calls++;
    try {
      for (;;) {
        const done = await this.db.tenant(t.tenantId, async (tx) => (await sql<{ status: string; result: unknown; error: WireError | null }>`
          DELETE FROM ops.collector_call WHERE id = ${id} AND status IN ('done', 'failed') RETURNING status, result, error`.execute(tx)).rows[0]);
        if (done?.status === 'done') return done.result;
        if (done) throw decodeError(done.error ?? { code: 'device_unreachable', message: 'The collector reported a failure.' });
        if (signal?.aborted) throw new DriverError('timeout', 'Cancelled.');
        if (Date.now() >= deadline) {
          this.stats.timeouts++;
          throw new DriverError('timeout', c.op === 'open' ? 'The collector did not answer in time; it may be offline or overloaded.' : `The collector did not finish ${c.op} in time.`);
        }
        await new Promise<void>((resolve) => {
          const wake = () => { clearTimeout(timer); signal?.removeEventListener('abort', wake); this.waiters.delete(id); resolve(); };
          const timer = setTimeout(wake, Math.min(RECHECK_MS, Math.max(0, deadline - Date.now())));
          signal?.addEventListener('abort', wake, { once: true });
          this.waiters.set(id, wake);
        });
      }
    } catch (e) {
      this.stats.failed++;
      // A call that never finished must not run later.
      await this.db.tenant(t.tenantId, (tx) => sql`DELETE FROM ops.collector_call WHERE id = ${id}`.execute(tx)).catch(() => undefined);
      throw e;
    } finally {
      this.waiters.delete(id);
    }
  }

  /** Opens a device link through the OLT's collector. Fails fast when the collector cannot take it. */
  openLink = async (t: Target, signal: AbortSignal): Promise<DeviceLink> => {
    const collectorId = t.collectorId!;
    const c = await this.db.tenant(t.tenantId, async (tx) => (await sql<{ name: string; status: string; seen_ms: number | null; polling: boolean; public_key: string | null; enrolled: boolean }>`
      SELECT name, status, (extract(epoch FROM now() - last_seen_at) * 1000)::float8 AS seen_ms, coalesce((capabilities->>'polling')::boolean, false) AS polling, public_key, signing_key IS NOT NULL AS enrolled
        FROM ops.collector WHERE id = ${collectorId}`.execute(tx)).rows[0]);
    if (!c) throw new DriverError('device_unreachable', 'The OLT\'s collector no longer exists.');
    if (c.status === 'revoked') throw new DriverError('device_unreachable', `Collector "${c.name}" is revoked; give the OLT another collector or none.`, { retryable: false });
    if (c.seen_ms === null || c.seen_ms > OFFLINE_AFTER_MS) throw new DriverError('device_unreachable', `Collector "${c.name}" is offline (${c.seen_ms === null ? 'never connected' : `last heard from ${Math.round(c.seen_ms / 1000)} s ago`}).`);
    if (!c.enrolled || !c.public_key) throw new DriverError('device_unreachable', `Collector "${c.name}" has not enrolled its key; it does so when it starts with its token (FC-P10-012).`);
    if (!c.polling) throw new DriverError('unsupported', `Collector "${c.name}" cannot poll OLTs; upgrade it to this FiberCore version.`, { retryable: false });

    const session = randomUUID();
    const who = { tenantId: t.tenantId, collectorId };
    const timeoutMs = linkTimeout(t.settings);
    const creds: SealedCredentials = { cli: t.cli, snmp: t.snmp };
    const sealed = t.cli || t.snmp ? sealTo(c.public_key, JSON.stringify(creds), `${collectorId}:${session}`) : null;
    const spec = { host: t.host, transports: t.transports, sshPort: t.sshPort, telnetPort: t.telnetPort, snmpPort: t.snmpPort, settings: t.settings, pinnedHostKey: t.pinnedHostKey };
    const r = await this.call(who, session, { op: 'open', args: { spec, sealed } }, timeoutMs * 3, signal) as OpenResult;
    this.stats.sessions++;
    let closed = !r.snmp && !r.cli;
    const call = (a: CallArgs, ms: number) => this.call(who, session, a, ms, signal);

    const snmp: SnmpChannel | null = r.snmp ? {
      get: async (oids) => ((await call({ op: 'snmp.get', args: { oids: [...oids] } }, timeoutMs)) as { varbinds: WireVarbind[] }).varbinds.map(decodeVarbind),
      walk: (root, o) => ({
        async *[Symbol.asyncIterator]() {
          const rows = ((await call({ op: 'snmp.walk', args: { root, ...(o?.max_repetitions ? { max_repetitions: o.max_repetitions } : {}) } }, WALK_MS)) as { varbinds: WireVarbind[] }).varbinds;
          for (const v of rows) yield decodeVarbind(v);
        },
      }),
      set: async (vbs) => { await call({ op: 'snmp.set', args: { varbinds: vbs.map(encodeVarbind) } }, timeoutMs); },
    } : null;

    return {
      facts: r.facts, checks: r.checks, failure: r.failure, hostKey: r.host_key, snmp,
      cli: r.cli ? {
        transport: r.cli,
        engine: async (driver, ms) => {
          await call({ op: 'cli.ready', args: { driver_id: driver.manifest.id, timeout_ms: ms } }, ms);
          return { run: async (command, options) => ((await call({ op: 'cli.run', args: { command: command.text, ...(options ? { options } : {}) } }, (options?.timeout_ms ?? ms) + timeoutMs)) as { output: string }).output };
        },
      } : null,
      close: async () => {
        if (closed) return;
        closed = true;
        // Not awaited by the collector's answer: an unused session also expires there.
        await this.db.tenant(t.tenantId, async (tx) => {
          await sql`INSERT INTO ops.collector_call (tenant_id, collector_id, session, op, deadline_at)
            VALUES (${t.tenantId}, ${collectorId}, ${session}, 'close', now() + interval '1 minute')`.execute(tx);
          await sql`SELECT pg_notify(${CALL_CHANNEL}, ${collectorId})`.execute(tx);
        })
          .catch((e) => this.log.warn({ err: (e as Error).message }, 'could not queue a collector session close'));
      },
    };
  };
}
