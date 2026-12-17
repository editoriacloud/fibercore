/** ZTE ZXA10 driver against the in-memory C320, through the real CLI engine (paged, chunked). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CliActionRunner, CliEngine, KeyedMutex, MemoryExecutionStore, PlanExecutor, zteDialect, type PlanningContext, type ProvisionIntent } from '../../driver-sdk/src/index.ts';
import { BUNDLED_DRIVERS, defaultZteState, detectHuawei, detectZte, zteDriver, zteParse, zteSimulator, type ZteSimState } from '../src/index.ts';
import { createZteLifecycle, ZTE_NAMING } from '../src/zte/plan.ts';

const log = { debug() {}, info() {}, warn() {} };

async function session(state: ZteSimState = defaultZteState(), settings: Record<string, unknown> = {}) {
  const sim = zteSimulator(state, { pagerEvery: 10, chunk: 9 });
  const engine = new CliEngine(sim, zteDialect, { default_timeout_ms: 3000 });
  await engine.ready();
  const s = await zteDriver.open({ olt_id: 'o1', transports: { cli: engine }, settings, log, signal: new AbortController().signal });
  const exec = new PlanExecutor({ runner: new CliActionRunner(engine), store: new MemoryExecutionStore(), lock: new KeyedMutex() });
  return { sim, engine, s, state, exec };
}

function planning(): PlanningContext {
  const used = new Map<string, Set<number>>();
  return {
    olt_id: 'o1', known: {},
    async allocate(kind, scope, preferred) {
      const set = used.get(`${kind}:${scope}`) ?? new Set<number>(); used.set(`${kind}:${scope}`, set);
      let v = preferred ?? 1;
      while (preferred === undefined && set.has(v)) v++;
      set.add(v); return v;
    },
  };
}

const PON = { frame: 1, slot: 1, port: 2 };
const intent = (over: Partial<ProvisionIntent> = {}): ProvisionIntent => ({
  target: { pon: PON, serial: 'ZTEGC0FFEE10', onu_id: 2 }, auth: { method: 'sn' }, description: 'Cust 3001', onu_type: 'ZTE-F660',
  service: { line_profile: '100M', flows: [{ name: 'internet', mode: 'routing', svlan: 100, cvlan: 100, gemport: 1 }] }, ...over,
});

test('detection: ZTE OID or text is required; model and family come from the text; vendors do not claim each other', () => {
  const r = detectZte({ sys_object_id: '1.3.6.1.4.1.3902.1082.1001', sys_descr: 'ZXA10 C320 Software, Version: V2.1.0' });
  assert.equal(r?.family_key, 'c300');
  assert.equal(r?.model, 'C320');
  assert.equal(r?.firmware, 'V2.1.0');
  assert.ok(r!.confidence >= 0.9);
  assert.equal(detectZte({ cli_banner: 'Welcome to ZXAN product C600 of ZTE Corporation' })?.family_key, 'c600');
  assert.equal(detectZte({ sys_descr: 'some switch C320' }), null, 'a model string alone is not enough');
  assert.equal(detectZte({ sys_object_id: '1.3.6.1.4.1.2011.2.248', sys_descr: 'Huawei Integrated Access Software MA5800-X7' }), null);
  assert.equal(detectHuawei({ sys_object_id: '1.3.6.1.4.1.3902.1082', sys_descr: 'ZXA10 C320' }), null);
  assert.ok(BUNDLED_DRIVERS.includes(zteDriver));
});

test('identity, cards and ports, ONUs with serial and type, discovery, used ids and uptime', async () => {
  const { s } = await session();
  assert.deepEqual(s.identity, { family_key: 'c300', model: 'C320', firmware: 'V2.1.0' });
  const ch = await s.inventory!.readChassis!();
  assert.equal(ch.boards.length, 6);
  assert.deepEqual(ch.boards.find((b) => b.slot === 5), { frame: 1, slot: 5, type: 'GTGO', status: 'offline', kind: 'pon', vendor_status: 'OFFLINE' });
  const pons = ch.ports.filter((p) => p.kind === 'pon');
  assert.equal(pons.length, 8 + 16, 'ports of the offline card are skipped');
  assert.equal(pons[0]!.name, 'gpon-olt_1/1/1');
  assert.equal(ch.ports.filter((p) => p.kind === 'uplink').length, 4);
  assert.equal((await s.inventory!.readPonPorts()).length, 24);

  const onus = await s.inventory!.readOnus();
  assert.deepEqual(onus[0], { target: { pon: { frame: 1, slot: 1, port: 1 }, onu_id: 1, serial: 'ZTEGC0FFEE01' }, admin_up: true, model: 'ZTE-F660' });
  assert.equal(onus.length, 3);
  assert.equal((await s.inventory!.readOnus(PON)).length, 1);
  assert.deepEqual(await s.discovery!.discover(), [{ pon: PON, serial: 'ZTEGC0FFEE10', model: 'F660' }]);
  assert.deepEqual((await s.inventory!.readUsedResources!()).map((u) => `${u.scope_key}:${u.value}`), ['1/1/1:1', '1/1/1:2', '1/1/2:1']);
  assert.equal((await s.telemetry!.readOltHealth!()).uptime_s, 12 * 86400 + 3 * 3600 + 4 * 60 + 5);
});

test('"No related information" answers are empty lists, not errors', async () => {
  const state = defaultZteState(); state.onus = []; state.uncfg = [];
  const { s } = await session(state);
  assert.deepEqual(await s.inventory!.readOnus(), []);
  assert.deepEqual(await s.discovery!.discover(), []);
  assert.deepEqual(await s.inventory!.readUsedResources!(), []);
});

test('profiles: T-CONT profiles as line profiles, and ONU types', async () => {
  const { s } = await session();
  const p = await s.inventory!.readProfiles!();
  assert.deepEqual(p.filter((x) => x.kind === 'line').map((x) => x.name), ['default', '100M', '1G']);
  assert.ok(p.some((x) => x.kind === 'onu_type' && x.name === 'ZTE-F660'));
});

test('telemetry: phase states with down causes, ONU and OLT receive power', async () => {
  const state = defaultZteState();
  state.onus.push({ ...state.onus[0]!, onu_id: 3, serial: 'ZTEGC0FFEE04', phase: 'OffLine', down_cause: 'DyingGasp' });
  const { s } = await session(state);
  const st = [];
  for await (const x of s.telemetry!.readOnuStatus!()) st.push(`${x.target.onu_id}@${x.target.pon.port}:${x.state}`);
  assert.deepEqual(st, ['1@1:online', '2@1:los', '1@2:online', '3@1:dying_gasp']);
  const opt = [];
  for await (const x of s.telemetry!.readOptical!()) opt.push(x);
  const one = opt.find((x) => x.target.onu_id === 1 && x.target.pon.port === 1)!;
  assert.equal(one.onu_rx_dbm, -19.4);
  assert.equal(one.olt_rx_dbm, -20.9);
  assert.equal(opt.find((x) => x.target.onu_id === 2)!.onu_rx_dbm, null, 'an ONU in LOS has no level');
});

test('lifecycle: provision the unconfigured ONU, verify by read-back, disable, enable, reboot, delete', async () => {
  const { s, exec, state } = await session();
  const plan = await s.lifecycle!.planProvision(intent(), planning());
  assert.deepEqual(plan.steps.map((x) => x.action.type === 'cli' ? `${x.action.mode} | ${x.action.commands.map((c) => c.text).join(' ; ')}` : ''), [
    'interface gpon-olt_1/1/2 | onu 2 type ZTE-F660 sn ZTEGC0FFEE10',
    'interface gpon-onu_1/1/2:2 | description "Cust 3001" ; tcont 1 profile 100M ; gemport 1 tcont 1 ; service-port 1 vport 1 user-vlan 100 vlan 100',
    'pon-onu-mng gpon-onu_1/1/2:2 | service internet gemport 1 vlan 100 ; vlan port eth_0/1 mode tag vlan 100',
  ]);
  const target = { pon: PON, onu_id: 2, serial: 'ZTEGC0FFEE10' };
  const r = await exec.execute(plan, { job_id: 'p1', verify: () => s.lifecycle!.readOnuConfig(target) });
  assert.equal(r.status, 'succeeded', JSON.stringify(r));
  assert.deepEqual(await s.lifecycle!.readOnuConfig(target), { exists: true, serial: 'ZTEGC0FFEE10', admin_up: true, online: true, line_profile: '100M', flows: [{ svlan: 100, cvlan: 100, gemport: 1 }] });
  assert.deepEqual(await s.discovery!.discover(), [], 'no longer unconfigured');
  assert.deepEqual(state.onus.at(-1)!.services, [{ name: 'internet', gemport: 1, vlan: 100 }]);

  assert.equal((await exec.execute(await s.lifecycle!.planAction(target, 'disable', planning()), { job_id: 'p2', verify: () => s.lifecycle!.readOnuConfig(target) })).status, 'succeeded');
  assert.equal((await s.lifecycle!.readOnuConfig(target)).admin_up, false);
  assert.equal((await exec.execute(await s.lifecycle!.planAction(target, 'enable', planning()), { job_id: 'p3', verify: () => s.lifecycle!.readOnuConfig(target) })).status, 'succeeded');
  assert.equal((await exec.execute(await s.lifecycle!.planAction(target, 'reboot', planning()), { job_id: 'p4' })).status, 'succeeded');
  assert.equal(state.onus.at(-1)!.resets, 1, 'the reboot was confirmed with "yes"');
  const del = await exec.execute(await s.lifecycle!.planDelete(target, planning()), { job_id: 'p5', verify: () => s.lifecycle!.readOnuConfig(target) });
  assert.equal(del.status, 'succeeded', JSON.stringify(del));
  assert.equal((await s.lifecycle!.readOnuConfig(target)).exists, false);
  assert.deepEqual(await s.discovery!.discover(), [{ pon: PON, serial: 'ZTEGC0FFEE10', model: 'F660' }], 'a deleted ONU still on the fibre reports in again');
});

test('lifecycle: a missing VLAN on the OLT rolls the ONU back off the device', async () => {
  const { s, exec } = await session();
  const bad = intent({ service: { line_profile: '100M', flows: [{ name: 'internet', mode: 'routing', svlan: 100, cvlan: 100 }, { name: 'iptv', mode: 'bridging', svlan: 999, cvlan: 999, gemport: 2 }] } });
  const r = await exec.execute(await s.lifecycle!.planProvision(bad, planning()), { job_id: 'r1' });
  assert.equal(r.status, 'rolled_back', JSON.stringify(r.steps) + JSON.stringify(r.warnings));
  assert.equal((await s.lifecycle!.readOnuConfig({ pon: PON, onu_id: 2, serial: 'ZTEGC0FFEE10' })).exists, false);
  assert.deepEqual((await s.discovery!.discover()).map((d) => d.serial), ['ZTEGC0FFEE10'], 'still on the fibre, so unconfigured again');
});

test('the ONU type comes from the intent, then the OLT setting; without either the plan is refused', async () => {
  const none = await session();
  await assert.rejects(none.s.lifecycle!.planProvision(intent({ onu_type: undefined }), planning()), (e: Error & { code?: string }) => e.code === 'invalid_parameter' && /default_onu_type/.test(e.message));
  await assert.rejects(none.s.lifecycle!.planProvision(intent({ service: { flows: [] } }), planning()), /T-CONT profile/);
  const withDefault = await session(defaultZteState(), { default_onu_type: 'ZTE-F601' });
  const p = await withDefault.s.lifecycle!.planProvision(intent({ onu_type: undefined }), planning());
  assert.match(p.steps[0]!.action.type === 'cli' ? p.steps[0]!.action.commands[0]!.text : '', /type ZTE-F601 sn/);
  const own = await withDefault.s.lifecycle!.planProvision(intent(), planning());
  assert.match(own.steps[0]!.action.type === 'cli' ? own.steps[0]!.action.commands[0]!.text : '', /type ZTE-F660 sn/, 'the model\'s type wins over the setting');
  // Serials in 16-hex form are sent in the vendor form ZTE prints.
  const hex = await none.s.lifecycle!.planProvision(intent({ target: { pon: PON, serial: '5A544547C0FFEE10', onu_id: 2 } }), planning());
  assert.match(hex.steps[0]!.action.type === 'cli' ? hex.steps[0]!.action.commands[0]!.text : '', /sn ZTEGC0FFEE10$/);
});

test('C600 naming: gpon_olt-/gpon_onu- interfaces', async () => {
  const lc = createZteLifecycle(ZTE_NAMING.c600, async () => ({ exists: false, flows: [] }));
  const plan = await lc.planProvision(intent(), planning());
  assert.deepEqual(plan.steps.map((x) => x.action.type === 'cli' ? x.action.mode : ''), ['interface gpon_olt-1/1/2', 'interface gpon_onu-1/1/2:2', 'pon-onu-mng gpon_onu-1/1/2:2']);
});

test('config backup: running configuration as text, with the volatile time line marked', async () => {
  const { s } = await session();
  const b = await s.config!.backup!();
  const text = new TextDecoder().decode(b.content);
  assert.match(text, /^interface gpon-olt_1\/1\/1$/m);
  assert.match(text, /onu 1 type ZTE-F660 sn ZTEGC0FFEE01/);
  assert.ok(text.split('\n').some((l) => b.volatile_patterns!.some((p) => new RegExp(p).test(l))));
});

test('parsers tolerate odd spacing, C600 names and unknown rows', () => {
  assert.deepEqual(zteParse.parseOnuState('  gpon_onu-1/2/3:4   disable  disable  DyingGasp  1(GPON)\nnoise'), [{ pon: { frame: 1, slot: 2, port: 3 }, onu_id: 4, admin_up: false, phase: 'DyingGasp', state: 'dying_gasp' }]);
  assert.deepEqual(zteParse.parseUncfg('gpon_olt-1/2/3   5A544547ABCDEF01  N/A'), [{ pon: { frame: 1, slot: 2, port: 3 }, serial: 'ZTEGABCDEF01' }]);
  assert.equal(zteParse.parseDetail('nothing here'), null);
  assert.deepEqual(zteParse.parseVersion('garbage'), { model: null, firmware: null, uptime_s: null });
  assert.equal(zteParse.cardKind('GFGH'), 'pon');
  assert.equal(zteParse.cardKind('SCXN'), 'control');
});
