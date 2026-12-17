/** The ZTE driver end to end through the API, against the simulated ZTE C320 over SSH and Telnet (D155–D158). */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { enqueue, JobRunner, type JobHandler } from '../src/platform/jobs.ts';
import { maintainPartitions } from '../src/platform/partitions.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule } from '../src/modules/inventory/index.ts';
import { jobsModule } from '../src/modules/jobs/index.ts';
import { driversModule } from '../src/modules/drivers/index.ts';
import { provisioningModule } from '../src/modules/provisioning/index.ts';
import { faultsModule } from '../src/modules/faults/index.ts';
import { telemetryModule } from '../src/modules/telemetry/index.ts';
import { configModule } from '../src/modules/config/index.ts';
import { startZteSimulator, type SimServer } from '../src/modules/drivers/simulator-server.ts';
import type { ZteSimState } from '../src/modules/drivers/sdk.ts';
import { needsDb, openDb, quietLog, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, setupAdmin } from './helpers/app.ts';

describe('ZTE OLT through the API', needsDb, () => {
  let sim: SimServer<ZteSimState>;
  let db: Database;
  let app: FastifyInstance;
  let runner: JobRunner;
  const { call } = client(() => app);
  let admin = '';
  let tenant = '';
  let olt = '';
  let tpl = '';
  const port: Record<string, string> = {};
  const devOnu = (serial: string) => sim.state.onus.find((o) => o.serial === serial);

  before(async () => {
    process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
    sim = await startZteSimulator({ telnetPort: 0 });
    await resetDatabase();
    db = openDb();
    await maintainPartitions(db);
    const jobs = new Map<string, JobHandler>();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, jobsModule, driversModule, provisioningModule, faultsModule, telemetryModule, configModule], jobs);
    runner = new JobRunner(db, quietLog, { nodeId: 'test-node', pollMs: 50, concurrency: 4 });
    for (const [k, h] of jobs) runner.register(k, h);
    runner.start();
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
  });
  after(async () => { await runner?.stop(2000); await app?.close(); await db?.close(); await sim?.close(); delete process.env.FC_DEVICE_HOST_ALLOW; });

  test('test-connection detects the ZTE driver from the login banner, over SSH and over Telnet', async () => {
    for (const [kind, p] of [['ssh', { ssh_port: sim.sshPort }], ['telnet', { telnet_port: sim.telnetPort }]] as const) {
      const r = await call('POST', '/olts/test-connection?wait=20', admin, { mgmt_host: '127.0.0.1', transports: [kind], ...p, cli_credentials: { kind, params: { username: 'admin' }, secret: { password: 'admin' } } });
      assert.equal(r.statusCode, 200, r.body);
      const j = r.json();
      assert.equal(j.status, 'succeeded', JSON.stringify(j.error ?? j.result));
      assert.equal(j.result.ok, true, JSON.stringify(j.result.checks));
      assert.equal(j.result.driver.id, '@fibercore/driver-zte');
      assert.equal(j.result.driver.family, 'c300');
      assert.equal(j.result.identity.model, 'C320');
    }
  });

  test('sync: cards, PON ports by their ZTE names, ONUs imported, T-CONT profiles and ONU types', async () => {
    const cred = (await call('POST', '/credential-sets', admin, { name: 'zte', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } })).json().id;
    olt = (await call('POST', '/olts', admin, { name: 'ZTE-SIM', mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json().id;
    const r = (await call('POST', `/olts/${olt}/sync?wait=30`, admin, { scope: ['inventory', 'profiles'], import_onus: true })).json();
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error ?? r.result));
    assert.equal(r.result.onus_imported, 3);
    const o = (await call('GET', `/olts/${olt}`, admin)).json();
    assert.equal(o.driver_id, '@fibercore/driver-zte');
    const pr = (await call('GET', `/olts/${olt}/ports?kind=pon`, admin)).json();
    for (const p of pr.data ?? pr) port[`${p.shelf}/${p.slot}/${p.port}`] = p.id;
    assert.equal(Object.keys(port).length, 24);
    assert.equal((pr.data ?? pr).find((p: any) => p.id === port['1/1/2']).name, 'gpon-olt_1/1/2');
    const onus = (await call('GET', `/onus?olt_id=${olt}`, admin)).json().data;
    assert.deepEqual(onus.map((x: any) => `${x.serial_number}@${x.onu_index}`).sort(), ['ZTEGC0FFEE01@1', 'ZTEGC0FFEE02@2', 'ZTEGC0FFEE03@1']);
    const profiles = (await call('GET', `/olts/${olt}/profiles`, admin)).json().data.map((p: any) => `${p.kind}:${p.name}`);
    assert.ok(profiles.includes('line:100M') && profiles.includes('onu_type:ZTE-F660'), JSON.stringify(profiles));
    const t = await call('POST', '/service-templates', admin, { key: 'zte-100', name: 'ZTE 100M', spec: { technology: 'gpon', olt_profiles: { line: '100M' },
      parameters: [{ name: 'cvlan', type: 'vlan', default: 100 }], services: [{ name: 'internet', kind: 'internet', vlan: 100, user_vlan: '{{cvlan}}' }] } });
    assert.equal(t.statusCode, 201, t.body);
    tpl = t.json().id;
  });

  test('authorize the discovered ONU: its model gives the ONU type, the next free id is used, verify reads it back', async () => {
    const d = (await call('POST', `/olts/${olt}/discover?wait=30`, admin)).json();
    assert.equal(d.status, 'succeeded', JSON.stringify(d.error));
    const list = (await call('GET', `/discovery/unauthorized-onus?olt_id=${olt}`, admin)).json().data;
    assert.equal(list.length, 1);
    assert.equal(list[0].serial_number, 'ZTEGC0FFEE10');
    const r = (await call('POST', `/discovery/unauthorized-onus/${list[0].id}/authorize?wait=30`, admin, { service_template_id: tpl, description: 'Cust 3001' })).json();
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error ?? r.result));
    assert.match(r.steps.map((s: any) => s.command_redacted).join('\n'), /onu 2 type ZTE-F660 sn ZTEGC0FFEE10/);
    const onu = (await call('GET', `/onus/${r.result.onu_id}`, admin)).json();
    assert.equal(onu.provisioning_status, 'provisioned');
    assert.equal(onu.onu_index, 2);
    const dev = devOnu('ZTEGC0FFEE10')!;
    assert.equal(dev.type, 'ZTE-F660');
    assert.deepEqual(dev.servicePorts, [{ index: 1, vport: 1, user_vlan: 100, vlan: 100 }]);
    assert.equal(dev.description, 'Cust 3001');

    assert.equal((await call('POST', `/onus/${onu.id}/suspend?wait=30`, admin, { reason: 'unpaid' })).json().status, 'succeeded');
    assert.equal(devOnu('ZTEGC0FFEE10')!.admin, false);
    assert.equal((await call('POST', `/onus/${onu.id}/resume?wait=30`, admin)).json().status, 'succeeded');
    assert.equal(devOnu('ZTEGC0FFEE10')!.admin, true);
    assert.equal((await call('POST', `/onus/${onu.id}/reboot?wait=30`, admin)).json().status, 'succeeded');
    assert.equal(devOnu('ZTEGC0FFEE10')!.resets, 1);
    assert.equal((await call('DELETE', `/onus/${onu.id}?wait=30`, admin)).json().status, 'succeeded');
    assert.equal(devOnu('ZTEGC0FFEE10'), undefined);
  });

  test('without a model or a default ONU type the job fails with the remedy; with the OLT setting it succeeds', async () => {
    const first = (await call('POST', '/onus?wait=30', admin, { olt_id: olt, pon_port_id: port['1/2/1'], serial_number: 'ZTEGAAAA0001', service_template_id: tpl })).json();
    const job = first.job ?? first;
    const j = job.status ? job : (await call('GET', `/jobs/${job.id}?wait=30`, admin)).json();
    assert.equal(j.status, 'failed', JSON.stringify(j));
    assert.match(j.error.detail ?? j.error.message ?? JSON.stringify(j.error), /default_onu_type/);
    assert.equal((await call('GET', `/onus?olt_id=${olt}&q=ZTEGAAAA0001`, admin)).json().data.length, 0, 'the request is undone');

    const cur = await call('GET', `/olts/${olt}`, admin);
    // Settings are checked against the driver's settings schema.
    const bad = await call('PATCH', `/olts/${olt}`, admin, { driver_settings: { default_onu_type: 'not a type!' } }, { 'if-match': cur.headers.etag as string });
    assert.equal(bad.statusCode, 400, bad.body);
    assert.equal(bad.json().errors[0].path, '/driver_settings/default_onu_type');
    const drivers = (await call('GET', '/drivers', admin)).json().data;
    assert.ok(drivers.find((d: any) => d.id === '@fibercore/driver-zte').settings_schema.properties.default_onu_type);
    const up = await call('PATCH', `/olts/${olt}`, admin, { driver_settings: { default_onu_type: 'ZTE-F601' } }, { 'if-match': cur.headers.etag as string });
    assert.equal(up.statusCode, 200, up.body);
    const second = (await call('POST', '/onus?wait=30', admin, { olt_id: olt, pon_port_id: port['1/2/1'], serial_number: 'ZTEGAAAA0001', service_template_id: tpl })).json();
    const j2 = (second.job ?? second).status ? (second.job ?? second) : (await call('GET', `/jobs/${(second.job ?? second).id}?wait=30`, admin)).json();
    assert.equal(j2.status, 'succeeded', JSON.stringify(j2.error ?? j2));
    assert.equal(devOnu('ZTEGAAAA0001')!.type, 'ZTE-F601');
    assert.equal(devOnu('ZTEGAAAA0001')!.onu_id, 1, 'ZTE ONU ids start at 1');
  });

  async function run(kind: string) {
    const j = await db.tenant(tenant, (tx) => enqueue(tx, { tenantId: tenant, kind, oltId: olt, target: { type: 'olt', id: olt }, priority: 1, maxAttempts: 1, requestedBy: { type: 'system' }, input: {} }));
    return (await call('GET', `/jobs/${j.id}?wait=30`, admin)).json();
  }

  test('status and optical polling: LOS from the phase state, receive levels; configuration backups ignore the time line', async () => {
    const onus = Object.fromEntries((await call('GET', `/onus?olt_id=${olt}`, admin)).json().data.map((o: any) => [o.serial_number, o.id]));
    const st = await run('olt.poll_status');
    assert.equal(st.status, 'succeeded', JSON.stringify(st.error));
    assert.equal((await call('GET', `/onus/${onus.ZTEGC0FFEE01}`, admin)).json().oper_state, 'online');
    assert.equal((await call('GET', `/onus/${onus.ZTEGC0FFEE02}`, admin)).json().oper_state, 'los');
    const op = await run('olt.poll_optical');
    assert.equal(op.status, 'succeeded', JSON.stringify(op.error));
    const one = (await call('GET', `/onus?olt_id=${olt}&q=ZTEGC0FFEE01`, admin)).json().data[0];
    assert.equal(one.latest.onu_rx_dbm, -19.4);

    const first = (await call('POST', `/olts/${olt}/backups?wait=30`, admin)).json();
    assert.equal(first.status, 'succeeded', JSON.stringify(first.error));
    const again = (await call('POST', `/olts/${olt}/backups?wait=30`, admin)).json();
    assert.equal(again.result.changed, false, 'the "! Time:" line alone is no change');
    sim.state.vlans.push(400);
    assert.equal((await call('POST', `/olts/${olt}/backups?wait=30`, admin)).json().result.changed, true);
  });
});
