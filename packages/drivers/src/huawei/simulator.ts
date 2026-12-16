/**
 * A Huawei MA5800 that lives in memory: the same text a real OLT prints for
 * the commands the driver uses (illustrative formats, see parse.ts). Used by
 * the tests and by `node server.js simulate-olt`, so the whole product can
 * be tried without hardware.
 */
import { ScriptedDevice, type SimResponse } from '../../../driver-sdk/src/index.ts';

export interface SimOnu { slot: number; port: number; onu_id: number; serial: string; state: 'online' | 'offline' | 'LOS'; description?: string }
export interface SimBoard { slot: number; name: string; status: string; ports?: { type: string; state: 'Online' | 'Offline' | 'Up' | 'Down' }[] }

export interface HuaweiSimState {
  hostname: string;
  model: string;
  version: string;
  boards: SimBoard[];
  onus: SimOnu[];
  autofind: { slot: number; port: number; serial: string; equipment: string; software: string }[];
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
      ...state.onus.map((o) => `  ${fsp(o).padEnd(8)}${String(o.onu_id).padStart(3)}  ${o.serial}  active      ${o.state.padEnd(8)} normal   match    no`), RULE,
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
      if (line === 'quit') return { mode: mode === 'config' ? 'privileged' : mode.startsWith('interface') ? 'config' : 'user' };
      if (mode === 'user') return { output: '                  ^\r\n  % Unknown command, the error locates at \'^\'' };
      const out = render(state, line);
      return { output: out ?? `                  ^\r\n  % Unknown command, the error locates at '^'` };
    },
  });
}
