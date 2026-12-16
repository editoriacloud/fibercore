/** SNMP v2c / v3 transport (net-snmp) → SnmpChannel. Writes use the write community only. */
import snmp from 'net-snmp';
import { DriverError, type SnmpChannel, type SnmpVarbind } from '../sdk.ts';

export interface SnmpOptions {
  host: string; port: number; timeoutMs: number; retries?: number;
  v2c?: { read: string; write?: string };
  v3?: { username: string; level: 'noAuthNoPriv' | 'authNoPriv' | 'authPriv'; authProtocol?: string; authKey?: string; privProtocol?: string; privKey?: string };
}

const T = snmp.ObjectType;
function typeOf(t: number): SnmpVarbind['type'] {
  switch (t) {
    case T.Integer: return 'int';
    case T.OctetString: return 'octets';
    case T.OID: return 'oid';
    case T.IpAddress: return 'ip';
    case T.Counter: return 'counter32';
    case T.Gauge: return 'gauge';
    case T.TimeTicks: return 'timeticks';
    case T.Counter64: return 'counter64';
    default: return 'null';
  }
}
const TO_NET: Record<SnmpVarbind['type'], number> = { int: T.Integer, uint: T.Gauge, counter32: T.Counter, counter64: T.Counter64, gauge: T.Gauge, timeticks: T.TimeTicks, octets: T.OctetString, oid: T.OID, ip: T.IpAddress, null: T.Null };

function convert(vb: { oid: string; type: number; value: unknown }): SnmpVarbind {
  const type = typeOf(vb.type);
  let value: SnmpVarbind['value'] = null;
  if (type === 'octets') value = new Uint8Array(vb.value as Buffer);
  else if (type === 'counter64') value = Buffer.isBuffer(vb.value) ? BigInt('0x' + ((vb.value as Buffer).toString('hex') || '0')) : BigInt(vb.value as number);
  else if (type !== 'null') value = vb.value as string | number;
  return { oid: vb.oid, type, value };
}

function wrapErr(e: unknown, host: string): DriverError {
  const m = (e as Error)?.message ?? String(e);
  if (e instanceof snmp.RequestTimedOutError || /timed out/i.test(m)) return new DriverError('timeout', `SNMP request to ${host} timed out (wrong community or credentials also look like this).`);
  if (/authentication|unknown user|decrypt/i.test(m)) return new DriverError('auth_failed', `SNMP authentication with ${host} failed.`, { retryable: false });
  return new DriverError('device_unreachable', `SNMP to ${host} failed: ${m}`);
}

export function openSnmp(o: SnmpOptions): SnmpChannel & { close(): void } {
  const common = { port: o.port, timeout: o.timeoutMs, retries: o.retries ?? 1, version: snmp.Version2c, backoff: 1.5 };
  const v3 = (): unknown => {
    const u = o.v3!;
    const level = { noAuthNoPriv: snmp.SecurityLevel.noAuthNoPriv, authNoPriv: snmp.SecurityLevel.authNoPriv, authPriv: snmp.SecurityLevel.authPriv }[u.level];
    const auth: Record<string, number> = { md5: snmp.AuthProtocols.md5, sha: snmp.AuthProtocols.sha, sha224: snmp.AuthProtocols.sha224, sha256: snmp.AuthProtocols.sha256, sha384: snmp.AuthProtocols.sha384, sha512: snmp.AuthProtocols.sha512 };
    const priv: Record<string, number> = { des: snmp.PrivProtocols.des, aes: snmp.PrivProtocols.aes, aes256b: snmp.PrivProtocols.aes256b, aes256r: snmp.PrivProtocols.aes256r };
    return snmp.createV3Session(o.host, { name: u.username, level, ...(u.authProtocol ? { authProtocol: auth[u.authProtocol], authKey: u.authKey } : {}), ...(u.privProtocol ? { privProtocol: priv[u.privProtocol], privKey: u.privKey } : {}) }, { ...common, version: snmp.Version3 });
  };
  type Session = { get(o: string[], cb: (e: Error | null, v: { oid: string; type: number; value: unknown }[]) => void): void; set(v: unknown[], cb: (e: Error | null) => void): void; subtree(root: string, max: number, feed: (vbs: { oid: string; type: number; value: unknown }[]) => boolean | void, done: (e?: Error) => void): void; close(): void };
  const read = (o.v3 ? v3() : snmp.createSession(o.host, o.v2c!.read, common)) as Session;
  let write: Session | null = null;
  const writer = () => {
    if (o.v3) return read;
    if (!o.v2c?.write) throw new DriverError('unsupported', 'No SNMP write community is configured for this OLT.', { retryable: false });
    return (write ??= snmp.createSession(o.host, o.v2c.write, common) as Session);
  };
  return {
    get: (oids) => new Promise((resolve, reject) => read.get([...oids], (e, vbs) => {
      if (e) return reject(wrapErr(e, o.host));
      resolve(vbs.map((vb) => (snmp.isVarbindError(vb) ? { oid: vb.oid, type: 'null' as const, value: null } : convert(vb))));
    })),
    async *walk(root, opts) {
      const queue: SnmpVarbind[] = [];
      let done = false; let error: unknown = null; let wake: (() => void) | null = null;
      read.subtree(root, opts?.max_repetitions ?? 20, (vbs) => { for (const vb of vbs) if (!snmp.isVarbindError(vb)) queue.push(convert(vb)); wake?.(); }, (e) => { done = true; error = e ?? null; wake?.(); });
      while (true) {
        if (queue.length) { yield queue.shift()!; continue; }
        if (done) { if (error) throw wrapErr(error, o.host); return; }
        await new Promise<void>((r) => { wake = r; });
        wake = null;
      }
    },
    set: (vbs) => new Promise((resolve, reject) => {
      let s: Session;
      try { s = writer(); } catch (e) { return reject(e); }
      s.set(vbs.map((v) => ({ oid: v.oid, type: TO_NET[v.type], value: typeof v.value === 'bigint' ? Number(v.value) : v.value instanceof Uint8Array ? Buffer.from(v.value) : v.value })), (e) => (e ? reject(wrapErr(e, o.host)) : resolve()));
    }),
    close() { try { read.close(); } catch { /* closed */ } try { write?.close(); } catch { /* closed */ } },
  };
}
