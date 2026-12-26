/**
 * Parsers for ZTE ZXA10 (C300/C320, C600/C650/C620) show output. Pure
 * functions over cleaned text, tested on fixtures without a device.
 *
 * ILLUSTRATIVE FORMATS: column layouts follow ZTE ZXA10 GPON documentation.
 * Each is pinned by golden fixtures recorded from real devices before a
 * family is marked `certified` (FC-P5-001 §11); until then the families are
 * `experimental`.
 *
 * Numbering is the device's own (D155): PON ports are shelf/slot/port as
 * printed (`gpon-olt_1/2/3` → frame 1, slot 2, port 3), ONU ids start at 1.
 */
import type { CardInfo, DiscoveredOnu, OnuOperState, OpticalSample, PonRef } from '../../../driver-sdk/src/index.ts';
import { vendorSerial } from '../../../driver-sdk/src/index.ts';

export interface ZteVersion { model: string | null; firmware: string | null; uptime_s: number | null }

/** `show version`: "ZXA10 C320 Software, Version: V2.1.0, ..." and "System uptime is 1 days 2 hours 3 minutes 4 seconds". */
export function parseVersion(text: string): ZteVersion {
  const model = /\bZXA10\s+(C\d{3}[A-Z]?)\b/i.exec(text)?.[1]?.toUpperCase() ?? null;
  const firmware = /\bVersion:?\s*(V\d+(?:\.\d+)+\S*?),?(?:\s|$)/i.exec(text)?.[1] ?? null;
  const up = /uptime is\s+(?:(\d+)\s*days?)?\s*(?:(\d+)\s*hours?)?\s*(?:(\d+)\s*minutes?)?\s*(?:(\d+)\s*seconds?)?/i.exec(text);
  const uptime_s = up && up.slice(1).some((x) => x !== undefined) ? (+(up[1] ?? 0)) * 86400 + (+(up[2] ?? 0)) * 3600 + (+(up[3] ?? 0)) * 60 + (+(up[4] ?? 0)) : null;
  return { model, firmware, uptime_s };
}

export type ZteCardKind = 'control' | 'pon' | 'uplink' | 'power' | 'fan' | 'other';
export interface ZteCard extends CardInfo { readonly shelf: number; readonly kind: ZteCardKind; readonly ports: number; readonly vendor_status: string }

/** Card type → role. GPON line cards are GT*, GF* or GP*; control SMX*, SCX*, SFU*; uplinks HU*, GU*, XU*. */
export function cardKind(type: string): ZteCardKind {
  const t = type.toUpperCase();
  if (/^(GT|GF|GP)/.test(t)) return 'pon';
  if (/^(SMX|SCX|SFU|PFU)/.test(t)) return 'control';
  if (/^(HU|GU|XU|HG)/.test(t)) return 'uplink';
  if (/^(PRW|PRA|PW)/.test(t)) return 'power';
  if (/^FAN/.test(t)) return 'fan';
  return 'other';
}

function cardStatus(s: string): CardInfo['status'] {
  const v = s.toUpperCase();
  if (v === 'INSERVICE') return 'normal';
  if (v === 'OFFLINE') return 'offline';
  if (/FAIL|FAULT|MISMATCH/.test(v)) return 'fault';
  return 'unknown';
}

/** `show card`: Rack Shelf Slot CfgType RealType Port HardVer SoftVer Status. */
export function parseCards(text: string): ZteCard[] {
  const out: ZteCard[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    const type = m[5] === '-' || m[5] === 'N/A' ? m[4]! : m[5]!;
    out.push({ shelf: +m[2]!, slot: +m[3]!, type, ports: +m[6]!, status: cardStatus(m[9]!), kind: cardKind(type), vendor_status: m[9]!, ...(m[8] && m[8] !== '-' ? { firmware: m[8] } : {}) });
  }
  return out;
}

const ONU_NAME = /gpon[-_]onu[-_](\d+)\/(\d+)\/(\d+):(\d+)/;
const OLT_NAME = /gpon[-_]olt[-_](\d+)\/(\d+)\/(\d+)/;

export interface ZteOnuState { pon: PonRef; onu_id: number; admin_up: boolean; phase: string; state: OnuOperState }

/** ZTE phase state → FiberCore operational state. */
export function phaseState(phase: string): OnuOperState {
  const p = phase.toLowerCase();
  if (p === 'working') return 'online';
  if (p === 'los' || p === 'losi') return 'los';
  if (p === 'dyinggasp') return 'dying_gasp';
  if (p === 'offline') return 'offline';
  return 'unknown';
}

/** `show gpon onu state`: "1/1/1:1  enable  enable  working  1(GPON)". */
export function parseOnuState(text: string): ZteOnuState[] {
  const out: ZteOnuState[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(?:gpon[-_]onu[-_])?(\d+)\/(\d+)\/(\d+):(\d+)\s+(enable|disable)\s+(\S+)\s+(\S+)/i.exec(line);
    if (!m) continue;
    out.push({ pon: { frame: +m[1]!, slot: +m[2]!, port: +m[3]! }, onu_id: +m[4]!, admin_up: m[5]!.toLowerCase() === 'enable', phase: m[7]!, state: phaseState(m[7]!) });
  }
  return out;
}

export interface ZteOnuBase { pon: PonRef; onu_id: number; onu_type: string; serial: string | null }

/** `show gpon onu baseinfo`: "gpon-onu_1/1/1:1  ZTE-F660  sn  SN:ZTEGC0FFEE01  ready". */
export function parseBaseinfo(text: string): ZteOnuBase[] {
  const out: ZteOnuBase[] = [];
  for (const line of text.split('\n')) {
    const n = ONU_NAME.exec(line);
    if (!n || !/^\s*gpon/.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    const sn = /SN:([A-Za-z0-9]{12,16})/.exec(line)?.[1];
    out.push({ pon: { frame: +n[1]!, slot: +n[2]!, port: +n[3]! }, onu_id: +n[4]!, onu_type: cols[1] ?? '', serial: sn ? vendorSerial(sn) : null });
  }
  return out;
}

/** `show pon onu uncfg`: "gpon-olt_1/1/2  F660  ZTEGC0FFEE10  N/A". */
export function parseUncfg(text: string): DiscoveredOnu[] {
  const out: DiscoveredOnu[] = [];
  for (const line of text.split('\n')) {
    const o = OLT_NAME.exec(line);
    if (!o || !/^\s*gpon/.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    const sn = cols.find((c, i) => i > 0 && /^[A-Za-z0-9]{4}[0-9A-Fa-f]{8}$|^[0-9A-Fa-f]{16}$/.test(c));
    if (!sn) continue;
    const model = cols[1] && cols[1] !== sn && cols[1] !== 'N/A' ? cols[1] : undefined;
    out.push({ pon: { frame: +o[1]!, slot: +o[2]!, port: +o[3]! }, serial: vendorSerial(sn), ...(model ? { model } : {}) });
  }
  return out;
}

export interface ZteOnuDetail { serial: string; onu_type?: string; admin_up: boolean; online: boolean; phase: string; description?: string; last_down_cause?: string }

/** `show gpon onu detail-info gpon-onu_…`: "Key: value" lines, then an auth/offline history whose last Cause is the last down cause. */
export function parseDetail(text: string): ZteOnuDetail | null {
  const lines = text.split('\n');
  const rule = lines.findIndex((l) => /^\s*-{10,}\s*$/.test(l));
  const head = rule >= 0 ? lines.slice(0, rule) : lines;
  const f = (k: string) => {
    for (const l of head) { const m = new RegExp(`^\\s*${k}:\\s*(.*?)\\s*$`, 'i').exec(l); if (m) return m[1]!; }
    return undefined;
  };
  const sn = f('Serial number');
  if (!sn) return null;
  const phase = f('Phase state') ?? 'unknown';
  let cause: string | undefined;
  for (const l of rule >= 0 ? lines.slice(rule + 1) : []) {
    const m = /^\s*\d+\s+\S+\s+\S+\s+(\S+\s+\S+)\s+(\S+)\s*$/.exec(l);
    if (m && m[1] !== '0000-00-00 00:00:00') cause = m[2];
  }
  const type = f('Type'), desc = f('Description');
  return { serial: vendorSerial(sn), admin_up: (f('Admin state') ?? '').toLowerCase() === 'enable', online: phaseState(phase) === 'online', phase,
    ...(type ? { onu_type: type } : {}), ...(desc ? { description: desc } : {}), ...(cause ? { last_down_cause: cause } : {}) };
}

/** Down cause from the history → state. */
export function downState(cause: string | undefined): OnuOperState {
  return cause ? (/^los/i.test(cause) ? 'los' : /dying/i.test(cause) ? 'dying_gasp' : 'offline') : 'offline';
}

export interface ZteOnuConfig { tcont_profile?: string; description?: string; flows: { svlan: number; cvlan: number; gemport: number }[] }

/** `show running-config interface gpon-onu_…`: tcont/gemport/service-port lines of one ONU. */
export function parseOnuConfig(text: string): ZteOnuConfig {
  let tcont: string | undefined, desc: string | undefined;
  const flows: ZteOnuConfig['flows'] = [];
  for (const line of text.split('\n')) {
    const t = /^\s*tcont\s+\d+\s+profile\s+(\S+)/.exec(line);
    if (t && tcont === undefined) tcont = t[1];
    const d = /^\s*description\s+"?(.*?)"?\s*$/.exec(line);
    if (d) desc = d[1];
    const s = /^\s*service-port\s+\d+\s+vport\s+(\d+)\s+user-vlan\s+(\d+)\s+vlan\s+(\d+)/.exec(line);
    if (s) flows.push({ gemport: +s[1]!, cvlan: +s[2]!, svlan: +s[3]! });
  }
  return { ...(tcont ? { tcont_profile: tcont } : {}), ...(desc ? { description: desc } : {}), flows };
}

/** Names from `show gpon profile tcont` ("Profile name: X") and `show onu-type gpon` ("ONU type name: X"). */
export function parseNames(text: string, label: RegExp): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) { const m = new RegExp(`^\\s*${label.source}\\s*:\\s*(\\S+)`, 'i').exec(line); if (m) out.push(m[1]!); }
  return out;
}

/** `show pon power onu-rx|olt-rx gpon-olt_…`: "gpon-onu_1/1/1:1  -19.120(dbm)" or N/A. */
export function parsePower(text: string): Map<number, number | null> {
  const out = new Map<number, number | null>();
  for (const line of text.split('\n')) {
    const n = ONU_NAME.exec(line);
    if (!n) continue;
    const v = /(-?\d+(?:\.\d+)?)\s*\(dbm\)/i.exec(line);
    out.set(+n[4]!, v ? Number(v[1]) : null);
  }
  return out;
}

/** Joins the per-PON receive tables into samples. */
export function opticalSamples(pon: PonRef, ids: readonly number[], onuRx: Map<number, number | null>, oltRx: Map<number, number | null>): OpticalSample[] {
  return ids.map((id) => ({ target: { pon, onu_id: id }, onu_rx_dbm: onuRx.get(id) ?? null, olt_rx_dbm: oltRx.get(id) ?? null }));
}
