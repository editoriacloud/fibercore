/**
 * A ZTE ZXA10 C320 that lives in memory: the text a real OLT prints for the
 * commands the driver uses (illustrative formats, see parse.ts), and the
 * configuration commands applied as the device would, with its refusals.
 * Used by the tests and by `node server.js simulate-olt --vendor zte`.
 */
import { ScriptedDevice, type SimResponse } from '../../../driver-sdk/src/index.ts';

export interface ZteSimOnu {
  shelf: number; slot: number; port: number; onu_id: number; serial: string; type: string;
  phase: 'working' | 'LOS' | 'DyingGasp' | 'OffLine'; admin: boolean; description?: string;
  tconts: { t: number; profile: string }[]; gemports: { g: number; t: number }[];
  servicePorts: { index: number; vport: number; user_vlan: number; vlan: number }[];
  services: { name: string; gemport: number; vlan: number }[]; resets?: number; rx?: number; down_cause?: string;
}
export interface ZteSimCard { shelf: number; slot: number; type: string; ports: number; status: 'INSERVICE' | 'OFFLINE' | 'CONFIGFAILED' }

export interface ZteSimState {
  hostname: string;
  model: string;
  version: string;
  cards: ZteSimCard[];
  onus: ZteSimOnu[];
  uncfg: { shelf: number; slot: number; port: number; serial: string; model: string }[];
  tcontProfiles: string[];
  onuTypes: string[];
  vlans: number[];
}

const configured = (o: Pick<ZteSimOnu, 'shelf' | 'slot' | 'port' | 'onu_id' | 'serial' | 'type' | 'phase'> & Partial<ZteSimOnu>, profile = '100M', vlan = 100): ZteSimOnu => ({
  admin: true, tconts: [{ t: 1, profile }], gemports: [{ g: 1, t: 1 }], servicePorts: [{ index: 1, vport: 1, user_vlan: vlan, vlan }], services: [{ name: 'internet', gemport: 1, vlan }], ...o,
});

export function defaultZteState(): ZteSimState {
  return {
    hostname: 'ZXAN',
    model: 'C320',
    version: 'V2.1.0',
    cards: [
      { shelf: 1, slot: 1, type: 'GTGO', ports: 8, status: 'INSERVICE' },
      { shelf: 1, slot: 2, type: 'GTGH', ports: 16, status: 'INSERVICE' },
      { shelf: 1, slot: 3, type: 'SMXA', ports: 3, status: 'INSERVICE' },
      { shelf: 1, slot: 4, type: 'HUVQ', ports: 4, status: 'INSERVICE' },
      { shelf: 1, slot: 5, type: 'GTGO', ports: 8, status: 'OFFLINE' },
      { shelf: 1, slot: 6, type: 'PRWG', ports: 0, status: 'INSERVICE' },
    ],
    onus: [
      configured({ shelf: 1, slot: 1, port: 1, onu_id: 1, serial: 'ZTEGC0FFEE01', type: 'ZTE-F660', phase: 'working', description: 'Cust 2001' }),
      configured({ shelf: 1, slot: 1, port: 1, onu_id: 2, serial: 'ZTEGC0FFEE02', type: 'ZTE-F601', phase: 'LOS' }),
      configured({ shelf: 1, slot: 1, port: 2, onu_id: 1, serial: 'ZTEGC0FFEE03', type: 'ZTE-F670L', phase: 'working', description: 'Shop 12' }),
    ],
    uncfg: [{ shelf: 1, slot: 1, port: 2, serial: 'ZTEGC0FFEE10', model: 'F660' }],
    tcontProfiles: ['default', '100M', '1G'],
    onuTypes: ['ZTE-F601', 'ZTE-F612', 'ZTE-F660', 'ZTE-F670L'],
    vlans: [1, 100, 200, 300],
  };
}

const RULE = '-'.repeat(78);
const CODE = (n: number, m: string): SimResponse => ({ output: `%Code ${n}: ${m}` });
const NONE = CODE(66060, 'No related information to show.');
const INVALID: SimResponse = { output: "                 ^\n%Error 20200: Invalid input detected at '^' marker." };

const fsp = (o: { shelf: number; slot: number; port: number }) => `${o.shelf}/${o.slot}/${o.port}`;
const onuName = (o: ZteSimOnu) => `gpon-onu_${fsp(o)}:${o.onu_id}`;
const OLT = /^gpon-olt_(\d+)\/(\d+)\/(\d+)$/;
const ONU = /^gpon-onu_(\d+)\/(\d+)\/(\d+):(\d+)$/;

function findOnu(state: ZteSimState, name: string): ZteSimOnu | undefined {
  const m = ONU.exec(name);
  return m ? state.onus.find((o) => o.shelf === +m[1]! && o.slot === +m[2]! && o.port === +m[3]! && o.onu_id === +m[4]!) : undefined;
}
function ponExists(state: ZteSimState, name: string): { shelf: number; slot: number; port: number } | null {
  const m = OLT.exec(name);
  if (!m) return null;
  const [shelf, slot, port] = [+m[1]!, +m[2]!, +m[3]!];
  const c = state.cards.find((x) => x.shelf === shelf && x.slot === slot && /^(GT|GF|GP)/.test(x.type));
  return c && c.status === 'INSERVICE' && port >= 1 && port <= c.ports ? { shelf, slot, port } : null;
}
const onPon = (o: ZteSimOnu, pon: { shelf: number; slot: number; port: number } | null) => !pon || (o.shelf === pon.shelf && o.slot === pon.slot && o.port === pon.port);

function onuConfigLines(o: ZteSimOnu): string[] {
  return [`interface ${onuName(o)}`, `  name ONU-${o.slot}/${o.port}:${o.onu_id}`, ...(o.description ? [`  description ${o.description}`] : []), ...(o.admin ? [] : ['  shutdown']),
    ...o.tconts.map((t) => `  tcont ${t.t} profile ${t.profile}`), ...o.gemports.map((g) => `  gemport ${g.g} tcont ${g.t}`),
    ...o.servicePorts.map((s) => `  service-port ${s.index} vport ${s.vport} user-vlan ${s.user_vlan} vlan ${s.vlan}`), '!'];
}

function show(state: ZteSimState, line: string): SimResponse | null {
  if (line === 'show version') {
    return { output: [`ZXA10 ${state.model} Software, Version: ${state.version}, Release software`, 'Copyright (c) 2008-2020 by ZTE Corporation', 'Compiled Mar  4 2020, 10:20:30',
      'System uptime is 12 days 3 hours 4 minutes 5 seconds'].join('\n') };
  }
  if (line === 'show card') {
    return { output: ['Rack Shelf Slot CfgType RealType Port  HardVer SoftVer         Status', RULE,
      ...state.cards.map((c) => `1    ${String(c.shelf).padEnd(5)} ${String(c.slot).padEnd(4)} ${c.type.padEnd(7)} ${(c.status === 'OFFLINE' ? '-' : c.type).padEnd(8)} ${String(c.ports).padEnd(5)} V1.0.0  ${(c.status === 'OFFLINE' ? '-' : state.version).padEnd(15)} ${c.status}`)].join('\n') };
  }
  const st = /^show gpon onu (state|baseinfo)(?: (\S+))?$/.exec(line);
  if (st) {
    const pon = st[2] ? ponExists(state, st[2]) : null;
    if (st[2] && !pon) return CODE(32300, 'The interface does not exist.');
    const list = state.onus.filter((o) => onPon(o, pon));
    if (!list.length) return NONE;
    if (st[1] === 'state') {
      return { output: ['OnuIndex   Admin State  OMCC State  Phase State  Channel', RULE,
        ...list.map((o) => `${`${fsp(o)}:${o.onu_id}`.padEnd(11)}${(o.admin ? 'enable' : 'disable').padEnd(13)}${(o.phase === 'working' ? 'enable' : 'disable').padEnd(12)}${o.phase.padEnd(13)}1(GPON)`),
        `ONU Number: ${list.filter((o) => o.phase === 'working').length}/${list.length}`].join('\n') };
    }
    return { output: ['OnuIndex          Type          Mode     AuthInfo              State', RULE,
      ...list.map((o) => `${onuName(o).padEnd(18)}${o.type.padEnd(14)}sn       ${`SN:${o.serial}`.padEnd(22)}${o.phase === 'working' ? 'ready' : 'unknown'}`)].join('\n') };
  }
  if (line === 'show pon onu uncfg' || line === 'show gpon onu uncfg') {
    if (!state.uncfg.length) return NONE;
    return { output: ['OltIndex            Model                SN                 PW', RULE, ...state.uncfg.map((u) => `${`gpon-olt_${fsp(u)}`.padEnd(20)}${u.model.padEnd(21)}${u.serial.padEnd(19)}N/A`)].join('\n') };
  }
  const det = /^show gpon onu detail-info (\S+)$/.exec(line);
  if (det) {
    const o = findOnu(state, det[1]!);
    if (!o) return CODE(32310, 'The ONU does not exist.');
    const cause = o.down_cause ?? (o.phase === 'LOS' ? 'LOSi' : o.phase === 'DyingGasp' ? 'DyingGasp' : o.phase === 'OffLine' ? 'Offline' : undefined);
    return { output: [`ONU interface:          ${onuName(o)}`, `Name:                   ONU-${o.slot}/${o.port}:${o.onu_id}`, `Type:                   ${o.type}`, `State:                  ${o.phase === 'working' ? 'ready' : 'unknown'}`,
      `Admin state:            ${o.admin ? 'enable' : 'disable'}`, `Phase state:            ${o.phase}`, 'Config state:           success', 'Authentication mode:    sn', 'SN Bind:                enable with SN check',
      `Serial number:          ${o.serial}`, `Description:            ${o.description ?? ''}`, RULE, '     Authpass Time          OfflineTime             Cause',
      '   1   2026-12-01 10:00:00    2026-12-02 11:00:00     LOSi',
      cause ? `   2   2026-12-02 11:05:00    2026-12-16 08:30:00     ${cause}` : '   2   2026-12-02 11:05:00    0000-00-00 00:00:00'].join('\n') };
  }
  const rc = /^show running-config interface (\S+)$/.exec(line);
  if (rc) {
    const o = findOnu(state, rc[1]!);
    return o ? { output: ['Building configuration...', ...onuConfigLines(o), 'end'].join('\n') } : CODE(32310, 'The ONU does not exist.');
  }
  if (line === 'show running-config') {
    const pons = [...new Set(state.onus.map(fsp))].sort();
    return { output: ['Building configuration...', `! Time: ${new Date().toISOString()}`, `hostname ${state.hostname}`, '!', 'gpon',
      ...state.tcontProfiles.filter((p) => p !== 'default').map((p) => `  profile tcont ${p} type 4 maximum ${p === '1G' ? 1024000 : 102400}`), '!',
      ...state.vlans.filter((v) => v !== 1).map((v) => `vlan ${v}`), '!',
      ...pons.flatMap((p) => [`interface gpon-olt_${p}`, ...state.onus.filter((o) => fsp(o) === p).map((o) => `  onu ${o.onu_id} type ${o.type} sn ${o.serial}`), '!']),
      ...state.onus.flatMap(onuConfigLines),
      ...state.onus.filter((o) => o.services.length).flatMap((o) => [`pon-onu-mng ${onuName(o)}`, ...o.services.map((s) => `  service ${s.name} gemport ${s.gemport} vlan ${s.vlan}`), '!']),
      'end'].join('\n') };
  }
  if (line === 'show gpon profile tcont') return { output: state.tcontProfiles.flatMap((p) => [`Profile name : ${p}`, 'Type         : 4', `Maximum(kbps): ${p === '1G' ? 1024000 : 102400}`, '-'.repeat(32)]).join('\n') };
  if (line === 'show onu-type gpon') return { output: state.onuTypes.flatMap((t) => [`ONU type name:    ${t}`, 'PON type:         gpon', 'Description:      4ETH', '-'.repeat(32)]).join('\n') };
  const pw = /^show pon power (onu-rx|olt-rx) (\S+)$/.exec(line);
  if (pw) {
    const pon = ponExists(state, pw[2]!);
    if (!pon) return CODE(32300, 'The interface does not exist.');
    const list = state.onus.filter((o) => onPon(o, pon));
    if (!list.length) return NONE;
    return { output: ['Onu                 Rx power', RULE, ...list.map((o) => {
      const rx = o.rx ?? -19 - o.onu_id * 0.4;
      return `${onuName(o).padEnd(20)}${o.phase !== 'working' ? 'N/A' : `${(pw[1] === 'onu-rx' ? rx : rx - 1.5).toFixed(3)}(dbm)`}`;
    })].join('\n') };
  }
  return null;
}

/** Commands inside `interface gpon-olt_…`, `interface gpon-onu_…` and `pon-onu-mng gpon-onu_…`. */
function configure(state: ZteSimState, line: string, mode: string): SimResponse | null {
  const at = / (\S+)$/.exec(mode)?.[1] ?? '';
  if (mode.startsWith('interface gpon-olt_')) {
    const pon = ponExists(state, at)!;
    const add = /^onu (\d+) type (\S+) sn (\S+)$/.exec(line);
    if (add) {
      const [id, type, sn] = [+add[1]!, add[2]!, add[3]!.toUpperCase()];
      if (id < 1 || id > 128) return INVALID;
      if (state.onus.some((o) => onPon(o, pon) && o.onu_id === id)) return CODE(32301, 'The ONU ID is already used.');
      if (state.onus.some((o) => o.serial === sn)) return CODE(32302, 'The SN already exists.');
      if (!state.onuTypes.includes(type)) return CODE(32303, 'The ONU type does not exist.');
      const seen = state.uncfg.findIndex((u) => u.serial === sn);
      if (seen >= 0) state.uncfg.splice(seen, 1);
      state.onus.push({ ...pon, onu_id: id, serial: sn, type, phase: seen >= 0 ? 'working' : 'OffLine', admin: true, tconts: [], gemports: [], servicePorts: [], services: [] });
      return { output: '' };
    }
    const del = /^no onu (\d+)$/.exec(line);
    if (del) {
      const i = state.onus.findIndex((o) => onPon(o, pon) && o.onu_id === +del[1]!);
      if (i < 0) return CODE(32310, 'The ONU does not exist.');
      const [gone] = state.onus.splice(i, 1);
      // An ONU still on the fibre reports in again, unconfigured, as on a real OLT.
      if (gone!.phase === 'working') state.uncfg.push({ ...pon, serial: gone!.serial, model: gone!.type.replace(/^ZTE-/, '') });
      return { output: '' };
    }
    return null;
  }
  const o = findOnu(state, at);
  if (!o) return null;
  if (mode.startsWith('interface gpon-onu_')) {
    if (line === 'shutdown') { o.admin = false; return { output: '' }; }
    if (line === 'no shutdown') { o.admin = true; return { output: '' }; }
    const d = /^description "?([^"]*)"?$/.exec(line);
    if (d) { o.description = d[1]!; return { output: '' }; }
    const t = /^tcont (\d+) profile (\S+)$/.exec(line);
    if (t) {
      if (!state.tcontProfiles.includes(t[2]!)) return CODE(32320, 'The T-CONT profile does not exist.');
      o.tconts = [...o.tconts.filter((x) => x.t !== +t[1]!), { t: +t[1]!, profile: t[2]! }];
      return { output: '' };
    }
    const g = /^gemport (\d+) tcont (\d+)$/.exec(line);
    if (g) {
      if (!o.tconts.some((x) => x.t === +g[2]!)) return CODE(32321, 'The T-CONT does not exist.');
      o.gemports = [...o.gemports.filter((x) => x.g !== +g[1]!), { g: +g[1]!, t: +g[2]! }];
      return { output: '' };
    }
    const s = /^service-port (\d+) vport (\d+) user-vlan (\d+) vlan (\d+)$/.exec(line);
    if (s) {
      const [index, vport, uv, v] = s.slice(1).map(Number) as [number, number, number, number];
      if (!o.gemports.some((x) => x.g === vport)) return CODE(32322, 'The GEM port does not exist.');
      if (!state.vlans.includes(v)) return CODE(32330, 'The VLAN does not exist.');
      if (o.servicePorts.some((x) => x.index === index)) return CODE(32331, 'The service port already exists.');
      o.servicePorts.push({ index, vport, user_vlan: uv, vlan: v });
      return { output: '' };
    }
    return null;
  }
  if (mode.startsWith('pon-onu-mng ')) {
    const sv = /^service (\S+) gemport (\d+) vlan (\d+)$/.exec(line);
    if (sv) {
      if (!o.gemports.some((x) => x.g === +sv[2]!)) return CODE(32322, 'The GEM port does not exist.');
      o.services = [...o.services.filter((x) => x.name !== sv[1]), { name: sv[1]!, gemport: +sv[2]!, vlan: +sv[3]! }];
      return { output: '' };
    }
    if (/^vlan port eth_0\/\d+ mode tag vlan \d+$/.test(line)) return { output: '' };
    if (line === 'reboot') {
      return { confirm: { prompt: 'Confirm to reboot the ONU? [yes/no]:', yesWord: 'yes', yes: { get output() { o.resets = (o.resets ?? 0) + 1; return ''; } }, no: { output: '' } } };
    }
    return null;
  }
  return null;
}

export function zteSimulator(state: ZteSimState = defaultZteState(), opts: { pagerEvery?: number; chunk?: number } = {}): ScriptedDevice {
  const host = state.hostname;
  return new ScriptedDevice({
    mode: 'privileged',
    banner: `\r\nWelcome to ZXAN product ${state.model} of ZTE Corporation\r\n`,
    prompt: (mode) => (mode === 'privileged' ? `${host}#` : mode === 'config' ? `${host}(config)#` : mode.startsWith('interface ') ? `${host}(config-if)#` : `${host}(gpon-onu-mng)#`),
    pager: { text: '--More--', every: opts.pagerEvery ?? 24 },
    chunk_size: opts.chunk ?? 64,
    handle(line, mode): SimResponse {
      if (line === 'end') return { output: '', mode: 'privileged' };
      if (line === 'exit') return { output: '', mode: mode === 'config' ? 'privileged' : mode === 'privileged' ? 'privileged' : 'config' };
      if (line === 'configure terminal') return mode === 'privileged' ? { output: '', mode: 'config' } : INVALID;
      const enter = /^(interface|pon-onu-mng) (\S+)$/.exec(line);
      if (enter && mode === 'config') {
        if (enter[1] === 'interface' && OLT.test(enter[2]!)) return ponExists(state, enter[2]!) ? { output: '', mode: line } : CODE(32300, 'The interface does not exist.');
        return findOnu(state, enter[2]!) ? { output: '', mode: line } : CODE(32310, 'The ONU does not exist.');
      }
      if (line.startsWith('show ')) return show(state, line) ?? INVALID;
      return configure(state, line, mode) ?? INVALID;
    },
  });
}
