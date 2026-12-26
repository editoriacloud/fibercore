/**
 * Field recordings (FC-P10-015): what a real OLT answered to a driver's read
 * operations, captured at the driver's channel boundary, with customer data
 * replaced, so that it can be shared, replayed into the driver and kept as a
 * fixture. Certification levels are earned on these recordings (FC-P5-001 §11).
 *
 * - `recordingTransports` wraps the live channels: only `display`/`show`
 *   commands and SNMP reads pass; every answer (or error) is kept in order.
 * - `exercise` runs every read operation a session offers and collects the
 *   results, never stopping at the first failure.
 * - `anonymise` replaces serials, descriptions, addresses, secrets and names
 *   with stand-ins of the same shape, consistently, under a random key.
 * - `replayTransports` answers a driver from a recording.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { hexSerial, vendorSerial } from './serial.ts';
import {
  DriverError,
  type CliChannel, type CliRunOptions, type DetectInput, type DeviceSession, type Driver, type DriverErrorCode, type OnuTarget, type SafeCommand,
  type SnmpChannel, type SnmpVarbind, type Transports,
} from './types.ts';

export const RECORDING_FORMAT = 1;

export interface RecordedError { readonly code: DriverErrorCode; readonly message: string; readonly detail?: Readonly<Record<string, unknown>> }
export interface RecordedCommand { readonly mode?: string; readonly command: string; readonly output?: string; readonly error?: RecordedError }
/** A varbind as JSON: octets as hex, 64-bit counters as decimal text. */
export interface JsonVarbind { readonly oid: string; readonly type: SnmpVarbind['type']; readonly value: string | number | null; readonly encoding?: 'hex' | 'bigint' }
export type RecordedSnmp =
  | { readonly op: 'get'; readonly oids: readonly string[]; readonly varbinds?: readonly JsonVarbind[]; readonly error?: RecordedError }
  | { readonly op: 'walk'; readonly root: string; readonly varbinds?: readonly JsonVarbind[]; readonly error?: RecordedError };

export interface OpResult { readonly op: string; readonly ok: boolean; readonly result?: unknown; readonly error?: { readonly code: string; readonly message: string } }

export interface Recording {
  readonly format: typeof RECORDING_FORMAT;
  readonly recorded_at: string;
  /** FiberCore version that made it. */
  readonly tool: string;
  readonly source: {
    /** `device` for a real OLT; `simulator` recordings test the pipeline and never count towards certification. */
    readonly kind: 'device' | 'simulator';
    readonly driver: { readonly id: string; readonly version: string };
    readonly family: string | null;
    readonly model: string | null;
    readonly firmware: string | null;
    /** sha256 of the chassis serial, truncated: tells two devices apart without naming either. */
    readonly device_id: string | null;
    readonly transport: 'ssh' | 'telnet' | 'snmp';
    readonly note?: string;
  };
  readonly settings: Readonly<Record<string, unknown>>;
  readonly facts: DetectInput;
  readonly cli: readonly RecordedCommand[];
  readonly snmp: readonly RecordedSnmp[];
  /** How many distinct values of each kind were replaced. */
  readonly anonymised: Readonly<Record<string, number>>;
  /** What the driver reads from this recording: the golden results. */
  readonly expected: readonly OpResult[];
}

const errorOf = (e: unknown): RecordedError => e instanceof DriverError
  ? { code: e.code, message: e.message, ...(e.detail ? { detail: JSON.parse(JSON.stringify(e.detail, (_k, v) => (typeof v === 'bigint' ? String(v) : v))) as Record<string, unknown> } : {}) }
  : { code: 'device_unreachable', message: (e as Error).message };
const errorFrom = (r: RecordedError) => new DriverError(r.code, r.message, r.detail ? { detail: { ...r.detail } } : undefined);

export function toJsonVarbind(v: SnmpVarbind): JsonVarbind {
  if (v.value instanceof Uint8Array) return { oid: v.oid, type: v.type, value: Buffer.from(v.value).toString('hex'), encoding: 'hex' };
  if (typeof v.value === 'bigint') return { oid: v.oid, type: v.type, value: v.value.toString(), encoding: 'bigint' };
  return { oid: v.oid, type: v.type, value: v.value };
}
export function fromJsonVarbind(v: JsonVarbind): SnmpVarbind {
  const value = v.encoding === 'hex' ? new Uint8Array(Buffer.from(String(v.value), 'hex')) : v.encoding === 'bigint' ? BigInt(String(v.value)) : v.value;
  return { oid: v.oid, type: v.type, value };
}

/** Commands that only read. Anything else is refused while recording. */
export const READ_ONLY_COMMAND = /^\s*(display|show)\s/i;

/** Wraps live channels so that every read is kept and nothing can change the device. */
export function recordingTransports(t: Transports): { transports: Transports; cli: RecordedCommand[]; snmp: RecordedSnmp[] } {
  const cli: RecordedCommand[] = [];
  const snmp: RecordedSnmp[] = [];
  const out: { cli?: CliChannel; snmp?: SnmpChannel } = {};
  if (t.cli) {
    const live = t.cli;
    out.cli = {
      async run(command: SafeCommand, options?: CliRunOptions) {
        if (!READ_ONLY_COMMAND.test(command.text)) throw new DriverError('unsupported', `Recording runs only display and show commands; refused: ${command.text}`, { retryable: false });
        const mode = options?.mode;
        try {
          const output = await live.run(command, options);
          cli.push({ ...(mode ? { mode } : {}), command: command.text, output });
          return output;
        } catch (e) {
          cli.push({ ...(mode ? { mode } : {}), command: command.text, error: errorOf(e) });
          throw e;
        }
      },
    };
  }
  if (t.snmp) {
    const live = t.snmp;
    out.snmp = {
      async get(oids) {
        try { const v = await live.get(oids); snmp.push({ op: 'get', oids: [...oids], varbinds: v.map(toJsonVarbind) }); return v; } catch (e) { snmp.push({ op: 'get', oids: [...oids], error: errorOf(e) }); throw e; }
      },
      async *walk(root, options) {
        const got: JsonVarbind[] = [];
        try { for await (const v of live.walk(root, options)) { got.push(toJsonVarbind(v)); yield v; } } catch (e) { snmp.push({ op: 'walk', root, varbinds: got, error: errorOf(e) }); throw e; }
        snmp.push({ op: 'walk', root, varbinds: got });
      },
      async set() { throw new DriverError('unsupported', 'Recording never sends SNMP SET.', { retryable: false }); },
    };
  }
  return { transports: out, cli, snmp };
}

/**
 * Answers a driver from a recording. The same command asked again gets the
 * next recorded answer, then the last one again. A question the recording
 * does not hold fails loudly and is listed in `missing`.
 */
export function replayTransports(r: Pick<Recording, 'cli' | 'snmp'>): { transports: Transports; missing: string[] } {
  const missing: string[] = [];
  const queue = <T>(entries: readonly T[], key: (e: T) => string) => {
    const m = new Map<string, T[]>();
    for (const e of entries) { const k = key(e); m.set(k, [...(m.get(k) ?? []), e]); }
    return (k: string): T | undefined => { const q = m.get(k); if (!q?.length) return undefined; return q.length > 1 ? q.shift() : q[0]; };
  };
  const cliNext = queue(r.cli, (c) => `${c.mode ?? ''}\u0000${c.command}`);
  const snmpNext = queue(r.snmp, (s) => (s.op === 'get' ? `get\u0000${s.oids.join(',')}` : `walk\u0000${s.root}`));
  const absent = (what: string) => { missing.push(what); return new DriverError('unsupported', `Not in the recording: ${what}`, { retryable: false }); };
  const transports: Transports = {
    ...(r.cli.length ? {
      cli: {
        async run(command: SafeCommand, options?: CliRunOptions) {
          const e = cliNext(`${options?.mode ?? ''}\u0000${command.text}`);
          if (!e) throw absent(`${options?.mode ? `[${options.mode}] ` : ''}${command.text}`);
          if (e.error) throw errorFrom(e.error);
          return e.output ?? '';
        },
      },
    } : {}),
    ...(r.snmp.length ? {
      snmp: {
        async get(oids: readonly string[]) {
          const e = snmpNext(`get\u0000${oids.join(',')}`);
          if (!e) throw absent(`SNMP get ${oids.join(' ')}`);
          if (e.error) throw errorFrom(e.error);
          return (e.varbinds ?? []).map(fromJsonVarbind);
        },
        async *walk(root: string) {
          const e = snmpNext(`walk\u0000${root}`);
          if (!e) throw absent(`SNMP walk ${root}`);
          for (const v of e.varbinds ?? []) yield fromJsonVarbind(v);
          if (e.error) throw errorFrom(e.error);
        },
        async set() { throw new DriverError('unsupported', 'A replay never sends SNMP SET.', { retryable: false }); },
      },
    } : {}),
  };
  return { transports, missing };
}

/** JSON-safe copy: bigint as text, bytes as a digest (backups would repeat the recorded text). */
function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? { bytes: x.length, sha256: createHash('sha256').update(x).digest('hex') } : x)));
}
const collect = async <T>(it: AsyncIterable<T>) => { const out: T[] = []; for await (const x of it) out.push(x); return out; };

/**
 * Runs every read operation the session offers, in a fixed order, and keeps
 * going after a failure. `onus` limits per-ONU reads to the first few ONUs.
 */
export async function exercise(session: DeviceSession, o: { onus?: number; backup?: boolean } = {}): Promise<OpResult[]> {
  const out: OpResult[] = [];
  const run = async (op: string, f: () => Promise<unknown>) => {
    try { out.push({ op, ok: true, result: plain(await f()) }); } catch (e) { out.push({ op, ok: false, error: { code: e instanceof DriverError ? e.code : 'internal', message: (e as Error).message } }); }
  };
  out.push({ op: 'identity', ok: true, result: plain({ identity: session.identity, capabilities: session.capabilities }) });
  const inv = session.inventory;
  let onus: readonly { target: OnuTarget }[] = [];
  if (inv?.readChassis) await run('inventory.readChassis', () => inv.readChassis!());
  if (inv) {
    await run('inventory.readCards', () => inv.readCards());
    await run('inventory.readPonPorts', () => inv.readPonPorts());
    await run('inventory.readOnus', async () => (onus = await inv.readOnus()));
    if (inv.readProfiles) await run('inventory.readProfiles', () => inv.readProfiles!());
    if (inv.readVlans) await run('inventory.readVlans', () => inv.readVlans!());
    if (inv.readUsedResources) await run('inventory.readUsedResources', () => inv.readUsedResources!());
  }
  if (session.discovery) { const d = session.discovery; await run('discovery.discover', () => d.discover()); }
  if (session.lifecycle) {
    const l = session.lifecycle;
    for (const onu of onus.slice(0, o.onus ?? 3)) {
      const t = onu.target;
      await run(`lifecycle.readOnuConfig ${t.pon.frame}/${t.pon.slot}/${t.pon.port}:${t.onu_id}`, () => l.readOnuConfig(t));
    }
  }
  const tel = session.telemetry;
  if (tel?.readOnuStatus) await run('telemetry.readOnuStatus', () => collect(tel.readOnuStatus!()));
  if (tel?.readOptical) await run('telemetry.readOptical', () => collect(tel.readOptical!()));
  if (tel?.readTraffic) await run('telemetry.readTraffic', () => collect(tel.readTraffic!()));
  if (tel?.readOltHealth) await run('telemetry.readOltHealth', () => tel.readOltHealth!());
  if (session.config && o.backup !== false) { const c = session.config; await run('config.backup', () => c.backup()); }
  return out;
}

// ---------------------------------------------------------------------------
// Anonymisation
// ---------------------------------------------------------------------------

type Kind = 'serial' | 'description' | 'secret' | 'hostname' | 'address' | 'mac';
const SENSITIVE_KEYS: Readonly<Record<string, Kind>> = { serial: 'serial', description: 'description', password: 'secret', loid: 'secret' };
/** Output of these commands is device configuration: keyword values in it are secrets or names. */
const CONFIG_COMMAND = /running-config|current-configuration|saved-configuration/i;
const CONFIG_SECRET = /(\b(?:password|passwd|pwd|pw|secret|key|community|cipher|irreversible-cipher|simple|loid|pre-shared-key)\b[ \t]+(?:(?:cipher|simple|irreversible-cipher|0|7|8)[ \t]+)?)("[^"\r\n]*"|\S+)/gi;
/** `Password : x` style fields in any output (Huawei, many OEM CLIs). */
const FIELD_SECRET = /^([ \t]*(?:password|passwd|pwd|pw|loid|key|community|secret)[ \t]*:[ \t]*)(\S.*?)[ \t]*$/gim;
const CONFIG_NAME = /^([ \t]*(?:name|description|desc|alias|hostname|sysname)[ \t]+)(.+?)[ \t]*$/gim;
const SERIAL = /(?<![0-9A-Za-z])([A-Z][A-Z0-9]{3})-?([0-9A-F]{8})(?![0-9A-Za-z])/g;
const HEX_SERIAL = /(?<![0-9A-Fa-f])([0-9A-F]{16})(?![0-9A-Fa-f])/g;
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g;
const MAC = /(?<![0-9A-Fa-f:.-])([0-9A-Fa-f]{2}([:-])[0-9A-Fa-f]{2}(?:\2[0-9A-Fa-f]{2}){4}|[0-9A-Fa-f]{4}([.-])[0-9A-Fa-f]{4}\3[0-9A-Fa-f]{4})(?![0-9A-Fa-f:.-])/g;

/** Keeps the shape (length, spaces, letter case, digits) so fixed-width tables still line up. */
function sameShape(original: string, digest: Buffer): string {
  let i = 0;
  const next = () => digest[i++ % digest.length]!;
  return [...original].map((c) => (/\s/.test(c) || /[^\p{L}\p{N}]/u.test(c) ? c : /\d/.test(c) ? String(next() % 10) : /[A-Z]/.test(c) ? String.fromCharCode(65 + (next() % 26)) : String.fromCharCode(97 + (next() % 26)))).join('');
}

/**
 * The text transform of one recording: a random key (never stored) makes
 * the stand-ins impossible to reverse by guessing, and the same original
 * always gets the same stand-in, so tables still join up.
 */
export class Anonymiser {
  private readonly key = randomBytes(32);
  private readonly known = new Map<string, { kind: Kind; to: string }>();
  readonly counts: Record<string, number> = {};

  private digest(kind: string, v: string) { return createHmac('sha256', this.key).update(`${kind}\u0000${v}`).digest(); }
  /** Stand-ins already handed out: never replaced again when text passes twice. */
  private readonly outputs = new Set<string>();
  private note(kind: Kind, from: string, to: string) {
    if (!this.known.has(from)) { this.known.set(from, { kind, to }); this.outputs.add(to); this.counts[kind] = (this.counts[kind] ?? 0) + 1; }
    return this.known.get(from)!.to;
  }

  /** A serial in vendor form; its 16-hex and dashed forms follow. */
  serial(vendor: string, hex8: string): string {
    if (this.outputs.has(vendor + hex8)) return vendor + hex8;
    const d = this.digest('serial', vendor + hex8);
    const to = vendor + d.subarray(0, 4).toString('hex').toUpperCase();
    this.note('serial', vendor + hex8, to);
    return to;
  }
  private ip(octets: string[]): string {
    const original = octets.join('.');
    if (this.outputs.has(original)) return original;
    const n = Number(octets[0]);
    if (octets.some((o) => Number(o) > 255)) return original; // not an address
    if (original === '0.0.0.0' || n === 255 || n === 127 || octets.every((o) => o === '255' || o === '0')) return original; // masks, loopback, unset
    const d = this.digest('address', original);
    const to = octets.map((o, i) => { const len = o.length; const lo = len === 1 ? 1 : 10 ** (len - 1); const hi = len === 3 ? 199 : 10 ** len - 1; return String(lo + (d[i]! % (hi - lo + 1))); }).join('.');
    return this.note('address', original, to);
  }
  private mac(m: string): string {
    if (this.outputs.has(m)) return m;
    const d = this.digest('mac', m.toLowerCase());
    let i = 0;
    // A locally administered unicast address (02:...), in the original layout and case.
    const hex = ('02' + d.subarray(0, 5).toString('hex')).split('');
    const upper = m === m.toUpperCase() && /[A-F]/.test(m);
    const to = m.replace(/[0-9A-Fa-f]/g, () => { const c = hex[i++]!; return upper ? c.toUpperCase() : c; });
    return this.note('mac', m, to);
  }
  /** A whole value of a kind, e.g. a description found by the parser. */
  value(kind: Kind, v: string): string {
    const s = v.trim();
    if (s.length < 2) return v;
    const existing = this.known.get(s);
    if (existing) return existing.to;
    if (kind === 'serial') {
      const f = vendorSerial(s.replace('-', ''));
      const m = /^([A-Z][A-Z0-9]{3})([0-9A-F]{8})$/.exec(f);
      return m ? this.serial(m[1]!, m[2]!) : this.note('serial', s, sameShape(s, this.digest('serial', s)));
    }
    return this.note(kind, s, kind === 'secret' ? '*'.repeat(s.length) : sameShape(s, this.digest(kind, s)));
  }

  /** Learns the sensitive values a driver found in its results. */
  learn(results: unknown, facts: DetectInput & { sys_name?: string } = {}) {
    const walk = (x: unknown, key?: string) => {
      if (typeof x === 'string') { const k = key && SENSITIVE_KEYS[key]; if (k) this.value(k, x); return; }
      if (Array.isArray(x)) { for (const y of x) walk(y, key); return; }
      if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, k);
    };
    walk(results);
    if (facts.sys_name) this.value('hostname', facts.sys_name);
  }

  /** Learns names and secrets from configuration text (before `text` runs over it). */
  learnConfig(text: string) {
    for (const m of text.matchAll(CONFIG_NAME)) { const v = m[2]!.replace(/^"(.*)"$/, '$1'); this.value(/hostname|sysname/i.test(m[1]!) ? 'hostname' : 'description', v); }
    for (const m of text.matchAll(CONFIG_SECRET)) this.value('secret', m[2]!.replace(/^"(.*)"$/, '$1'));
  }

  /** Every learned value, then serials, addresses and MACs by their shape. */
  text(s: string): string {
    let out = s;
    // Longest first, whole words only: a 6-digit account number never changes part of a counter.
    const known = [...this.known.entries()].filter(([k, v]) => k.length >= 4 && v.kind !== 'address' && v.kind !== 'mac').sort((a, b) => b[0].length - a[0].length);
    const word = (from: string, to: string) => { out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu'), () => to); };
    for (const [from, { kind, to }] of known) {
      word(from, to);
      if (kind === 'serial' && /^[A-Z][A-Z0-9]{3}[0-9A-F]{8}$/.test(from)) { word(hexSerial(from), hexSerial(to)); word(`${from.slice(0, 4)}-${from.slice(4)}`, `${to.slice(0, 4)}-${to.slice(4)}`); }
    }
    out = out.replace(SERIAL, (all, v: string, h: string) => { const to = this.serial(v, h); return all.includes('-') ? `${to.slice(0, 4)}-${to.slice(4)}` : to; });
    out = out.replace(HEX_SERIAL, (all: string) => { const f = vendorSerial(all); return f === all || this.outputs.has(f) ? all : hexSerial(this.serial(f.slice(0, 4), f.slice(4))); });
    out = out.replace(IPV4, (_all, a: string, b: string, c: string, d: string) => this.ip([a, b, c, d]));
    out = out.replace(MAC, (m: string) => this.mac(m));
    return out;
  }

  /** The transform applied to every string inside a JSON value. */
  deep<T>(v: T): T {
    if (typeof v === 'string') return this.text(v) as T;
    if (Array.isArray(v)) return v.map((x) => this.deep(x)) as T;
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.deep(x)])) as T;
    return v;
  }

  /** Originals of at least 4 characters, for the leftover check. */
  originals(): string[] { return [...this.known.entries()].filter(([k, v]) => k.length >= 4 && k !== v.to).map(([k]) => k); }
}

const octetsText = (hex: string) => { const b = Buffer.from(hex, 'hex'); const t = b.toString('latin1'); return /^[\x20-\x7e\t\r\n]*$/.test(t) ? t : null; };

const unset = (v: string) => /^(0x)?0*$|^N\/?A$|^-+$/i.test(v);
/** Masks secret fields in place, whatever their length (the word pass only handles values of 4+ characters). */
function maskSecrets(text: string, config: boolean): string {
  const mask = (v: string) => v.replace(/[^"]/g, '*');
  let out = text.replace(FIELD_SECRET, (all, pre: string, v: string) => (unset(v) ? all : pre + mask(v)));
  if (config) out = out.replace(CONFIG_SECRET, (_all, pre: string, v: string) => pre + mask(v));
  return out;
}

/** The recorded answers with every sensitive value replaced. */
export function anonymiseRecorded(a: Anonymiser, cli: readonly RecordedCommand[], snmp: readonly RecordedSnmp[], facts: DetectInput & { sys_name?: string }) {
  for (const c of cli) {
    if (!c.output) continue;
    if (CONFIG_COMMAND.test(c.command)) a.learnConfig(c.output);
    for (const m of c.output.matchAll(FIELD_SECRET)) if (!unset(m[2]!)) a.value('secret', m[2]!);
  }
  const vb = (v: JsonVarbind): JsonVarbind => {
    if (v.encoding !== 'hex') return typeof v.value === 'string' ? { ...v, value: a.text(v.value) } : v;
    const t = octetsText(String(v.value));
    return t === null ? v : { ...v, value: Buffer.from(a.text(t), 'latin1').toString('hex') };
  };
  const err = (e?: RecordedError) => (e ? a.deep(e) : undefined);
  return {
    cli: cli.map((c) => ({ ...(c.mode ? { mode: a.text(c.mode) } : {}), command: a.text(c.command), ...(c.output !== undefined ? { output: maskSecrets(a.text(c.output), CONFIG_COMMAND.test(c.command)) } : {}), ...(c.error ? { error: err(c.error)! } : {}) })),
    snmp: snmp.map((s): RecordedSnmp => ({ ...s, ...(s.varbinds ? { varbinds: s.varbinds.map(vb) } : {}), ...(s.error ? { error: err(s.error)! } : {}) })),
    facts: a.deep(facts),
  };
}

/** Opens a driver session on a recording and runs the read exercise. */
export async function replay(driver: Driver, r: Pick<Recording, 'cli' | 'snmp' | 'settings'>, o: { onus?: number; backup?: boolean } = {}): Promise<{ results: OpResult[]; missing: string[] }> {
  const { transports, missing } = replayTransports(r);
  const log = { debug() {}, info() {}, warn() {} };
  let session: DeviceSession;
  try {
    session = await driver.open({ olt_id: 'replay', transports, settings: r.settings, log, signal: new AbortController().signal });
  } catch (e) {
    return { results: [{ op: 'open', ok: false, error: { code: e instanceof DriverError ? e.code : 'internal', message: (e as Error).message } }], missing };
  }
  try { return { results: await exercise(session, o), missing }; } finally { await session.close().catch(() => undefined); }
}

/** The differences between two result lists, as readable lines (empty when equal). */
export function compareResults(expected: readonly OpResult[], actual: readonly OpResult[]): string[] {
  const out: string[] = [];
  const byOp = new Map(actual.map((r) => [r.op, r]));
  for (const e of expected) {
    const a = byOp.get(e.op);
    if (!a) { out.push(`${e.op}: no longer run`); continue; }
    byOp.delete(e.op);
    if (e.ok !== a.ok) { out.push(`${e.op}: ${e.ok ? `now fails: ${a.error?.message}` : 'now succeeds'}`); continue; }
    const ej = JSON.stringify(e.ok ? e.result : e.error), aj = JSON.stringify(a.ok ? a.result : a.error);
    if (ej !== aj) out.push(`${e.op}: result differs${firstDifference(e.ok ? e.result : e.error, a.ok ? a.result : a.error)}`);
  }
  for (const op of byOp.keys()) out.push(`${op}: new operation`);
  return out;
}

function firstDifference(a: unknown, b: unknown, path = ''): string {
  if (JSON.stringify(a) === JSON.stringify(b)) return '';
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) { const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}${Array.isArray(a) ? `[${k}]` : `.${k}`}`); if (d) return d; }
  }
  const show = (x: unknown) => (x === undefined ? 'absent' : JSON.stringify(x).slice(0, 80));
  return ` at ${path || 'top'}: expected ${show(a)}, got ${show(b)}`;
}

/** Results for the anonymisation check: a backup is kept as a digest, which any replacement must change. */
export function withoutBackupContent(results: readonly OpResult[]): OpResult[] {
  return results.map((r) => (r.op === 'config.backup' && r.ok ? { ...r, result: { ...(r.result as object), content: 'compared elsewhere' } } : r));
}

/** A device fingerprint that names nothing: sha256 of the chassis serial, 16 hex digits. */
export function deviceId(results: readonly OpResult[]): string | null {
  const chassis = results.find((r) => r.op === 'inventory.readChassis' && r.ok)?.result as { identity?: { serial?: string }; boards?: { serial?: string; kind?: string }[] } | undefined;
  const identity = (results.find((r) => r.op === 'identity')?.result as { identity?: { serial?: string } } | undefined)?.identity;
  const serial = identity?.serial ?? chassis?.identity?.serial ?? chassis?.boards?.filter((b) => b.serial).map((b) => b.serial).sort().join(',');
  return serial ? createHash('sha256').update(serial).digest('hex').slice(0, 16) : null;
}
