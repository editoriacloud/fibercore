/** Module 6 (provisioning and discovery) end to end against the simulated Huawei OLT over SSH. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { JobRunner, type JobHandler } from '../src/platform/jobs.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule } from '../src/modules/inventory/index.ts';
import { jobsModule } from '../src/modules/jobs/index.ts';
import { driversModule } from '../src/modules/drivers/index.ts';
import { provisioningModule, normalizeSerial } from '../src/modules/provisioning/index.ts';
import { startSimulator, type SimServer } from '../src/modules/drivers/simulator-server.ts';
import { needsDb, openDb, quietLog, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, setupAdmin } from './helpers/app.ts';

test('serial normalisation', () => {
  assert.equal(normalizeSerial('48575443A1B2C3D4'), 'HWTCA1B2C3D4');
  assert.equal(normalizeSerial('hwtc-a1b2c3d4'), 'HWTCA1B2C3D4');
  assert.equal(normalizeSerial('HWTCZZ'), null);
  assert.equal(normalizeSerial('0000000011111111'), null);
});

describe('provisioning API', needsDb, () => {
  let sim: SimServer;
  let db: Database;
  let app: FastifyInstance;
  let runner: JobRunner;
  const { call } = client(() => app);
  let admin = '';
  let olt = '';
  let tpl = '';
  const port: Record<string, string> = {};
  const simOnu = (serial: string) => sim.state.onus.find((o) => normalizeSerial(o.serial) === serial || o.serial === serial);

  before(async () => {
    process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
    sim = await startSimulator({});
    await resetDatabase();
    db = openDb();
    const jobs = new Map<string, JobHandler>();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, jobsModule, driversModule, provisioningModule], jobs);
    runner = new JobRunner(db, quietLog, { nodeId: 'test-node', pollMs: 50, concurrency: 4 });
    for (const [k, h] of jobs) runner.register(k, h);
    runner.start();
    ({ token: admin } = await setupAdmin(db, call));
  });
  after(async () => { await runner?.stop(2000); await app?.close(); await db?.close(); await sim?.close(); delete process.env.FC_DEVICE_HOST_ALLOW; });

  test('sync imports the existing ONUs and the OLT profiles', async () => {
    const cred = (await call('POST', '/credential-sets', admin, { name: 'sim', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } })).json().id;
    olt = (await call('POST', '/olts', admin, { name: 'SIM-P', mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json().id;
    const r = (await call('POST', `/olts/${olt}/sync?wait=30`, admin, { scope: ['inventory', 'profiles'], import_onus: true })).json();
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error ?? r.result));
    assert.equal(r.result.onus_imported, 3);
    const lr = await call('GET', `/onus?olt_id=${olt}`, admin);
    assert.equal(lr.statusCode, 200, lr.body);
    const onus = lr.json().data;
    assert.deepEqual(onus.map((o: any) => o.serial_number).sort(), ['HWTCA1B2C3D4', 'HWTCA1B2C3D5', 'ZTEGC0FFEE01']);
    const pf = await call('GET', `/olts/${olt}/profiles`, admin);
    assert.equal(pf.statusCode, 200, pf.body);
    const profiles = pf.json().data;
    assert.deepEqual(profiles.map((p: any) => `${p.kind}:${p.name}`).filter((s: string) => s.includes('FTTH')).sort(), ['line:FTTH_LINE', 'service:FTTH_SRV']);
    const pr = await call('GET', `/olts/${olt}/ports?kind=pon`, admin);
    assert.equal(pr.statusCode, 200, pr.body);
    for (const p of pr.json().data ?? pr.json()) port[`${p.shelf}/${p.slot}/${p.port}`] = p.id;
    assert.ok(port['0/1/1'] && port['0/2/0']);
    // Re-importing is idempotent.
    assert.equal((await call('POST', `/olts/${olt}/sync?wait=30`, admin, { import_onus: true })).json().result.onus_imported, 0);
  });

  test('catalogue: a versioned service template', async () => {
    const bw = (await call('POST', '/bandwidth-profiles', admin, { name: '50M', up_dba_type: 'max', up_max_kbps: 20000, down_pir_kbps: 50000 }));
    assert.equal(bw.statusCode, 201, bw.body);
    const t = await call('POST', '/service-templates', admin, { key: 'ftth-50', name: 'FTTH 50M', spec: { technology: 'gpon', olt_profiles: { line: 'FTTH_LINE', service: 'FTTH_SRV' },
      parameters: [{ name: 'cvlan', type: 'vlan', default: 100 }], services: [{ name: 'internet', kind: 'internet', vlan: 100, user_vlan: '{{cvlan}}', bandwidth_profile_id: bw.json().id }] } });
    assert.equal(t.statusCode, 201, t.body);
    tpl = t.json().id;
    const bad = await call('POST', '/service-templates', admin, { key: 'bad', name: 'Bad', spec: { technology: 'gpon', services: [{ name: 'x', kind: 'internet', vlan: '{{nope}}' }] } });
    assert.equal(bad.statusCode, 400);
  });

  test('discovery finds the unconfigured ONU; authorize provisions it with verify', async () => {
    const d = (await call('POST', `/olts/${olt}/discover?wait=30`, admin)).json();
    assert.equal(d.status, 'succeeded', JSON.stringify(d.error));
    assert.equal(d.result.new, 1, JSON.stringify(d.result));
    const list = (await call('GET', `/discovery/unauthorized-onus?olt_id=${olt}`, admin)).json().data;
    assert.equal(list.length, 1, JSON.stringify(d.result) + JSON.stringify((await call('GET', `/discovery/unauthorized-onus?status=all`, admin)).json()));
    assert.equal(list[0].serial_number, 'HWTCDEADBEEF');
    assert.equal(list[0].pon_port, (await call('GET', `/olts/${olt}/ports?kind=pon`, admin)).json().data.find((p: any) => p.id === port['0/1/1']).name);

    // Preview (FC-P9-001): the plan with exact commands; nothing sent, the ONU stays pending, nothing audited.
    const pv = (await call('POST', `/discovery/unauthorized-onus/${list[0].id}/authorize?dry_run=true&wait=30`, admin, { service_template_id: tpl, description: 'Cust 2001', overrides: { cvlan: 10 } })).json();
    assert.equal(pv.status, 'succeeded', JSON.stringify(pv.error));
    assert.equal(pv.dry_run, true);
    assert.match(pv.plan.map((x: any) => x.commands.join('\n')).join('\n'), /ont add 1 \d+ sn-auth HWTCDEADBEEF/);
    assert.equal((await call('GET', `/discovery/unauthorized-onus?olt_id=${olt}`, admin)).json().data[0].status, 'pending');
    assert.equal((await call('GET', '/audit-entries?action=onu.authorize', admin)).json().data.length, 0);
    const r = await call('POST', `/discovery/unauthorized-onus/${list[0].id}/authorize?wait=30`, admin, { service_template_id: tpl, description: 'Cust 2001', overrides: { cvlan: 10 } });
    assert.equal(r.statusCode, 200, r.body);
    const j = r.json();
    assert.equal(j.status, 'succeeded', JSON.stringify(j.error ?? j.result));
    assert.ok(j.steps.length >= 2 && j.steps.every((s: any) => s.status === 'succeeded'), JSON.stringify(j.steps));
    assert.match(j.steps.map((s: any) => s.command_redacted).join('\n'), /ont add 1 \d+ sn-auth HWTCDEADBEEF/);
    const onu = (await call('GET', `/onus/${j.result.onu_id}`, admin)).json();
    assert.equal(onu.provisioning_status, 'provisioned');
    assert.equal(onu.admin_state, 'enabled');
    assert.equal(onu.oper_state, 'online');
    const dev = simOnu('HWTCDEADBEEF')!;
    assert.equal(dev.description, 'Cust 2001');
    assert.ok(sim.state.servicePorts.some((s) => s.slot === 1 && s.port === 1 && s.onu_id === dev.onu_id && s.vlan === 100 && s.user_vlan === 10));
    assert.equal((await call('GET', `/discovery/unauthorized-onus?olt_id=${olt}`, admin)).json().data.length, 0);
    const st = await db.system(async (tx) => (await sql<any>`SELECT intent, applied_intent_hash = intent_hash AS applied FROM prov.onu_service_state WHERE onu_id = ${onu.id}`.execute(tx)).rows[0]);
    assert.equal(st.applied, true);
    assert.equal(st.intent.services[0].cvlan, 10);
    const ev = await db.system(async (tx) => (await sql<{ type: string }>`SELECT type FROM intg.outbox_event WHERE subject_id = ${onu.id} ORDER BY id`.execute(tx)).rows.map((x) => x.type));
    assert.deepEqual(ev.filter((t) => t.startsWith('onu.provision')), ['onu.provisioning_started', 'onu.provisioned']);
  });

  test('dry run previews the plan without touching the device or the database', async () => {
    const before = sim.state.onus.length;
    const r = (await call('POST', '/onus?dry_run=true&wait=30', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'HWTC11112222', service_template_id: tpl })).json();
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error));
    assert.equal(r.result.dry_run, true);
    assert.equal(r.result.onu_index, 0);
    assert.match(r.result.plan.map((s: any) => s.commands.join('\n')).join('\n'), /ont add 0 0 sn-auth HWTC11112222/);
    assert.equal(sim.state.onus.length, before);
    assert.equal((await call('GET', '/onus?q=HWTC11112222', admin)).json().data.length, 0);
    assert.equal(await db.system(async (tx) => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM prov.resource_allocation WHERE scope_key = '0/2/0'`.execute(tx)).rows[0]!.n), 0);
  });

  test('an ONU index taken on the device by an unmanaged ONU is skipped, or refused when chosen (D153)', async () => {
    // Someone configured an ONU on the CLI at index 0 of PON 0/2/0; FiberCore has no record of it.
    sim.state.onus.push({ slot: 2, port: 0, onu_id: 0, serial: '48575443F0F0F0F0', state: 'online', control: 'active', line: 'FTTH_LINE', srv: 'FTTH_SRV' });
    try {
      const pv = (await call('POST', '/onus?dry_run=true&wait=30', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'HWTC22223333', service_template_id: tpl })).json();
      assert.equal(pv.status, 'succeeded', JSON.stringify(pv.error));
      assert.match(pv.result.plan.map((s: any) => s.commands.join('\n')).join('\n'), /ont add 0 1 sn-auth HWTC22223333/, 'the preview already avoids the device-used index');

      const j = (await call('POST', '/onus?wait=30', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'HWTC22223333', service_template_id: tpl })).json();
      assert.equal(j.status, 'succeeded_with_warnings', JSON.stringify(j.error ?? j.result));
      assert.ok(j.result.warnings.some((w: string) => /index 0 on PON 0\/2\/0 is used on the device by HWTCF0F0F0F0.*index 1 was used instead/.test(w)), JSON.stringify(j.result.warnings));
      const onu = (await call('GET', `/onus/${j.result.onu_id}`, admin)).json();
      assert.equal(onu.onu_index, 1);
      assert.equal(onu.provisioning_status, 'provisioned');
      assert.equal(simOnu('HWTC22223333')?.onu_id, 1);
      assert.equal(sim.state.onus.find((o) => o.serial === '48575443F0F0F0F0')?.onu_id, 0, 'the unmanaged ONU is untouched');
      const held = await db.system(async (tx) => (await sql<{ v: number }>`SELECT resource_value AS v FROM prov.resource_allocation WHERE onu_id = ${onu.id} AND resource_type = 'onu_id'`.execute(tx)).rows.map((x) => x.v));
      assert.deepEqual(held, [1]);

      // Asking for that index explicitly is refused, not silently changed; the ONU is forgotten.
      const k = (await call('POST', '/onus?wait=30', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'HWTC44445555', onu_index: 0, service_template_id: tpl })).json();
      assert.equal(k.status, 'failed', JSON.stringify(k));
      assert.equal(k.error.code, 'resource_exhausted', JSON.stringify(k.error));
      assert.match(k.error.detail, /index 0 on PON 0\/2\/0 is used on the device by HWTCF0F0F0F0/);
      assert.equal((await call('GET', '/onus?q=HWTC44445555', admin)).json().data.length, 0);
      assert.equal(simOnu('HWTC44445555'), undefined);

      assert.equal((await call('DELETE', `/onus/${onu.id}?wait=30`, admin)).json().status, 'succeeded');
    } finally {
      sim.state.onus = sim.state.onus.filter((o) => o.serial !== '48575443F0F0F0F0');
    }
  });

  test('validation: duplicates, unknown OLT profile, wrong port', async () => {
    assert.equal((await call('POST', '/onus', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: '48575443DEADBEEF', service_template_id: tpl })).statusCode, 409);
    assert.equal((await call('POST', '/onus', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'NOPE', service_template_id: tpl })).statusCode, 400);
    const t2 = (await call('POST', '/service-templates', admin, { key: 'odd', name: 'Odd', spec: { technology: 'gpon', olt_profiles: { line: 'MISSING' }, services: [{ name: 'internet', kind: 'internet', vlan: 100 }] } })).json().id;
    const r = await call('POST', '/onus', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'HWTC11112222', service_template_id: t2 });
    assert.equal(r.statusCode, 422, r.body);
    assert.equal(r.json().code, 'template_incompatible');
    assert.equal((await call('POST', '/onus', admin, { olt_id: olt, pon_port_id: '00000000-0000-4000-8000-000000000000', serial_number: 'HWTC11112222', service_template_id: tpl })).statusCode, 400);
  });

  test('a rejected step rolls the device back and the ONU is forgotten', async () => {
    const t = (await call('POST', '/service-templates', admin, { key: 'v999', name: 'VLAN 999', spec: { technology: 'gpon', olt_profiles: { line: 'FTTH_LINE', service: 'FTTH_SRV' }, services: [{ name: 'internet', kind: 'internet', vlan: 999 }] } })).json().id;
    const r = (await call('POST', '/onus?wait=30', admin, { olt_id: olt, pon_port_id: port['0/2/0'], serial_number: 'HWTC33334444', service_template_id: t })).json();
    assert.equal(r.status, 'rolled_back', JSON.stringify(r));
    assert.equal(r.error.code, 'device_error');
    assert.ok(r.steps.some((s: any) => s.status === 'compensated'), JSON.stringify(r.steps));
    assert.equal(simOnu('HWTC33334444'), undefined, 'removed from the device');
    assert.equal((await call('GET', `/onus/${r.result.onu_id}`, admin)).statusCode, 404);
    assert.equal(await db.system(async (tx) => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM prov.resource_allocation WHERE onu_id = ${r.result.onu_id} OR job_id = ${r.id}`.execute(tx)).rows[0]!.n), 0);
  });

  test('actions: disable, enable, reboot; factory reset is refused', async () => {
    const onu = (await call('GET', '/onus?q=HWTCDEADBEEF', admin)).json().data[0];
    const off = (await call('POST', `/onus/${onu.id}/suspend?wait=30`, admin, { reason: 'unpaid' })).json();
    assert.equal(off.status, 'succeeded', JSON.stringify(off.error));
    assert.equal((await call('GET', `/onus/${onu.id}`, admin)).json().admin_state, 'suspended');
    assert.equal(simOnu('HWTCDEADBEEF')!.control, 'deactive');
    assert.equal((await call('POST', `/onus/${onu.id}/resume?wait=30`, admin)).json().status, 'succeeded');
    assert.equal(simOnu('HWTCDEADBEEF')!.control, 'active');
    const resets = simOnu('HWTCDEADBEEF')!.resets ?? 0;
    assert.equal((await call('POST', `/onus/${onu.id}/reboot?wait=30`, admin)).json().status, 'succeeded');
    assert.equal(simOnu('HWTCDEADBEEF')!.resets, resets + 1);
    assert.equal((await call('POST', `/onus/${onu.id}/factory-reset`, admin)).statusCode, 422);
  });

  test('pre-registered and rule-matched ONUs are provisioned by discovery', async () => {
    const e = await call('POST', '/expected-onus', admin, { serial_number: 'HWTC55556666', service_template_id: tpl, description: 'Pre-reg', overrides: { cvlan: 20 }, scope: { type: 'olt', id: olt } });
    assert.equal(e.statusCode, 201, e.body);
    assert.equal((await call('POST', '/expected-onus', admin, { serial_number: 'HWTC55556666', service_template_id: tpl })).statusCode, 409);
    assert.equal((await call('POST', '/auto-authorization-rules', admin, { name: 'all', match: {}, action: { template_id: tpl } })).statusCode, 400);
    const rule = await call('POST', '/auto-authorization-rules', admin, { name: 'ZTE on slot 2', match: { sn_prefixes: ['zteg'], pon_port_ids: [port['0/2/0']] }, action: { template_id: tpl, description_pattern: 'auto {serial}' } });
    assert.equal(rule.statusCode, 201, rule.body);
    sim.state.autofind.push({ slot: 2, port: 0, serial: '4857544355556666', equipment: 'EG8145V5', software: 'x' }, { slot: 2, port: 0, serial: '5A54454700000777', equipment: 'F660', software: 'y' }, { slot: 2, port: 1, serial: '5A54454700000888', equipment: 'F660', software: 'y' });
    const d = (await call('POST', `/olts/${olt}/discover?wait=30`, admin)).json();
    assert.equal(d.status, 'succeeded', JSON.stringify(d.error));
    assert.equal(d.result.new, 3);
    const auto = d.result.auto_provisioned;
    assert.deepEqual(auto.map((a: any) => a.serial + ' ' + a.via.split(':')[0]).sort(), ['HWTC55556666 expected', 'ZTEG00000777 rule']);
    for (const a of auto) {
      const j = (await call('GET', `/jobs/${a.job_id}?wait=30`, admin)).json();
      assert.equal(j.status, 'succeeded', JSON.stringify(j.error));
      assert.equal(j.requested_by.type, a.via.startsWith('rule') ? 'rule' : 'system');
    }
    assert.equal(simOnu('ZTEG00000777')!.description, 'auto ZTEG00000777');
    assert.equal((await call('GET', `/expected-onus/${e.json().id}`, admin)).json().status, 'provisioned');
    assert.equal((await call('GET', '/auto-authorization-rules', admin)).json().data[0].hit_count, 1);
    // The ZTE ONU on port 0/2/1 matched no rule and still waits; ignoring hides it.
    const left = (await call('GET', `/discovery/unauthorized-onus?olt_id=${olt}`, admin)).json().data;
    assert.deepEqual(left.map((x: any) => x.serial_number), ['ZTEG00000888']);
    assert.equal((await call('POST', `/discovery/unauthorized-onus/${left[0].id}/ignore`, admin, {})).statusCode, 200);
    assert.equal((await call('GET', `/discovery/unauthorized-onus?olt_id=${olt}`, admin)).json().data.length, 0);
    // Gone from the OLT: marked gone on the next round.
    sim.state.autofind = [];
    assert.equal((await call('POST', `/olts/${olt}/discover?wait=30`, admin)).json().result.gone, 0);
  });

  test('delete removes the ONU from the device and releases its index', async () => {
    const onu = (await call('GET', '/onus?q=HWTCDEADBEEF', admin)).json().data[0];
    const r = (await call('DELETE', `/onus/${onu.id}?wait=30`, admin)).json();
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error));
    assert.equal(r.result.device, 'removed');
    assert.equal(simOnu('HWTCDEADBEEF'), undefined);
    assert.ok(!sim.state.servicePorts.some((s) => s.slot === 1 && s.port === 1 && s.onu_id === onu.onu_index));
    assert.equal((await call('GET', `/onus/${onu.id}`, admin)).statusCode, 404);
    assert.equal(await db.system(async (tx) => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM prov.resource_allocation WHERE onu_id = ${onu.id}`.execute(tx)).rows[0]!.n), 0);
    // An imported ONU that the device no longer has is just forgotten.
    const ghost = (await call('GET', '/onus?q=HWTCA1B2C3D5', admin)).json().data[0];
    sim.state.onus = sim.state.onus.filter((o) => o.serial !== '48575443A1B2C3D5');
    const g = (await call('DELETE', `/onus/${ghost.id}?wait=30`, admin)).json();
    assert.equal(g.status, 'succeeded', JSON.stringify(g.error));
    assert.equal(g.result.device, 'absent');
  });
});
