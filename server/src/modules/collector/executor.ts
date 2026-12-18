/**
 * Runs relayed device calls inside a remote collector (FC-P10-009). A session
 * is one open link (SNMP and/or a CLI login) to one device; its calls run in
 * the order they were made. The collector opens links with the same code the
 * core uses locally, and builds the CLI engine from its own bundled copy of
 * the driver the core chose. Credentials arrive sealed to the collector's key
 * and are opened only to log in.
 */
import { openFrom } from '../../platform/crypto.ts';
import { openLocalLink, type DeviceLink } from '../drivers/runtime.ts';
import type { DriverRegistry } from '../drivers/registry.ts';
import { DriverError, relayedCommand, type CliChannel } from '../drivers/sdk.ts';
import {
  MAX_WALK_ROWS, SESSION_IDLE_MS, decodeVarbind, encodeError, encodeVarbind,
  type OpenArgs, type OpenResult, type SealedCredentials, type WireCall, type WireError, type WireVarbind,
} from './wire.ts';

interface Session { link: DeviceLink | null; cli: CliChannel | null; used: number; chain: Promise<unknown>; abort: AbortController }
export type CallOutcome = { ok: true; result: unknown } | { ok: false; error: WireError };

export class CallExecutor {
  private readonly sessions = new Map<string, Session>();
  private readonly collectorId: string;
  private readonly privateKey: string;
  private readonly registry: DriverRegistry;
  readonly stats = { calls: 0, failed: 0 };

  constructor(collectorId: string, privateKey: string, registry: DriverRegistry) {
    this.collectorId = collectorId; this.privateKey = privateKey; this.registry = registry;
  }

  get openSessions() { return this.sessions.size; }

  /** Runs one call after the session's earlier calls. Never throws. */
  execute(call: WireCall): Promise<CallOutcome> {
    let s = this.sessions.get(call.session);
    if (!s) {
      if (call.op === 'close') return Promise.resolve({ ok: true, result: {} });
      if (call.op !== 'open') return Promise.resolve({ ok: false, error: { code: 'device_unreachable', message: 'The collector has no such session (it may have expired or restarted).' } });
      s = { link: null, cli: null, used: Date.now(), chain: Promise.resolve(), abort: new AbortController() };
      this.sessions.set(call.session, s);
    }
    const session = s;
    const run = session.chain.then(() => this.run(call, session));
    session.chain = run.catch(() => undefined);
    return run.then((result) => { this.stats.calls++; return { ok: true as const, result }; }, (e) => { this.stats.calls++; this.stats.failed++; return { ok: false as const, error: encodeError(e) }; });
  }

  private async run(call: WireCall, s: Session): Promise<unknown> {
    s.used = Date.now();
    const a = call.args as Record<string, unknown>;
    switch (call.op) {
      case 'open': {
        if (s.link) throw new DriverError('invalid_parameter', 'The session is already open.');
        const o = a as unknown as OpenArgs;
        const creds: SealedCredentials = o.sealed ? JSON.parse(openFrom(this.privateKey, o.sealed, `${this.collectorId}:${call.session}`)) : { cli: null, snmp: null };
        s.link = await openLocalLink({ ...o.spec, cli: creds.cli, snmp: creds.snmp }, s.abort.signal);
        const l = s.link;
        const r: OpenResult = { facts: l.facts as Record<string, string>, checks: l.checks, failure: l.failure, host_key: l.hostKey, snmp: !!l.snmp, cli: l.cli?.transport ?? null };
        if (!l.snmp && !l.cli) this.drop(call.session);
        return r;
      }
      case 'close':
        this.drop(call.session);
        return {};
      case 'cli.ready': {
        const link = this.linkOf(s);
        if (!link.cli) throw new DriverError('unsupported', 'The session has no CLI.');
        const driver = this.registry.get(String(a.driver_id));
        if (!driver) throw new DriverError('unsupported', `Driver ${String(a.driver_id)} is not installed on this collector; upgrade it to the core's version.`);
        s.cli = await link.cli.engine(driver, Number(a.timeout_ms) || 15_000);
        return {};
      }
      case 'cli.run': {
        if (!s.cli) throw new DriverError('invalid_parameter', 'The CLI is not ready.');
        return { output: await s.cli.run(relayedCommand(String(a.command)), (a.options ?? undefined) as never) };
      }
      case 'snmp.get': {
        const snmp = this.snmpOf(s);
        return { varbinds: (await snmp.get(a.oids as string[])).map(encodeVarbind) };
      }
      case 'snmp.walk': {
        const snmp = this.snmpOf(s);
        const rows: WireVarbind[] = [];
        for await (const v of snmp.walk(String(a.root), typeof a.max_repetitions === 'number' ? { max_repetitions: a.max_repetitions } : undefined)) {
          if (rows.length >= MAX_WALK_ROWS) throw new DriverError('resource_exhausted', `The walk of ${String(a.root)} returned more than ${MAX_WALK_ROWS} rows.`);
          rows.push(encodeVarbind(v));
        }
        return { varbinds: rows };
      }
      case 'snmp.set': {
        const snmp = this.snmpOf(s);
        await snmp.set((a.varbinds as WireVarbind[]).map(decodeVarbind));
        return {};
      }
      default:
        throw new DriverError('invalid_parameter', `Unknown call ${String(call.op)}.`);
    }
  }

  private linkOf(s: Session): DeviceLink {
    if (!s.link) throw new DriverError('invalid_parameter', 'The session is not open.');
    return s.link;
  }
  private snmpOf(s: Session) {
    const snmp = this.linkOf(s).snmp;
    if (!snmp) throw new DriverError('unsupported', 'The session has no SNMP.');
    return snmp;
  }

  private drop(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    s.abort.abort();
    void s.link?.close().catch(() => undefined);
  }

  /** Closes sessions the core stopped using (a worker that died, a lost close call). */
  sweep(now = Date.now()) {
    for (const [id, s] of this.sessions) if (now - s.used > SESSION_IDLE_MS) this.drop(id);
  }

  closeAll() { for (const id of [...this.sessions.keys()]) this.drop(id); }
}
