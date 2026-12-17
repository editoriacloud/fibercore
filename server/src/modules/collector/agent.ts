/**
 * The remote collector agent (FC_ROLE=collector, FC-P7-001 §8): runs inside
 * the ISP network next to the OLTs, receives SNMP traps on UDP and forwards
 * them to the core over HTTPS, outbound only. It has no database and holds no
 * device credentials. Traps are buffered in memory (bounded) while the core
 * is unreachable, and a heartbeat reports the agent's health.
 */
import { hostname } from 'node:os';
import netSnmp from 'net-snmp';
import type { Config } from '../../platform/config.ts';
import type { Notification } from '../faults/traps.ts';

export interface ForwardedTrap { source: string; received_at: string; pdu: { type: number; enterprise?: string; genericTrap?: number; specificTrap?: number; varbinds: { oid: string; value: string }[] } }
type Log = { info(o: object, m?: string): void; warn(o: object, m?: string): void };

const MAX_BUFFER = 10_000;
const str = (v: unknown) => (Buffer.isBuffer(v) ? v.toString('latin1') : String(v));

export async function startCollectorAgent(cfg: Config, log: Log, version: string, opts: { flushMs?: number; heartbeatMs?: number } = {}) {
  const base = cfg.collector.coreUrl!.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${cfg.collector.token}`, 'content-type': 'application/json', 'user-agent': `FiberCore-Collector/${version}` };
  const stats = { received: 0, forwarded: 0, dropped_overflow: 0, failed_posts: 0, buffered: 0, last_forward_at: null as string | null, last_error: null as string | null };
  const buffer: ForwardedTrap[] = [];
  const port = cfg.traps.port || 1162;
  const snmp = netSnmp as unknown as { createReceiver(o: object, cb: (e: Error | null, n?: Notification) => void): { close(cb?: () => void): void } };
  const receiver = snmp.createReceiver({ port, address: cfg.traps.host, transport: 'udp4', disableAuthorization: true }, (err, n) => {
    if (err || !n) return;
    stats.received++;
    if (buffer.length >= MAX_BUFFER) { buffer.shift(); stats.dropped_overflow++; }
    buffer.push({ source: n.rinfo.address, received_at: new Date().toISOString(),
      pdu: { type: n.pdu.type, enterprise: n.pdu.enterprise, genericTrap: n.pdu.genericTrap, specificTrap: n.pdu.specificTrap, varbinds: (n.pdu.varbinds ?? []).slice(0, 50).map((v) => ({ oid: v.oid, value: str(v.value) })) } });
  });
  log.info({ port, host: cfg.traps.host, core: base }, 'collector: SNMP trap receiver listening; forwarding to the core');

  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${base}/api/v1/collector/${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 401 ? ' (token revoked or wrong)' : ''}`);
    return r.json() as Promise<Record<string, unknown>>;
  };
  let stopped = false, backoff = 0;
  let flushTimer: NodeJS.Timeout | null = null;
  const flush = async () => {
    flushTimer = null;
    while (buffer.length && !stopped) {
      const batch = buffer.slice(0, 500);
      try {
        await post('traps', { traps: batch });
        buffer.splice(0, batch.length);
        stats.forwarded += batch.length; stats.last_forward_at = new Date().toISOString(); stats.last_error = null; backoff = 0;
      } catch (e) {
        stats.failed_posts++; stats.last_error = (e as Error).message;
        backoff = Math.min(60_000, Math.max(1000, backoff * 2));
        log.warn({ err: stats.last_error, buffered: buffer.length, retry_ms: backoff }, 'collector: forwarding traps failed');
        break;
      }
    }
    stats.buffered = buffer.length;
    if (!stopped) flushTimer = setTimeout(() => void flush(), backoff || (opts.flushMs ?? 1000));
  };
  const beat = async () => {
    try { await post('heartbeat', { version, hostname: hostname(), stats: { ...stats, buffered: buffer.length }, capabilities: { traps: true, polling: false } }); }
    catch (e) { log.warn({ err: (e as Error).message }, 'collector: heartbeat failed'); }
  };
  void beat();
  const hb = setInterval(() => void beat(), opts.heartbeatMs ?? 60_000);
  void flush();
  return {
    stats,
    async stop() {
      stopped = true; clearInterval(hb); if (flushTimer) clearTimeout(flushTimer);
      await new Promise<void>((r) => receiver.close(() => r()));
    },
  };
}
