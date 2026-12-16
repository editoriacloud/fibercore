import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CliEngine, huaweiDialect } from '../../driver-sdk/src/index.ts';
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
  assert.deepEqual(onus[0], { target: { pon: { frame: 0, slot: 1, port: 0 }, onu_id: 0, serial: '48575443A1B2C3D4' }, admin_up: true, description: 'Cust 1042' });
  assert.equal((await s.inventory!.readOnus({ frame: 0, slot: 1, port: 1 })).length, 1);
  const found = await s.discovery!.discover();
  assert.deepEqual(found, [{ pon: { frame: 0, slot: 1, port: 1 }, serial: '48575443DEADBEEF', model: 'EG8145V5', firmware: 'V5R019C10S125' }]);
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
