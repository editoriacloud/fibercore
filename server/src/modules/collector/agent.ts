/**
 * The remote collector agent (FC_ROLE=collector, FC-P7-001 §8): runs inside
 * the ISP network next to the OLTs, outbound only. It receives SNMP traps on
 * UDP and forwards them to the core over HTTPS, buffered in memory (bounded)
 * while the core is unreachable. It also runs the device calls of OLTs
 * assigned to it (FC-P10-009): it long-polls the core for calls, runs them
 * with its bundled drivers' transports and posts the results. It has no
 * database and keeps no device credentials: they arrive per session, sealed
 * to the X25519 key it generates and keeps in FC_DATA_DIR. At start it
 * enrolls that key and its Ed25519 signing key with its token, and signs
 * every request (FC-P10-012). A heartbeat reports its health.
 */
import { hostname } from 'node:os';
import { registry } from '../drivers/registry.ts';
import { CallExecutor, type CallOutcome } from './executor.ts';
import type { WireCall } from './wire.ts';
import { fingerprintOf, loadCollectorKeys, signRequest, SIGNATURE_HEADER, type CollectorOp } from './identity.ts';
import netSnmp from 'net-snmp';
import type { Config } from '../../platform/config.ts';
import type { Notification } from '../faults/traps.ts';

export interface ForwardedTrap { source: string; received_at: string; pdu: { type: number; enterprise?: string; genericTrap?: number; specificTrap?: number; varbinds: { oid: string; value: string }[] } }
type Log = { info(o: object, m?: string): void; warn(o: object, m?: string): void };

const MAX_BUFFER = 10_000;
/** Calls running at once; the long poll pauses while this many are in flight. */
const MAX_IN_FLIGHT = 64;

/** What this collector does, reported at enrollment and in every heartbeat. */
const CAPABILITIES = { traps: true, polling: true };
/** After the core refuses this collector's key (another is enrolled), it tries again this often. */
const REJECTED_RETRY_MS = 300_000;
const str = (v: unknown) => (Buffer.isBuffer(v) ? v.toString('latin1') : String(v));

export async function startCollectorAgent(cfg: Config, log: Log, version: string, opts: { flushMs?: number; heartbeatMs?: number; pollWaitMs?: number } = {}) {
  const base = cfg.collector.coreUrl!.replace(/\/+$/, '');
  const collectorId = /^fcc_([0-9a-f-]{36})\./.exec(cfg.collector.token ?? '')?.[1];
  if (!collectorId) throw new Error('FC_COLLECTOR_TOKEN is not a collector token (fcc_<id>.<secret>).');
  const keys = loadCollectorKeys(cfg.dataDir, cfg.collector.key);
  const fingerprint = fingerprintOf(keys);
  const executor = new CallExecutor(collectorId, keys.privateKey, registry);
  const headers = { authorization: `Bearer ${cfg.collector.token}`, 'content-type': 'application/json', 'user-agent': `FiberCore-Collector/${version}` };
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
  log.info({ port, host: cfg.traps.host, core: base, fingerprint }, 'collector: SNMP trap receiver listening; forwarding to the core. Compare this key fingerprint with the one on the Collectors page.');

  const halt = new AbortController();
  let stopped = false, backoff = 0;
  /** The core's clock minus ours, learnt from its answers: signatures carry the core's time. */
  let offset = 0;
  const learnTime = (t: unknown) => { const ms = Date.parse(String(t ?? '')); if (Number.isFinite(ms)) offset = ms - Date.now(); };
  /** Settles once the core has this collector's keys; every other call waits for it. */
  let enrolled: Promise<void> | null = null;
  const send = async (op: CollectorOp, body: unknown, timeoutMs: number) => {
    const text = JSON.stringify(body);
    const r = await fetch(`${base}/api/v1/collector/${op}`, { method: 'POST', headers: { ...headers, [SIGNATURE_HEADER]: signRequest(keys, collectorId, op, text, Date.now() + offset) }, body: text,
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), halt.signal]) });
    const out = await r.json().catch(() => ({})) as Record<string, unknown>;
    if (r.ok) return out;
    if (out.reason === 'clock_skew') learnTime(out.server_time);
    // The core lost our keys (a restored database): enroll again before the next call.
    if (out.reason === 'not_enrolled' && op !== 'enroll') enrolled = null;
    throw Object.assign(new Error(`HTTP ${r.status}${out.detail ? `: ${String(out.detail)}` : ''}`), { status: r.status, reason: out.reason });
  };
  /** A wait that ends early when the agent stops. */
  const pause = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); halt.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
  const enroll = async () => {
    let skewRetried = false;
    for (let wait = 1000; !stopped;) {
      try {
        const r = await send('enroll', { signing_key: keys.signPublicKey, public_key: keys.publicKey, version, hostname: hostname(), capabilities: CAPABILITIES }, 15_000);
        learnTime(r.server_time);
        log.info({ fingerprint }, 'collector: key enrolled with the core');
        return;
      } catch (e) {
        if (stopped) return;
        const err = e as Error & { reason?: string };
        // Retried at once: the clock offset is now known.
        if (err.reason === 'clock_skew' && !skewRetried) { skewRetried = true; continue; }
        const another = err.reason === 'another_key';
        wait = another ? REJECTED_RETRY_MS : Math.min(60_000, wait * 2);
        stats.last_error = err.message;
        log.warn({ err: err.message, fingerprint, retry_ms: wait }, another
          ? 'collector: the core has another key for this collector and refused this one. If this machine replaces the old collector, issue a new token for it in Administration → Collectors.'
          : 'collector: enrolling the key failed');
        await pause(wait);
      }
    }
  };
  const post = async (op: Exclude<CollectorOp, 'enroll'>, body: unknown, timeoutMs = 15_000) => {
    await (enrolled ??= enroll());
    return send(op, body, timeoutMs);
  };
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
    try { await post('heartbeat', { version, hostname: hostname(), stats: { ...stats, buffered: buffer.length, calls: executor.stats.calls, calls_failed: executor.stats.failed, sessions: executor.openSessions }, capabilities: CAPABILITIES }).then((r) => learnTime(r.server_time)); }
    catch (e) { log.warn({ err: (e as Error).message }, 'collector: heartbeat failed'); }
  };
  // ---- Relayed device calls ----
  let inFlight = 0;
  let slot: (() => void) | null = null;
  const report = async (id: string, o: CallOutcome) => {
    const body = { results: [{ id, ok: o.ok, ...(o.ok ? { result: o.result } : { error: o.error }) }] };
    for (let i = 0; i < 3 && !stopped; i++) {
      try { await post('calls/results', body, 60_000); return; } catch (e) { log.warn({ err: (e as Error).message }, 'collector: posting a call result failed'); await new Promise((r) => setTimeout(r, 1000 * (i + 1))); }
    }
  };
  const pollCalls = async () => {
    let wait = 0;
    while (!stopped) {
      if (inFlight >= MAX_IN_FLIGHT) { await new Promise<void>((r) => { slot = r; }); continue; }
      try {
        const r = await post('calls/next', { max: Math.min(20, MAX_IN_FLIGHT - inFlight), wait_ms: opts.pollWaitMs ?? 20_000 }, (opts.pollWaitMs ?? 20_000) + 15_000) as { calls: WireCall[] };
        wait = 0;
        for (const c of r.calls) {
          inFlight++;
          void executor.execute(c).then((o) => report(c.id, o)).finally(() => { inFlight--; const s = slot; slot = null; s?.(); });
        }
      } catch (e) {
        if (stopped) break;
        wait = Math.min(30_000, Math.max(1000, wait * 2));
        log.warn({ err: (e as Error).message, retry_ms: wait }, 'collector: waiting for device calls failed');
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  };
  const sweeper = setInterval(() => executor.sweep(), 30_000);

  void beat();
  const hb = setInterval(() => void beat(), opts.heartbeatMs ?? 60_000);
  void flush();
  void pollCalls();
  return {
    stats,
    executor,
    async stop() {
      if (stopped) return;
      stopped = true; clearInterval(hb); clearInterval(sweeper); if (flushTimer) clearTimeout(flushTimer);
      halt.abort(); slot?.();
      executor.closeAll();
      await new Promise<void>((r) => receiver.close(() => r()));
    },
  };
}
