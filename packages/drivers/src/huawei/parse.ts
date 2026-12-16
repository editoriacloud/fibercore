/**
 * Parsers for Huawei SmartAX display output. Pure functions over cleaned
 * text, so they are tested on fixtures without a device.
 *
 * ILLUSTRATIVE FORMATS: column layouts follow Huawei MA56xx/MA58xx
 * documentation. Each is pinned by golden fixtures recorded from real
 * devices before the family is marked `certified` (FC-P5-001 §11); until
 * then the families are `experimental`.
 */
import type { CardInfo, DiscoveredOnu, OnuOperState, OnuRecord, OpticalSample, PonRef, PonTechnology } from '../../../driver-sdk/src/index.ts';

export interface HuaweiVersion { model: string | null; firmware: string | null; patch: string | null; uptime_s: number | null }

export function parseVersion(text: string): HuaweiVersion {
  const field = (k: string) => new RegExp(String.raw`^[ \t]*${k}[ \t]*:[ \t]*(\S.*?)[ \t]*$`, 'mi').exec(text)?.[1] ?? null;
  const product = field('PRODUCT');
  const version = field('VERSION');
  const model = product ?? /\((MA5\d{3}[A-Z0-9-]*)\)/i.exec(text)?.[1] ?? (version ? /^(MA5\d{3}[A-Z]?)/i.exec(version)?.[1] ?? null : null);
  const up = /Uptime is (\d+) day\(s\), (\d+) hour\(s\), (\d+) minute\(s\), (\d+) second\(s\)/i.exec(text);
  return {
    model,
    firmware: version,
    patch: field('PATCH'),
    uptime_s: up ? ((Number(up[1]) * 24 + Number(up[2])) * 60 + Number(up[3])) * 60 + Number(up[4]) : null,
  };
}

export type BoardKind = 'control' | 'pon' | 'uplink' | 'power' | 'fan' | 'other';
export interface HuaweiBoard extends CardInfo { readonly kind: BoardKind; readonly vendor_status: string }

/** Board name → role. Names are like H901GPHF, H902GPHF, H901XSHF, H901MPLA, H901NXED, H901PILA. */
export function boardKind(name: string): BoardKind {
  const n = name.toUpperCase().replace(/^H\d{3}/, '');
  if (/^(GP|XG|XS|EP|XE|CG)/.test(n)) return 'pon';
  if (/^(MP|SCU|MCU|CCU)/.test(n)) return 'control';
  if (/^(X\dC|X\dCS|GIC|GIU|NX|ETH|OXC|GSC|CK)/.test(n)) return 'uplink';
  if (/^(PIL|PRT|PDB|PI)/.test(n)) return 'power';
  if (/FAN/.test(n)) return 'fan';
  return 'other';
}

function boardStatus(s: string): CardInfo['status'] {
  const v = s.toLowerCase();
  if (!v) return 'unknown';
  if (/normal/.test(v)) return 'normal';
  if (/fail|fault|abnormal/.test(v)) return 'fault';
  if (/offline|auto_find|autofind|config/.test(v)) return 'offline';
  return 'unknown';
}

/** `display board 0`: one row per slot; empty slots have no board name and are skipped. */
export function parseBoards(text: string): HuaweiBoard[] {
  const out: HuaweiBoard[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d{1,2})\s+(H\d{3}[A-Z0-9]+|[A-Z][A-Z0-9]{3,})\s+(\S+)?/.exec(line);
    if (!m) continue;
    out.push({ slot: Number(m[1]), type: m[2]!, status: boardStatus(m[3] ?? ''), vendor_status: m[3] ?? '', kind: boardKind(m[2]!) });
  }
  return out;
}

export interface HuaweiPort { port: number; type: string; kind: 'pon' | 'uplink'; technology: PonTechnology | 'ethernet' | 'combo_gpon_xgspon'; oper_up: boolean | null; speed_mbps: number | null; optical_module: boolean | null }

function portTech(type: string): HuaweiPort['technology'] | null {
  const t = type.toUpperCase();
  if (t === 'GPON') return 'gpon';
  if (t === 'XG-PON' || t === 'XGPON') return 'xgpon';
  if (t === 'XGS-PON' || t === 'XGSPON') return 'xgspon';
  if (t === 'GPON/XGS-PON' || t === 'COMBO') return 'combo_gpon_xgspon';
  if (t === 'EPON') return 'epon';
  if (t === '10G-EPON' || t === '10GEPON') return '10g-epon';
  if (/^(\d+)?GE$|^FE$|ETH/.test(t)) return 'ethernet';
  return null;
}
const SPEED: Record<string, number> = { FE: 100, GE: 1000, '10GE': 10000, '25GE': 25000, '40GE': 40000, '100GE': 100000 };

/** `display board 0/S`: the port table of one board. */
export function parsePorts(text: string): HuaweiPort[] {
  const out: HuaweiPort[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d{1,3})\s+([A-Za-z0-9/-]+)\s+(Online|Offline|Up|Down|Active|Inactive)\b(.*)$/i.exec(line);
    if (!m) continue;
    const tech = portTech(m[2]!);
    if (!tech) continue;
    const st = m[3]!.toLowerCase();
    const rest = m[4] ?? '';
    out.push({
      port: Number(m[1]), type: m[2]!.toUpperCase(), kind: tech === 'ethernet' ? 'uplink' : 'pon', technology: tech,
      oper_up: st === 'online' || st === 'up' || st === 'active',
      speed_mbps: SPEED[m[2]!.toUpperCase()] ?? null,
      optical_module: /in port/i.test(rest) ? true : /absence|not in port|offline/i.test(rest) ? false : null,
    });
  }
  return out;
}

export interface HuaweiOnu { pon: PonRef; onu_id: number; serial: string; control: string; run_state: OnuOperState; config_state: string; description?: string }

function runState(s: string): OnuOperState {
  const v = s.toLowerCase();
  if (v === 'online') return 'online';
  if (v === 'offline') return 'offline';
  if (v === 'los' || v === 'lof') return 'los';
  if (/dying/.test(v)) return 'dying_gasp';
  if (/power/.test(v)) return 'power_off';
  return 'unknown';
}

/** `display ont info 0 all`: state table, then an F/S/P + ONT-ID + description table. */
export function parseOntInfo(text: string): HuaweiOnu[] {
  const out = new Map<string, HuaweiOnu>();
  const desc = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\/\s*(\d+)\/(\d+)\s+(\d+)\s+([0-9A-F]{16})\s+(\S+)\s+(\S+)\s+(\S+)/i.exec(line);
    if (m) {
      const pon = { frame: Number(m[1]), slot: Number(m[2]), port: Number(m[3]) };
      out.set(`${pon.frame}/${pon.slot}/${pon.port}:${m[4]}`, { pon, onu_id: Number(m[4]), serial: vendorSerial(m[5]!), control: m[6]!, run_state: runState(m[7]!), config_state: m[8]! });
      continue;
    }
    const d = /^\s*(\d+)\/\s*(\d+)\/(\d+)\s+(\d+)\s{2,}(\S.*?)\s*$/.exec(line);
    if (d) desc.set(`${d[1]}/${d[2]}/${d[3]}:${d[4]}`, d[5]!);
  }
  return [...out.entries()].map(([k, o]) => (desc.has(k) ? { ...o, description: desc.get(k)! } : o));
}

export function toOnuRecord(o: HuaweiOnu): OnuRecord {
  return { target: { pon: o.pon, onu_id: o.onu_id, serial: o.serial }, admin_up: o.control.toLowerCase() === 'active', ...(o.description ? { description: o.description } : {}) };
}

/** `display ont autofind all`: blocks of "Key : value" lines separated by dashes. */
export function parseAutofind(text: string): DiscoveredOnu[] {
  const out: DiscoveredOnu[] = [];
  for (const block of text.split(/^\s*-{10,}\s*$/m)) {
    const f = (k: string) => new RegExp(String.raw`^[ \t]*${k}[ \t]*:[ \t]*(.*?)[ \t]*$`, 'mi').exec(block)?.[1]?.trim() || undefined;
    const fsp = f('F/S/P');
    const sn = f('Ont SN');
    if (!fsp || !sn) continue;
    const [frame, slot, port] = fsp.split('/').map((x) => Number(x.trim()));
    const hex = /^([0-9A-F]{16})/i.exec(sn)?.[1];
    const serial = hex ? vendorSerial(hex) : undefined;
    if (!serial || [frame, slot, port].some((x) => x === undefined || Number.isNaN(x))) continue;
    const model = f('Ont EquipmentID');
    const firmware = f('Ont SoftwareVersion');
    const loid = f('Loid');
    out.push({ pon: { frame: frame!, slot: slot!, port: port! }, serial, ...(model ? { model } : {}), ...(firmware ? { firmware } : {}), ...(loid ? { loid } : {}) });
  }
  return out;
}

/** 16-hex GPON serial → vendor form (48575443A1B2C3D4 → HWTCA1B2C3D4). Other forms pass through upper-cased. */
export function vendorSerial(s: string): string {
  const h = s.trim().toUpperCase();
  if (/^[0-9A-F]{16}$/.test(h)) {
    const v = Buffer.from(h.slice(0, 8), 'hex').toString('latin1');
    if (/^[A-Z0-9]{4}$/.test(v)) return v + h.slice(8);
  }
  return h;
}

/** Vendor-form serial → 16-hex form (what Huawei tables print). */
export function hexSerial(s: string): string {
  const v = s.trim().toUpperCase();
  return /^[A-Z0-9]{4}[0-9A-F]{8}$/.test(v) ? Buffer.from(v.slice(0, 4), 'latin1').toString('hex').toUpperCase() + v.slice(4) : v;
}

export interface OntDetail { serial: string; admin_up: boolean; online: boolean; line_profile?: string; service_profile?: string; description?: string; last_down_cause?: string }

/** `display ont info F S P ID`: "Key : value" lines. */
export function parseOntDetail(text: string): OntDetail | null {
  const f = (k: string) => new RegExp(String.raw`^[ \t]*${k}[ \t]*:[ \t]*(.*?)[ \t]*$`, 'mi').exec(text)?.[1]?.trim() || undefined;
  const sn = f('SN');
  if (!sn) return null;
  const lp = f('Line profile name');
  const sp = f('Service profile name');
  const desc = f('Description');
  const cause = f('Last down cause');
  return {
    serial: vendorSerial(sn.split(/\s+/)[0]!), admin_up: (f('Control flag') ?? '').toLowerCase() === 'active', online: (f('Run state') ?? '').toLowerCase() === 'online',
    ...(lp ? { line_profile: lp } : {}), ...(sp ? { service_profile: sp } : {}), ...(desc ? { description: desc } : {}),
    ...(cause && cause !== '-' ? { last_down_cause: cause } : {}),
  };
}

export interface ServicePortRow { index: number; svlan: number; frame: number; slot: number; port: number; onu_id: number; gemport: number; cvlan: number }

/** `display service-port port F/S/P ont ID` table rows. */
export function parseServicePorts(text: string): ServicePortRow[] {
  const out: ServicePortRow[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+\S+\s+gpon\s+(\d+)\/\s*(\d+)\s*\/\s*(\d+)\s+(\d+)\s+(\d+)\s+vlan\s+(\d+)/i.exec(line);
    if (m) out.push({ index: +m[1]!, svlan: +m[2]!, frame: +m[3]!, slot: +m[4]!, port: +m[5]!, onu_id: +m[6]!, gemport: +m[7]!, cvlan: +m[8]! });
  }
  return out;
}

/** `display ont-lineprofile gpon all` / `display ont-srvprofile gpon all`: "ID  name" rows. */
export function parseProfiles(text: string): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d{1,5})\s+([A-Za-z0-9][\w.\-/]*)\s*$/.exec(line);
    if (m) out.push({ id: m[1]!, name: m[2]! });
  }
  return out;
}

/** Maps a Huawei "Last down cause" to the canonical state (LOS, LOFi, dying-gasp, ...). */
export function downState(cause: string | undefined): OnuOperState {
  const v = (cause ?? '').toLowerCase();
  if (/\blos\b|lofi|lof\b|losi|fiber|fibre/.test(v)) return 'los';
  if (/dying/.test(v)) return 'dying_gasp';
  if (/power/.test(v)) return 'power_off';
  return 'offline';
}

const num = (s: string | undefined): number | null => (s === undefined || !/^-?\d+(\.\d+)?$/.test(s) ? null : Number(s));

/**
 * `display ont optical-info P all` (interface gpon F/S): one row per online ONU:
 * ONT-ID, ONU Rx, ONU Tx, OLT Rx, temperature, voltage, bias current, distance.
 */
export function parseOptical(text: string, frame: number, slot: number, port: number): OpticalSample[] {
  const out: OpticalSample[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(-?[\d.]+|-)\s+(-?[\d.]+|-)\s+(-?[\d.]+|-)\s+(-?[\d.]+|-)\s+(-?[\d.]+|-)\s+(-?[\d.]+|-)\s+(\d+|-)\s*$/.exec(line);
    if (!m) continue;
    out.push({ target: { pon: { frame, slot, port }, onu_id: Number(m[1]) }, onu_rx_dbm: num(m[2]), onu_tx_dbm: num(m[3]), olt_rx_dbm: num(m[4]),
      temperature_c: num(m[5]), voltage_v: num(m[6]), bias_ma: num(m[7]), distance_m: num(m[8]) });
  }
  return out;
}
