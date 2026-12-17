import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CliActionRunner, CliEngine, huaweiDialect, KeyedMutex, MemoryExecutionStore, PlanExecutor, type PlanningContext, type ProvisionIntent } from '../../driver-sdk/src/index.ts';
import { BUNDLED_DRIVERS, defaultHuaweiState, detectHuawei, genericSnmpDriver, huaweiDriver, huaweiParse, huaweiSimulator } from '../src/index.ts';

const log = { debug() {}, info() {}, warn() {} };

async function session(state = defaultHuaweiState()) {
  const sim = huaweiSimulator(state, { pagerEvery: 10, chunk: 9 });
  const engine = new CliEngine(sim, huaweiDialect, { default_timeout_ms: 3000 });
  await engine.ready();
  const s = await huaweiDriver.open({ olt_id: 'o1', transports: { cli: engine }, settings: {}, log, signal: new AbortController().signal });
  return { sim, engine, s };
}

test('detection: OID, sysDescr and banner each count; model and family come from the text', () => {
  const r = detectHuawei({ sys_object_id: '1.3.6.1.4.1.2011.2.248', sys_descr: 'Huawei Integrated Access Software MA5800-X7 V100R019C10' });
  assert.equal(r?.family_key, 'ma5800');
  assert.equal(r?.model, 'MA5800-X7');
  assert.ok(r!.confidence >= 0.9);
  assert.equal(detectHuawei({ cli_banner: 'Huawei Integrated Access Software (MA5608T).' })?.family_key, 'ma5600');
  assert.equal(detectHuawei({ sys_object_id: '1.3.6.1.4.1.3902.1082', sys_descr: 'ZXA10 C320' }), null);
  // The generic driver claims anything with SNMP identity, at very low confidence.
  assert.ok(genericSnmpDriver.detect({ sys_object_id: '1.3.6.1.4.1.3902.1082' })!.confidence < 0.1);
});

test('every bundled driver declares facets for its capabilities and a valid manifest', () => {
  const ids = new Set<string>();
  for (const d of BUNDLED_DRIVERS) {
    assert.ok(!ids.has(d.manifest.id)); ids.add(d.manifest.id);
    assert.match(d.manifest.sdk, /^\^1\./);
    for (const f of d.manifest.families) for (const p of f.model_patterns) new RegExp(p);
  }
});

test('identity, chassis, ONUs, discovery and uptime through the CLI engine (paged, chunked)', async () => {
  const { s, sim } = await session();
  assert.deepEqual(s.identity, { family_key: 'ma5800', model: 'MA5800-X7', firmware: 'MA5800V100R019C10' });
  const ch = await s.inventory!.readChassis!();
  assert.equal(ch.identity?.firmware, 'MA5800V100R019C10 SPC200');
  assert.deepEqual(ch.boards.map((b) => [b.slot, b.kind, b.status]), [[1, 'pon', 'normal'], [2, 'pon', 'normal'], [3, 'pon', 'fault'], [8, 'control', 'normal'], [9, 'control', 'normal'], [10, 'power', 'normal'], [12, 'uplink', 'normal']]);
  assert.equal(ch.ports.filter((p) => p.kind === 'pon').length, 32);
  const up = ch.ports.filter((p) => p.kind === 'uplink');
  assert.deepEqual(up.map((p) => [p.name, p.speed_mbps, p.oper_up]), [['0/12/0', 10000, true], ['0/12/1', 10000, true], ['0/12/2', 1000, false], ['0/12/3', 1000, false]]);
  assert.ok(!sim.received.includes('display board 0/3'), 'a failed board is not queried');
  const onus = await s.inventory!.readOnus();
  assert.equal(onus.length, 3);
  assert.deepEqual(onus[0], { target: { pon: { frame: 0, slot: 1, port: 0 }, onu_id: 0, serial: 'HWTCA1B2C3D4' }, admin_up: true, description: 'Cust 1042' });
  assert.equal((await s.inventory!.readOnus({ frame: 0, slot: 1, port: 1 })).length, 1);
  const found = await s.discovery!.discover();
  assert.deepEqual(found, [{ pon: { frame: 0, slot: 1, port: 1 }, serial: 'HWTCDEADBEEF', model: 'EG8145V5', firmware: 'V5R019C10S125' }]);
  const states = []; for await (const x of s.telemetry!.readOnuStatus!()) states.push(x.state);
  assert.deepEqual(states, ['online', 'offline', 'online']);
  assert.deepEqual(await s.telemetry!.readOltHealth!(), { uptime_s: ((12 * 24 + 3) * 60 + 4) * 60 + 5 });
  assert.equal(sim.received.filter((l) => l === 'enable').length, 1, 'enters privileged mode once');
});

test('"no ONTs" and "no autofind" answers are empty lists, not errors', async () => {
  const st = defaultHuaweiState(); st.onus = []; st.autofind = [];
  const { s } = await session(st);
  assert.deepEqual(await s.inventory!.readOnus(), []);
  assert.deepEqual(await s.discovery!.discover(), []);
});

test('parsers tolerate unknown rows and odd spacing', () => {
  assert.deepEqual(huaweiParse.parseBoards('  0\n  5   H901GPSF  Offline\n garbage line\n'), [{ slot: 5, type: 'H901GPSF', status: 'offline', vendor_status: 'Offline', kind: 'pon' }]);
  assert.equal(huaweiParse.parseVersion('VERSION : MA5608TV800R018C10\n').model, 'MA5608T');
  assert.deepEqual(huaweiParse.parsePorts('  0  XGS-PON  Online  0 20 In port\n  1  WEIRD  Online\n'), [{ port: 0, type: 'XGS-PON', kind: 'pon', technology: 'xgspon', oper_up: true, speed_mbps: null, optical_module: true }]);
});

function planning(start = 0): PlanningContext {
  const used = new Map<string, Set<number>>();
  return {
    olt_id: 'o1', known: {},
    async allocate(kind, scope, preferred) {
      const set = used.get(`${kind}:${scope}`) ?? new Set<number>(); used.set(`${kind}:${scope}`, set);
      let v = preferred ?? (kind === 'service_port' ? 100 + start : 0);
      while (preferred === undefined && set.has(v)) v++;
      set.add(v); return v;
    },
  };
}

test('lifecycle: provision the autofound ONU, verify by read-back, disable, reboot, delete', async () => {
  const { s, engine, sim } = await session();
  const st = (sim as unknown as { opts?: unknown }); void st;
  const intent: ProvisionIntent = { target: { pon: { frame: 0, slot: 1, port: 1 }, serial: 'HWTCDEADBEEF', onu_id: 1 }, auth: { method: 'sn' }, description: 'Cust 2001',
    service: { line_profile: 'FTTH_LINE', service_profile: 'FTTH_SRV', flows: [{ name: 'internet', mode: 'routing', svlan: 100, cvlan: 100, gemport: 1 }] } };
  const exec = new PlanExecutor({ runner: new CliActionRunner(engine), store: new MemoryExecutionStore(), lock: new KeyedMutex() });
  const plan = await s.lifecycle!.planProvision(intent, planning());
  const target = { pon: intent.target.pon, onu_id: 1, serial: 'HWTCDEADBEEF' };
  const r = await exec.execute(plan, { job_id: 'p1', verify: () => s.lifecycle!.readOnuConfig(target) });
  assert.equal(r.status, 'succeeded', JSON.stringify(r));
  const cfg = await s.lifecycle!.readOnuConfig(target);
  assert.deepEqual(cfg, { exists: true, serial: 'HWTCDEADBEEF', admin_up: true, online: true, line_profile: 'FTTH_LINE', service_profile: 'FTTH_SRV', flows: [{ svlan: 100, cvlan: 100, gemport: 1 }] });
  assert.deepEqual(await s.discovery!.discover(), [], 'no longer unconfigured');

  const off = await exec.execute(await s.lifecycle!.planAction(target, 'disable', planning()), { job_id: 'p2', verify: () => s.lifecycle!.readOnuConfig(target) });
  assert.equal(off.status, 'succeeded');
  assert.equal((await s.lifecycle!.readOnuConfig(target)).admin_up, false);
  assert.equal((await exec.execute(await s.lifecycle!.planAction(target, 'reboot', planning()), { job_id: 'p3' })).status, 'succeeded');
  const del = await exec.execute(await s.lifecycle!.planDelete(target, planning()), { job_id: 'p4', verify: () => s.lifecycle!.readOnuConfig(target) });
  assert.equal(del.status, 'succeeded', JSON.stringify(del));
  assert.equal((await s.lifecycle!.readOnuConfig(target)).exists, false);
});

test('lifecycle: a missing VLAN on the OLT rolls the ONU back off the device', async () => {
  const { s, engine } = await session();
  const intent: ProvisionIntent = { target: { pon: { frame: 0, slot: 1, port: 1 }, serial: 'HWTCDEADBEEF', onu_id: 2 }, auth: { method: 'sn' },
    service: { line_profile: 'FTTH_LINE', service_profile: 'FTTH_SRV', flows: [{ name: 'internet', mode: 'routing', svlan: 100, cvlan: 100 }, { name: 'iptv', mode: 'bridging', svlan: 999, cvlan: 999, gemport: 2 }] } };
  const exec = new PlanExecutor({ runner: new CliActionRunner(engine), store: new MemoryExecutionStore(), lock: new KeyedMutex() });
  const r = await exec.execute(await s.lifecycle!.planProvision(intent, planning()), { job_id: 'r1' });
  assert.equal(r.status, 'rolled_back', JSON.stringify(r.steps) + JSON.stringify(r.warnings));
  assert.match(r.error!.message, /rejected/);
  assert.equal((await s.lifecycle!.readOnuConfig({ pon: intent.target.pon, onu_id: 2, serial: 'HWTCDEADBEEF' })).exists, false);
});

test('profiles are read from the OLT', async () => {
  const { s } = await session();
  assert.deepEqual((await s.inventory!.readProfiles!()).map((p) => `${p.kind}:${p.device_ref}:${p.name}`), ['line:0:line-profile_default_0', 'line:10:FTTH_LINE', 'service:0:srv-profile_default_0', 'service:10:FTTH_SRV']);
  assert.equal(huaweiParse.vendorSerial('48575443A1B2C3D4'), 'HWTCA1B2C3D4');
  assert.equal(huaweiParse.hexSerial('HWTCA1B2C3D4'), '48575443A1B2C3D4');
});

test('telemetry: status with down causes, optical levels per PON port', async () => {
  const st = defaultHuaweiState();
  st.onus.push({ slot: 1, port: 0, onu_id: 2, serial: '48575443A1B2C3D6', state: 'LOS' }, { slot: 1, port: 1, onu_id: 1, serial: '48575443A1B2C3D7', state: 'offline', down_cause: 'dying-gasp' });
  st.onus[0]!.rx = -27.4;
  const { s } = await session(st);
  const status = new Map<string, string>();
  for await (const x of s.telemetry!.readOnuStatus!()) status.set(`${x.target.pon.slot}/${x.target.pon.port}:${x.target.onu_id}`, x.state);
  assert.deepEqual(Object.fromEntries(status), { '1/0:0': 'online', '1/0:1': 'offline', '1/1:0': 'online', '1/0:2': 'los', '1/1:1': 'dying_gasp' });
  const opt = new Map<string, number | null>();
  for await (const x of s.telemetry!.readOptical!()) opt.set(`${x.target.pon.slot}/${x.target.pon.port}:${x.target.onu_id}`, x.onu_rx_dbm);
  assert.equal(opt.get('1/0:0'), -27.4);
  assert.equal(opt.get('1/1:0'), -18.5);
  assert.equal(opt.get('1/0:1'), null);
  assert.equal(opt.size, 5);
  assert.equal(huaweiParse.downState('LOFi'), 'los');
});

test('config backup: the running configuration as text, with the volatile header marked', async () => {
  const { s } = await session();
  const b = await s.config!.backup();
  const text = new TextDecoder().decode(b.content);
  assert.equal(b.format, 'text');
  assert.match(text, /sysname /);
  assert.match(text, /ont add 0 0 sn-auth "48575443A1B2C3D4"/);
  assert.match(text, /service-port 0 vlan 100 gpon 0\/1\/0 ont 0/);
  assert.match(text, /\nreturn$/);
  const re = new RegExp(b.volatile_patterns![0]!);
  assert.ok(text.split('\n').some((l) => re.test(l)), 'the header line is volatile');
  assert.equal(text.split('\n').filter((l) => re.test(l)).length, 1);
});
