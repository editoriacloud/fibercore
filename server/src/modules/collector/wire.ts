/**
 * The wire format of device calls relayed through a remote collector
 * (FC-P10-009). Both ends use these: the core encodes arguments and decodes
 * results, the collector the reverse. JSON only: SNMP octet strings travel as
 * base64 and 64-bit counters as decimal strings, and a DriverError keeps its
 * code, message and JSON-safe detail.
 */
import type { CliRunOptions, SnmpVarbind } from '../drivers/sdk.ts';
import { DriverError } from '../drivers/sdk.ts';
import type { OpenedCredential } from '../inventory/credentials.ts';
import type { SealedTo } from '../../platform/crypto.ts';
import type { Check, LinkSpec } from '../drivers/runtime.ts';

export const CALL_CHANNEL = 'fc_collector_call';
export const RESULT_CHANNEL = 'fc_collector_result';
/** A walk returns its rows in one result; a bigger subtree is refused. */
export const MAX_WALK_ROWS = 50_000;
/** A collector closes a session nobody has used for this long. */
export const SESSION_IDLE_MS = 120_000;

export type WireVarbind = { oid: string; type: SnmpVarbind['type']; value: string | number | null; enc?: 'b64' | 'big' };
export type WireError = { code: string; message: string; detail?: Record<string, unknown> };

export interface OpenArgs { spec: Omit<LinkSpec, 'cli' | 'snmp'>; sealed: SealedTo | null }
/** What the core seals to the collector for an `open` call. */
export interface SealedCredentials { cli: OpenedCredential | null; snmp: OpenedCredential | null }
export interface OpenResult {
  facts: Record<string, string>;
  checks: { snmp?: Check; cli?: Check };
  failure: Check | null;
  host_key: string | null;
  snmp: boolean;
  cli: 'ssh' | 'telnet' | null;
}

export type CallArgs =
  | { op: 'open'; args: OpenArgs }
  | { op: 'cli.ready'; args: { driver_id: string; timeout_ms: number } }
  | { op: 'cli.run'; args: { command: string; options?: CliRunOptions } }
  | { op: 'snmp.get'; args: { oids: string[] } }
  | { op: 'snmp.walk'; args: { root: string; max_repetitions?: number } }
  | { op: 'snmp.set'; args: { varbinds: WireVarbind[] } }
  | { op: 'close'; args: Record<string, never> };
export type CallOp = CallArgs['op'];

/** A call as the collector receives it. */
export interface WireCall { id: string; session: string; op: CallOp; args: unknown }

export function encodeVarbind(v: SnmpVarbind): WireVarbind {
  if (v.value instanceof Uint8Array) return { oid: v.oid, type: v.type, value: Buffer.from(v.value).toString('base64'), enc: 'b64' };
  if (typeof v.value === 'bigint') return { oid: v.oid, type: v.type, value: v.value.toString(), enc: 'big' };
  return { oid: v.oid, type: v.type, value: v.value };
}

export function decodeVarbind(w: WireVarbind): SnmpVarbind {
  if (w.enc === 'b64') return { oid: w.oid, type: w.type, value: new Uint8Array(Buffer.from(String(w.value), 'base64')) };
  if (w.enc === 'big') return { oid: w.oid, type: w.type, value: BigInt(String(w.value)) };
  return { oid: w.oid, type: w.type, value: w.value };
}

const jsonSafe = (d: unknown): Record<string, unknown> | undefined => {
  if (!d || typeof d !== 'object') return undefined;
  try { return JSON.parse(JSON.stringify(d, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))) as Record<string, unknown>; } catch { return undefined; }
};

export function encodeError(e: unknown): WireError {
  if (e instanceof DriverError) { const detail = jsonSafe(e.detail); return { code: e.code, message: e.message, ...(detail ? { detail } : {}) }; }
  return { code: 'device_unreachable', message: (e as Error)?.message ?? String(e) };
}

export function decodeError(w: WireError): DriverError {
  return new DriverError(w.code as DriverError['code'], w.message, w.detail ? { detail: w.detail } : undefined);
}
