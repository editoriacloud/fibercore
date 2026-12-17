/**
 * A Huawei MA5800 that lives in memory: the same text a real OLT prints for
 * the commands the driver uses (illustrative formats, see parse.ts). Used by
 * the tests and by `node server.js simulate-olt`, so the whole product can
 * be tried without hardware.
 */
import { ScriptedDevice, type SimResponse } from '../../../driver-sdk/src/index.ts';
import { hexSerial, vendorSerial } from './parse.ts';

export interface SimOnu { slot: number; port: number; onu_id: number; serial: string; state: 'online' | 'offline' | 'LOS'; description?: string; control?: 'active' | 'deactive'; line?: string; srv?: string; resets?: number; rx?: number; down_cause?: string }
export interface SimServicePort { index: number; vlan: number; slot: number; port: number; onu_id: number; gemport: number; user_vlan: number }
export interface SimBoard { slot: number; name: string; status: string; ports?: { type: string; state: 'Online' | 'Offline' | 'Up' | 'Down' }[] }

export interface HuaweiSimState {
  hostname: string;
  model: string;
  version: string;
  boards: SimBoard[];
  onus: SimOnu[];
  autofind: { slot: number; port: number; serial: string; equipment: string; software: string }[];
  lineProfiles: { id: number; name: string }[];
  srvProfiles: { id: number; name: string }[];
  vlans: number[];
  servicePorts: SimServicePort[];
}

export function defaultHuaweiState(): HuaweiSimState {
  const gpon = (n: number, online: number) => Array.from({ length: n }, (_, i) => ({ type: 'GPON', state: (i < online ? 'Online' : 'Offline') as 'Online' | 'Offline' }));
  return {
    hostname: 'MA5800-SIM',
    model: 'MA5800-X7',
    version: 'MA5800V100R019C10',
    boards: [
      { slot: 1, name: 'H901GPHF', status: 'Normal', ports: gpon(16, 2) },
      { slot: 2, name: 'H901GPHF', status: 'Normal', ports: gpon(16, 0) },
      { slot: 3, name: 'H901XSHF', status: 'Failed' },
      { slot: 8, name: 'H901MPLA', status: 'Active_normal' },
      { slot: 9, name: 'H901MPLA', status: 'Standby_normal' },
      { slot: 10, name: 'H901PILA', status: 'Normal' },
      { slot: 12, name: 'H901NXED', status: 'Normal', ports: [{ type: '10GE', state: 'Up' }, { type: '10GE', state: 'Up' }, { type: 'GE', state: 'Down' }, { type: 'GE', state: 'Down' }] },
    ],
    onus: [
      { slot: 1, port: 0, onu_id: 0, serial: '48575443A1B2C3D4', state: 'online', description: 'Cust 1042' },
      { slot: 1, port: 0, onu_id: 1, serial: '48575443A1B2C3D5', state: 'offline' },
      { slot: 1, port: 1, onu_id: 0, serial: '5A544547C0FFEE01', state: 'online', description: 'Shop 7' },
    ],
    autofind: [{ slot: 1, port: 1, serial: '48575443DEADBEEF', equipment: 'EG8145V5', software: 'V5R019C10S125' }],
    lineProfiles: [{ id: 0, name: 'line-profile_default_0' }, { id: 10, name: 'FTTH_LINE' }],
    srvProfiles: [{ id: 0, name: 'srv-profile_default_0' }, { id: 10, name: 'FTTH_SRV' }],
    vlans: [1, 100, 200, 300],
    servicePorts: [{ index: 0, vlan: 100, slot: 1, port: 0, onu_id: 0, gemport: 1, user_vlan: 100 }],
  };
}

const RULE = '  ' + '-'.repeat(73);

function render(state: HuaweiSimState, line: string): string | null {
  if (line === 'display version') {
    return [`Huawei Integrated Access Software (${state.model.split('-')[0]}).`, 'Copyright(C) Huawei Technologies Co., Ltd. 2002-2020. All rights reserved.', RULE,
      `  VERSION : ${state.version}`, '  PATCH   : SPC200', `  PRODUCT : ${state.model}`, '  Uptime is 12 day(s), 3 hour(s), 4 minute(s), 5 second(s)', RULE].join('\n');
  }
  if (line === 'display board 0') {
    const rows = Array.from({ length: 18 }, (_, slot) => {
      const b = state.boards.find((x) => x.slot === slot);
      return b ? `  ${String(slot).padEnd(6)}  ${b.name.padEnd(10)} ${b.status.padEnd(16)}` : `  ${slot}`;
    });
    return [RULE, '  SlotID  BoardName  Status          SubType0 SubType1    Online/Offline', RULE, ...rows, RULE].join('\n');
  }
  const bm = /^display board 0\/(\d+)$/.exec(line);
  if (bm) {
    const b = state.boards.find((x) => x.slot === Number(bm[1]));
    if (!b) return 'Failure: The board does not exist';
    if (/fail/i.test(b.status)) return 'Failure: The board is not in normal state';
    const head = [RULE, `  Board Name        : ${b.name}`, `  Board Status      : ${b.status}`, RULE];
    if (!b.ports) return head.join('\n');
    return [...head, '  Port  Port Type  Port Status  Min Distance(km)  Max Distance(km)  Optical-module status', RULE,
      ...b.ports.map((p, i) => `  ${String(i).padStart(4)}  ${p.type.padEnd(9)}  ${p.state.padEnd(11)}  0                 20                In port`), RULE].join('\n');
  }
  if (line === 'display ont info 0 all') {
    if (!state.onus.length) return 'Failure: There is no ONT available';
    const fsp = (o: SimOnu) => `0/${String(o.slot).padStart(2)}/${o.port}`;
    return [RULE, '  F/S/P   ONT         SN         Control     Run      Config   Match    Protect', '          ID                     flag        state    state    state    side', RULE,
      ...state.onus.map((o) => `  ${fsp(o).padEnd(8)}${String(o.onu_id).padStart(3)}  ${o.serial}  ${(o.control ?? 'active').padEnd(10)}  ${o.state.padEnd(8)} normal   match    no`), RULE,
      '  F/S/P   ONT-ID   Description', RULE,
      ...state.onus.filter((o) => o.description).map((o) => `  ${fsp(o).padEnd(8)}${String(o.onu_id).padStart(6)}   ${o.description}`), RULE,
      `  In port 0/ 1/0 , the total of ONTs are: ${state.onus.length}, online: ${state.onus.filter((o) => o.state === 'online').length}`].join('\n');
  }
  if (line === 'display ont autofind all') {
    if (!state.autofind.length) return 'Failure: The automatically found ONTs do not exist';
    const blocks = state.autofind.map((a, i) => [`   Number              : ${i + 1}`, `   F/S/P               : 0/${a.slot}/${a.port}`,
      `   Ont SN              : ${a.serial} (HWTC-${a.serial.slice(8)})`, '   Password            : 0x00000000000000000000', '   Loid                : ',
      '   VenderID            : HWTC', `   Ont SoftwareVersion : ${a.software}`, `   Ont EquipmentID     : ${a.equipment}`].join('\n'));
    return ['   ' + '-'.repeat(76), blocks.join('\n   ' + '-'.repeat(76) + '\n'), '   ' + '-'.repeat(76), `   The number of GPON autofind ONT is ${state.autofind.length}`].join('\n');
  }
  const info = /^display ont info (\d+) (\d+) (\d+) (\d+)$/.exec(line);
  if (info) {
    const o = state.onus.find((x) => x.slot === +info[2]! && x.port === +info[3]! && x.onu_id === +info[4]!);
    if (!o) return 'Failure: The ONT does not exist';
    return [RULE, `  F/S/P                   : 0/${o.slot}/${o.port}`, `  ONT-ID                  : ${o.onu_id}`, `  Control flag            : ${o.control ?? 'active'}`,
      `  Run state               : ${o.state}`, '  Config state            : normal', `  SN                      : ${o.serial} (${vendorSerial(o.serial).slice(0, 4)}-${o.serial.slice(8)})`,
      `  Description             : ${o.description ?? ''}`, `  Last down cause         : ${o.down_cause ?? (o.state === 'LOS' ? 'LOS' : '-')}`, `  Line profile name       : ${o.line ?? 'FTTH_LINE'}`, `  Service profile name    : ${o.srv ?? 'FTTH_SRV'}`, RULE].join('\n');
  }
  if (line === 'display service-port all') {
    if (!state.servicePorts.length) return 'Failure: No service virtual port can be operated';
    return ['  ' + '-'.repeat(75), '  INDEX VLAN VLAN     PORT F/ S/ P VPI  VCI   FLOW  FLOW       RX   TX   STATE', '        ID   ATTR     TYPE                    TYPE  PARA', '  ' + '-'.repeat(75),
      ...state.servicePorts.map((r) => `  ${String(r.index).padStart(5)} ${String(r.vlan).padStart(4)} common   gpon 0/${r.slot} /${r.port}  ${r.onu_id}    ${r.gemport}     vlan  ${String(r.user_vlan).padEnd(10)} 6    6    up`), '  ' + '-'.repeat(75),
      `  Total : ${state.servicePorts.length}  (Up/Down :    ${state.servicePorts.length}/0)`].join('\n');
  }
  const sp = /^display service-port port 0\/(\d+)\/(\d+) ont (\d+)$/.exec(line);
  if (sp) {
    const rows = state.servicePorts.filter((r) => r.slot === +sp[1]! && r.port === +sp[2]! && r.onu_id === +sp[3]!);
    if (!rows.length) return 'Failure: No service virtual port can be operated';
    return ['  ' + '-'.repeat(75), '  INDEX VLAN VLAN     PORT F/ S/ P VPI  VCI   FLOW  FLOW       RX   TX   STATE', '        ID   ATTR     TYPE                    TYPE  PARA', '  ' + '-'.repeat(75),
      ...rows.map((r) => `  ${String(r.index).padStart(5)} ${String(r.vlan).padStart(4)} common   gpon 0/${r.slot} /${r.port}  ${r.onu_id}    ${r.gemport}     vlan  ${String(r.user_vlan).padEnd(10)} 6    6    up`), '  ' + '-'.repeat(75)].join('\n');
  }
  if (line === 'display current-configuration') {
    // Abridged but structurally faithful: a volatile header line, global sections, GPON interfaces and service ports.
    const slots = [...new Set(state.onus.map((o) => o.slot))].sort((a, b) => a - b);
    return [`[${state.model.split('-')[0]}${state.version}: ${Math.floor(Date.now() / 1000)}]`, '#', '[global-config]', ' <global-config>', `  sysname ${state.hostname}`,
      ...state.lineProfiles.filter((p) => p.id).flatMap((p) => [`  ont-lineprofile gpon profile-id ${p.id} profile-name "${p.name}"`, '   tcont 1 dba-profile-id 10', '   gem add 1 eth tcont 1', '   commit', '   quit']),
      ...state.srvProfiles.filter((p) => p.id).flatMap((p) => [`  ont-srvprofile gpon profile-id ${p.id} profile-name "${p.name}"`, '   ont-port eth adaptive pots adaptive', '   commit', '   quit']),
      '#', '[vlan-config]', ' <vlan-config>', ...state.vlans.filter((v) => v !== 1).map((v) => `  vlan ${v} smart`),
      '#', '[gpon]', ...slots.flatMap((slot) => [` <gpon-0/${slot}>`, `  interface gpon 0/${slot}`,
        ...state.onus.filter((o) => o.slot === slot).map((o) => `   ont add ${o.port} ${o.onu_id} sn-auth "${o.serial}" omci ont-lineprofile-name "${o.line ?? 'FTTH_LINE'}" ont-srvprofile-name "${o.srv ?? 'FTTH_SRV'}" desc "${o.description ?? ''}"`),
        ...state.onus.filter((o) => o.slot === slot && o.control === 'deactive').map((o) => `   ont deactivate ${o.port} ${o.onu_id}`), '  quit']),
      '#', '[bbs-config]', ' <bbs-config>',
      ...state.servicePorts.map((r) => `  service-port ${r.index} vlan ${r.vlan} gpon 0/${r.slot}/${r.port} ont ${r.onu_id} gemport ${r.gemport} multi-service user-vlan ${r.user_vlan} tag-transform translate`),
      '#', 'return'].join('\n');
  }
  if (line === 'display ont-lineprofile gpon all' || line === 'display ont-srvprofile gpon all') {
    const list = line.includes('line') ? state.lineProfiles : state.srvProfiles;
    return [RULE, '  Profile-ID  Profile-name', RULE, ...list.map((p) => `  ${String(p.id).padEnd(10)}  ${p.name}`), RULE, `  Total: ${list.length}`].join('\n');
  }
  return null;
}

const FAIL = (m: string): SimResponse => ({ output: `  Failure: ${m}` });

/** Configuration commands: interface gpon (ont ...) and config (service-port ...). */
function configure(state: HuaweiSimState, line: string, mode: string): SimResponse | null {
  const ifm = /^interface gpon 0\/(\d+)$/.exec(mode);
  if (ifm) {
    const slot = +ifm[1]!;
    const opt = /^display ont optical-info (\d+) all$/.exec(line);
    if (opt) {
      const on = state.onus.filter((o) => o.slot === slot && o.port === +opt[1]! && o.state === 'online');
      if (!on.length) return FAIL('The ONT does not exist or is offline');
      const dash = '  ' + '-'.repeat(77);
      return { output: [dash, '  ONT  Rx Power  Tx Power  OLT Rx ONT  Temperature  Voltage  Current  Distance', '  ID   (dBm)     (dBm)     Power(dBm)  (C)          (V)      (mA)     (m)', dash,
        ...on.map((o) => { const rx = o.rx ?? -18.5 - o.onu_id * 0.37; return `  ${String(o.onu_id).padEnd(5)}${rx.toFixed(2).padEnd(10)}${'2.13'.padEnd(10)}${(rx - 1.6).toFixed(2).padEnd(12)}${'45'.padEnd(13)}${'3.300'.padEnd(9)}${'12'.padEnd(9)}${1500 + o.onu_id * 37}`; }), dash].join('\n') };
    }
    const add = /^ont add (\d+) (\d+) sn-auth (\S+) omci ont-lineprofile-name (\S+) ont-srvprofile-name (\S+)(?: desc "([^"]*)")?$/.exec(line);
    if (add) {
      const [port, id, sn, lp, sp, desc] = [+add[1]!, +add[2]!, add[3]!, add[4]!, add[5]!, add[6]];
      if (state.onus.some((o) => o.slot === slot && o.port === port && o.onu_id === id)) return FAIL('The ONT ID has already existed');
      const hex = hexSerial(sn);
      if (state.onus.some((o) => o.serial === hex)) return FAIL('SN already exists');
      if (!state.lineProfiles.some((p) => p.name === lp)) return FAIL('The line profile does not exist');
      if (!state.srvProfiles.some((p) => p.name === sp)) return FAIL('The service profile does not exist');
      const seen = state.autofind.findIndex((a) => a.serial === hex);
      if (seen >= 0) state.autofind.splice(seen, 1);
      state.onus.push({ slot, port, onu_id: id, serial: hex, state: seen >= 0 ? 'online' : 'offline', line: lp, srv: sp, control: 'active', ...(desc ? { description: desc } : {}) });
      return { output: `  Number of ONTs that can be added: 1, success: 1\n  PortID :${port}, ONTID :${id}` };
    }
    const one = /^ont (delete|activate|deactivate|reset) (\d+) (\d+)$/.exec(line);
    if (one) {
      const i = state.onus.findIndex((o) => o.slot === slot && o.port === +one[2]! && o.onu_id === +one[3]!);
      if (i < 0) return FAIL('The ONT does not exist');
      const o = state.onus[i]!;
      if (one[1] === 'activate') { o.control = 'active'; return { output: '' }; }
      if (one[1] === 'deactivate') { o.control = 'deactive'; return { output: '' }; }
      const apply = () => {
        if (one[1] === 'delete') { state.onus.splice(state.onus.indexOf(o), 1); state.servicePorts = state.servicePorts.filter((r) => !(r.slot === slot && r.port === o.port && r.onu_id === o.onu_id)); return '  Number of ONTs that can be deleted: 1, success: 1'; }
        o.resets = (o.resets ?? 0) + 1;
        return '';
      };
      // The change happens only when the device reads the "yes" answer.
      const ok: SimResponse = { get output() { return apply(); } };
      const prompt = one[1] === 'delete' ? '  Are you sure to release the ONT? (y/n)[n]:' : '  Are you sure to reset the ONT? (y/n)[n]:';
      return { confirm: { prompt, yes: ok, no: { output: '' } } };
    }
    return null;
  }
  if (mode === 'config') {
    const add = /^service-port (\d+) vlan (\d+) gpon 0\/(\d+)\/(\d+) ont (\d+) gemport (\d+) multi-service user-vlan (\d+) tag-transform translate$/.exec(line);
    if (add) {
      const [index, vlan, slot, port, onu, gem, uv] = add.slice(1).map(Number) as [number, number, number, number, number, number, number];
      if (state.servicePorts.some((r) => r.index === index)) return FAIL('The service virtual port has existed already');
      if (!state.vlans.includes(vlan)) return FAIL('The VLAN does not exist');
      if (!state.onus.some((o) => o.slot === slot && o.port === port && o.onu_id === onu)) return FAIL('The ONT does not exist');
      state.servicePorts.push({ index, vlan, slot, port, onu_id: onu, gemport: gem, user_vlan: uv });
      return { output: '' };
    }
    const undo = /^undo service-port (\d+)$/.exec(line);
    if (undo) {
      const before = state.servicePorts.length;
      state.servicePorts = state.servicePorts.filter((r) => r.index !== +undo[1]!);
      return before === state.servicePorts.length ? FAIL('The service virtual port does not exist') : { output: '' };
    }
    const undoAll = /^undo service-port port 0\/(\d+)\/(\d+) ont (\d+)$/.exec(line);
    if (undoAll) {
      state.servicePorts = state.servicePorts.filter((r) => !(r.slot === +undoAll[1]! && r.port === +undoAll[2]! && r.onu_id === +undoAll[3]!));
      return { output: '' };
    }
    return null;
  }
  return null;
}

export function huaweiSimulator(state: HuaweiSimState = defaultHuaweiState(), opts: { pagerEvery?: number; chunk?: number } = {}): ScriptedDevice {
  const host = state.hostname;
  return new ScriptedDevice({
    mode: 'user',
    banner: `\r\nHuawei Integrated Access Software (${state.model.split('-')[0]}).\r\nCopyright(C) Huawei Technologies Co., Ltd. 2002-2020. All rights reserved.\r\n`,
    prompt: (mode) => (mode === 'user' ? `${host}>` : mode === 'privileged' ? `${host}#` : mode === 'config' ? `${host}(config)#` : `${host}(config-if-gpon-${mode.split(' ')[2]})#`),
    pager: { text: "---- More ( Press 'Q' to break ) ----", every: opts.pagerEvery ?? 24 },
    chunk_size: opts.chunk ?? 64,
    handle(line, mode): SimResponse {
      if (line === 'enable') return { mode: 'privileged' };
      if (line === 'config' && mode !== 'user') return { mode: 'config' };
      const gif = /^interface gpon 0\/(\d+)$/.exec(line);
      if (gif && mode === 'config') return state.boards.some((b) => b.slot === +gif[1]!) ? { mode: `interface gpon 0/${gif[1]}` } : FAIL('The board does not exist');
      if (line === 'quit') return { mode: mode === 'config' ? 'privileged' : mode.startsWith('interface') ? 'config' : 'user' };
      if (mode === 'user') return { output: '                  ^\r\n  % Unknown command, the error locates at \'^\'' };
      const conf = configure(state, line, mode);
      if (conf) return conf;
      const out = render(state, line);
      return { output: out ?? `                  ^\r\n  % Unknown command, the error locates at '^'` };
    },
  });
}
