/**
 * Opens a managed session to an OLT (FC-P5-001 §5, §8):
 *   resolve + host guard → SNMP identity → SSH/Telnet login (banner) →
 *   driver (pinned or detected) → CLI engine with the driver's dialect →
 *   driver.open(). Every CLI command and SNMP SET is recorded in
 *   audit.device_command (FR-AUD-002). Credentials are opened only here.
 */
import type { Database } from '../../platform/db.ts';
import { recordDeviceCommand } from '../audit/service.ts';
import type { OpenedCredential } from '../inventory/credentials.ts';
import type { DriverRegistry } from './registry.ts';
import { CliEngine, DriverError, type CliChannel, type DetectInput, type DeviceSession, type Driver, type SnmpChannel } from './sdk.ts';
import { resolveDevice } from './transports/net.ts';
import { openSnmp } from './transports/snmp.ts';
import { openSsh } from './transports/ssh.ts';
import { openTelnet } from './transports/telnet.ts';
import { SYS } from './sdk.ts';

export interface Target {
  tenantId: string;
  oltId: string | null;
  jobId: string | null;
  host: string;
  transports: readonly string[];
  sshPort: number; telnetPort: number; snmpPort: number;
  cli: OpenedCredential | null;
  snmp: OpenedCredential | null;
  driverId: string | null;
  settings: Record<string, unknown>;
  pinnedHostKey: string | null;
  /**
   * Scheduled telemetry sets this false: successful read-only commands
   * (display/show) are then not written to the device-command audit.
   * Changes and failures always are.
   */
  auditReads?: boolean;
}

export interface Check { ok: boolean; transport?: string; error?: { code: string; message: string; reason?: string }; ms: number }
export interface Connection {
  driver: Driver | null;
  family: string | null;
  confidence: number | null;
  facts: DetectInput & { sys_name?: string };
  checks: { snmp?: Check; cli?: Check; driver?: Check };
  session: DeviceSession | null;
  /** The audited channels the driver was given (the plan executor runs on the same ones). */
  cli: CliChannel | null;
  snmp: SnmpChannel | null;
  hostKey: string | null;
  close(): Promise<void>;
}

const txt = (v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : v == null ? '' : String(v));
const errOf = (e: unknown) => ({ code: e instanceof DriverError ? e.code : 'device_unreachable', message: (e as Error).message, ...(e instanceof DriverError && typeof e.detail?.reason === 'string' ? { reason: e.detail.reason } : {}) });
const num = (v: unknown, d: number) => (typeof v === 'number' && v > 0 ? v : d);

export interface RuntimeDeps { db: Database; registry: DriverRegistry; log: { warn(o: object, m?: string): void } }

/**
 * Connects and opens a driver session. Never throws for device problems:
 * they are reported in `checks`, and `session` is null. Callers decide.
 */
export async function connect(deps: RuntimeDeps, t: Target, signal: AbortSignal): Promise<Connection> {
  const closers: (() => void)[] = [];
  const conn: Connection = { driver: null, family: null, confidence: null, facts: {}, checks: {}, session: null, cli: null, snmp: null, hostKey: null, close: async () => { await conn.session?.close().catch(() => undefined); for (const c of closers.reverse()) try { c(); } catch { /* closing */ } } };
  const timeoutMs = num(t.settings.timeout_ms, 15_000);
  const audit = async (transport: 'ssh' | 'telnet' | 'snmp', operation: string, command: string, response: string | null, status: 'ok' | 'error' | 'timeout', ms: number) => {
    if (!t.oltId) return; // a connection test before the OLT exists has nothing to file it under
    await deps.db.tenant(t.tenantId, (tx) => recordDeviceCommand(tx, { tenantId: t.tenantId, oltId: t.oltId!, jobId: t.jobId, transport, operation, command, response, status, durationMs: ms }));
  };

  let ip: string;
  try { ip = await resolveDevice(t.host); } catch (e) {
    conn.checks.driver = { ok: false, error: errOf(e), ms: 0 };
    return conn;
  }

  // ---- SNMP: identity facts ----
  let snmp: (SnmpChannel & { close(): void }) | null = null;
  if (t.snmp && t.transports.includes('snmp')) {
    const s0 = Date.now();
    try {
      const c = t.snmp;
      snmp = openSnmp({ host: ip, port: t.snmpPort, timeoutMs: Math.min(timeoutMs, 5000),
        ...(c.kind === 'snmp_v3'
          ? { v3: { username: c.params.username!, level: c.params.security_level as 'authPriv', authProtocol: c.params.auth_protocol, authKey: c.secret.auth_key, privProtocol: c.params.priv_protocol, privKey: c.secret.priv_key } }
          : { v2c: { read: c.secret.read_community!, ...(c.secret.write_community ? { write: c.secret.write_community } : {}) } }) });
      closers.push(() => snmp!.close());
      const [descr, oid, name] = await snmp.get([SYS.descr, SYS.objectId, SYS.name]);
      conn.facts = { sys_descr: txt(descr?.value), sys_object_id: txt(oid?.value), sys_name: txt(name?.value) };
      conn.checks.snmp = { ok: true, transport: 'snmp', ms: Date.now() - s0 };
    } catch (e) {
      conn.checks.snmp = { ok: false, transport: 'snmp', error: errOf(e), ms: Date.now() - s0 };
      snmp = null;
    }
  }

  // ---- CLI: login and banner ----
  let raw: { channel: import('./transports/channel.ts').BufferedChannel; transport: 'ssh' | 'telnet' } | null = null;
  if (t.cli && !signal.aborted) {
    const c = t.cli;
    const useSsh = c.kind === 'ssh' && t.transports.includes('ssh');
    const useTelnet = c.kind === 'telnet' && t.transports.includes('telnet');
    const s0 = Date.now();
    if (useSsh || useTelnet) {
      try {
        if (useSsh) {
          const s = await openSsh({ host: ip, port: t.sshPort, username: c.params.username!, password: c.secret.password, privateKey: c.secret.private_key, passphrase: c.secret.passphrase, timeoutMs, legacy: t.settings.ssh_legacy_algorithms === true, pinnedKey: t.pinnedHostKey });
          closers.push(s.close);
          conn.hostKey = s.fingerprint;
          raw = { channel: s.channel, transport: 'ssh' };
        } else {
          const s = await openTelnet({ host: ip, port: t.telnetPort, username: c.params.username!, password: c.secret.password!, timeoutMs });
          closers.push(s.close);
          raw = { channel: s.channel, transport: 'telnet' };
        }
        const banner = await raw.channel.settle(num(t.settings.banner_quiet_ms, 300), timeoutMs);
        conn.facts = { ...conn.facts, cli_banner: banner.slice(-4000) };
        conn.checks.cli = { ok: true, transport: raw.transport, ms: Date.now() - s0 };
      } catch (e) {
        conn.checks.cli = { ok: false, transport: useSsh ? 'ssh' : 'telnet', error: errOf(e instanceof DriverError ? e : new DriverError('device_unreachable', (e as Error).message)), ms: Date.now() - s0 };
        raw = null;
      }
    } else {
      conn.checks.cli = { ok: false, error: { code: 'invalid_parameter', message: `The OLT's transports do not include ${c.kind}.` }, ms: 0 };
    }
  }
  if (!snmp && !raw) {
    conn.checks.driver = { ok: false, error: { code: 'device_unreachable', message: t.cli || t.snmp ? 'No management channel could be opened.' : 'The OLT has no CLI or SNMP credentials.' }, ms: 0 };
    return conn;
  }

  // ---- Driver: pinned or detected ----
  const d0 = Date.now();
  if (t.driverId) {
    conn.driver = deps.registry.get(t.driverId) ?? null;
    if (!conn.driver) { conn.checks.driver = { ok: false, error: { code: 'unsupported', message: `Driver ${t.driverId} is not installed.` }, ms: 0 }; return conn; }
    const r = conn.driver.detect(conn.facts);
    conn.family = r?.family_key ?? conn.driver.manifest.families[0]?.key ?? null;
    conn.confidence = r?.confidence ?? null;
  } else {
    const det = deps.registry.detect(conn.facts);
    if (!det) { conn.checks.driver = { ok: false, error: { code: 'unsupported', message: 'No installed driver recognises this device. Pin a driver or add SNMP credentials so it can be identified.' }, ms: 0 }; return conn; }
    // The generic SNMP driver can't use a CLI; prefer it only when nothing better matched.
    conn.driver = det.driver;
    conn.family = det.result.family_key;
    conn.confidence = det.result.confidence;
  }

  let cli: CliChannel | undefined;
  if (raw && conn.driver.cli_dialect) {
    const rawChan = raw;
    const engine = new CliEngine(rawChan.channel, conn.driver.cli_dialect, { default_timeout_ms: timeoutMs, line_ending: '\n' });
    try {
      await engine.ready(timeoutMs);
    } catch (e) {
      conn.checks.driver = { ok: false, error: errOf(e), ms: Date.now() - d0 };
      return conn;
    }
    cli = {
      async run(command, options) {
        const s = Date.now();
        try {
          const out = await engine.run(command, options);
          if (t.auditReads !== false || !/^\s*(display|show)\s/i.test(command.text)) await audit(rawChan.transport, 'cli', command.text, out, 'ok', Date.now() - s);
          return out;
        } catch (e) {
          const status = e instanceof DriverError && e.code === 'timeout' ? 'timeout' : 'error';
          await audit(rawChan.transport, 'cli', command.text, String((e as DriverError).detail?.output ?? (e as Error).message), status, Date.now() - s).catch((err) => deps.log.warn({ err: (err as Error).message }, 'device command audit failed'));
          throw e;
        }
      },
    };
  }
  let snmpCh: SnmpChannel | undefined;
  if (snmp) {
    const s = snmp;
    snmpCh = {
      get: (oids) => s.get(oids),
      walk: (root, o) => s.walk(root, o),
      async set(vbs) {
        const t0 = Date.now();
        const text = vbs.map((v) => `${v.oid} ${v.type} ${v.value instanceof Uint8Array ? '<octets>' : String(v.value)}`).join('; ');
        try { await s.set(vbs); await audit('snmp', 'snmp.set', text, null, 'ok', Date.now() - t0); } catch (e) { await audit('snmp', 'snmp.set', text, (e as Error).message, 'error', Date.now() - t0).catch(() => undefined); throw e; }
      },
    };
  }
  conn.cli = cli ?? null;
  conn.snmp = snmpCh ?? null;
  try {
    conn.session = await conn.driver.open({
      olt_id: t.oltId ?? 'test', settings: t.settings, signal,
      transports: { ...(cli ? { cli } : {}), ...(snmpCh ? { snmp: snmpCh } : {}) },
      log: { debug() {}, info() {}, warn: (m, d) => deps.log.warn({ olt_id: t.oltId, ...d }, m) },
    });
    conn.checks.driver = { ok: true, ms: Date.now() - d0 };
  } catch (e) {
    conn.checks.driver = { ok: false, error: errOf(e), ms: Date.now() - d0 };
  }
  return conn;
}

/** The first failing check as a DriverError (for jobs that need a session). */
export function connectionError(c: Connection): DriverError {
  const f = [c.checks.cli, c.checks.snmp, c.checks.driver].find((x) => x && !x.ok)?.error ?? { code: 'device_unreachable', message: 'No session.' };
  return new DriverError(f.code as DriverError['code'], f.message, 'reason' in f && f.reason ? { detail: { reason: f.reason } } : undefined);
}
