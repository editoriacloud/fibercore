/** Module 7 (telemetry and faults) against the simulated Huawei OLT: polls, alarms, incidents, thresholds, maintenance, traps. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { sql } from 'kysely';
import netSnmp from 'net-snmp';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { enqueue, JobRunner, type JobHandler } from '../src/platform/jobs.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule } from '../src/modules/inventory/index.ts';
import { jobsModule } from '../src/modules/jobs/index.ts';
import { driversModule } from '../src/modules/drivers/index.ts';
import { faultsModule } from '../src/modules/faults/index.ts';
import { telemetryModule } from '../src/modules/telemetry/index.ts';
import { levelOf, schedulePolls, DEFAULT_THRESHOLDS } from '../src/modules/telemetry/poller.ts';
import { startTrapReceiver } from '../src/modules/faults/traps.ts';
import { startSimulator, type SimServer } from '../src/modules/drivers/simulator-server.ts';
import { needsDb, openDb, quietLog, resetDatabase, until } from './helpers/db.ts';
import { buildTestApp, client, setupAdmin } from './helpers/app.ts';

test('signal levels with hysteresis', () => {
  const [low, over] = DEFAULT_THRESHOLDS;
  assert.equal(levelOf(-20, low, over), 'ok');
  assert.equal(levelOf(-25.5, low, over), 'warning');
  assert.equal(levelOf(-27.5, low, over), 'critical');
  assert.equal(levelOf(-7, low, over), 'overload');
  assert.equal(levelOf(null, low, over), 'unknown');
  // Back above −25 by less than the 0.5 dB hysteresis: still warning; past it: ok.
  assert.equal(levelOf(-24.8, low, over, 'warning'), 'warning');
  assert.equal(levelOf(-24.4, low, over, 'warning'), 'ok');
  assert.equal(levelOf(-26.8, low, over, 'critical'), 'critical');
});

describe('telemetry and faults', needsDb, () => {
  let sim: SimServer;
  let db: Database;
  let app: FastifyInstance;
  let runner: JobRunner;
  const { call } = client(() => app);
  let admin = '';
  let tenant = '';
  let olt = '';
  const onu: Record<string, string> = {};
  const simOnu = (hex: string) => sim.state.onus.find((o) => o.serial === hex)!;

  async function run(kind: string) {
    const j = await db.tenant(tenant, (tx) => enqueue(tx, { tenantId: tenant, kind, oltId: olt, target: { type: 'olt', id: olt }, priority: 1, maxAttempts: 1, requestedBy: { type: 'system' }, input: {} }));
    const r = (await call('GET', `/jobs/${j.id}?wait=30`, admin)).json();
    assert.ok(['succeeded', 'failed', 'succeeded_with_warnings'].includes(r.status), JSON.stringify(r));
    return r;
  }
  const alarmsOf = async (q = '') => (await call('GET', `/alarms?olt_id=${olt}${q}`, admin)).json().data as any[];

  before(async () => {
    process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
    sim = await startSimulator({});
    // Four more ONUs on 0/1/3 for the mass-outage rule (≥ 4 and ≥ 50 % down).
    for (let i = 0; i < 4; i++) sim.state.onus.push({ slot: 1, port: 3, onu_id: i, serial: `4857544300000${i}0${i}`.slice(0, 16), state: 'online' });
    await resetDatabase();
    db = openDb();
    const jobs = new Map<string, JobHandler>();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, jobsModule, driversModule, faultsModule, telemetryModule], jobs);
    runner = new JobRunner(db, quietLog, { nodeId: 'test-node', pollMs: 50, concurrency: 4 });
    for (const [k, h] of jobs) runner.register(k, h);
    runner.start();
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
    const cred = (await call('POST', '/credential-sets', admin, { name: 'sim', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } })).json().id;
    olt = (await call('POST', '/olts', admin, { name: 'SIM-T', mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json().id;
    const s = (await call('POST', `/olts/${olt}/sync?wait=30`, admin, { import_onus: true })).json();
    assert.equal(s.result.onus_imported, 7, JSON.stringify(s.result));
    for (const o of (await call('GET', `/onus?olt_id=${olt}`, admin)).json().data) onu[o.serial_number] = o.id;
  });
  after(async () => { await runner?.stop(2000); await app?.close(); await db?.close(); await sim?.close(); delete process.env.FC_DEVICE_HOST_ALLOW; });

  test('status poll: states, offline alarm, PON counts', async () => {
    const r = await run('olt.poll_status');
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error));
    assert.equal(r.result.onus_managed, 7);
    assert.equal((await call('GET', `/onus/${onu.HWTCA1B2C3D4}`, admin)).json().oper_state, 'online');
    assert.equal((await call('GET', `/onus/${onu.HWTCA1B2C3D5}`, admin)).json().oper_state, 'offline');
    const a = await alarmsOf();
    assert.deepEqual(a.map((x) => `${x.type}/${x.severity}/${x.object.name}`), ['onu.status.offline/minor/HWTCA1B2C3D5']);
    const pons = (await call('GET', `/olts/${olt}/pon-ports/latest`, admin)).json().data;
    assert.deepEqual(pons.filter((p: any) => p.onu_total).map((p: any) => `${p.name}:${p.onu_online}/${p.onu_total}`).sort(), ['0/1/0:1/2', '0/1/1:1/1', '0/1/3:4/4']);
    // Nothing changed: no duplicate alarm, count unchanged.
    await run('olt.poll_status');
    assert.equal((await alarmsOf())[0].occurrence_count, 1);
    // Read-only poll commands are not in the device-command audit.
    const cmds = (await call('GET', `/device-commands?olt_id=${olt}&job_id=${r.id}`, admin)).json().data;
    assert.equal(cmds.length, 0);
  });

  test('LOS replaces the offline alarm; recovery clears it and emits onu.online', async () => {
    simOnu('48575443A1B2C3D5').state = 'LOS';
    await run('olt.poll_status');
    let a = await alarmsOf();
    assert.deepEqual(a.map((x) => `${x.type}/${x.severity}`), ['onu.los/major']);
    simOnu('48575443A1B2C3D5').state = 'online';
    await run('olt.poll_status');
    assert.equal((await alarmsOf()).length, 0);
    a = await alarmsOf('&status=cleared');
    assert.equal(a[0].type, 'onu.los');
    assert.equal(a[0].occurrence_count, 2);
    const ev = await db.system(async (tx) => (await sql<{ type: string }>`SELECT type FROM intg.outbox_event WHERE subject_id = ${onu.HWTCA1B2C3D5} ORDER BY id`.execute(tx)).rows.map((x) => x.type));
    assert.ok(ev.includes('onu.online') && ev.includes('onu.state_changed'), ev.join());
    const aev = await db.system(async (tx) => (await sql<{ type: string }>`SELECT type FROM intg.outbox_event WHERE type LIKE 'alarm.%' ORDER BY id`.execute(tx)).rows.map((x) => x.type));
    assert.deepEqual(aev, ['alarm.created', 'alarm.updated', 'alarm.cleared']);
  });

  test('a PON with most ONUs in LOS becomes one fibre-fault incident; recovery resolves it', async () => {
    for (const o of sim.state.onus.filter((x) => x.port === 3)) o.state = 'LOS';
    const r = await run('olt.poll_status');
    assert.equal(r.result.incidents.length, 1);
    const inc = (await call('GET', `/incidents?olt_id=${olt}`, admin)).json().data;
    assert.equal(inc.length, 1);
    assert.equal(inc[0].kind, 'fiber_fault');
    assert.equal(inc[0].severity, 'critical');
    assert.equal(inc[0].affected_onu_count, 4);
    assert.equal(inc[0].location.name, '0/1/3');
    assert.match(inc[0].ref, /^INC-\d+$/);
    // Its ONU alarms are linked and hidden from the default list.
    assert.equal((await alarmsOf()).length, 0);
    assert.equal((await call('GET', `/alarms?incident_id=${inc[0].id}`, admin)).json().data.length, 4);
    const affected = (await call('GET', `/incidents/${inc[0].id}/affected-onus`, admin)).json().data;
    assert.equal(affected.length, 4);
    assert.ok(affected.every((x: any) => x.cause === 'los' && x.recovered_at === null));
    const ack = await call('POST', `/incidents/${inc[0].id}/acknowledge`, admin, { note: 'crew sent' });
    assert.equal(ack.json().status, 'acknowledged');
    assert.ok((await call('GET', `/alarms?incident_id=${inc[0].id}&status=acknowledged`, admin)).json().data.length === 4);
    assert.equal((await call('POST', `/incidents/${inc[0].id}/acknowledge`, admin)).statusCode, 409);
    const sum = (await call('GET', '/alarms/summary', admin)).json();
    assert.equal(sum.open_incidents, 1);

    for (const o of sim.state.onus.filter((x) => x.port === 3)) o.state = 'online';
    await run('olt.poll_status');
    const done = (await call('GET', `/incidents/${inc[0].id}`, admin)).json();
    assert.equal(done.status, 'resolved');
    assert.equal(done.recovered_onu_count, 4);
    const ev = await db.system(async (tx) => (await sql<{ type: string }>`SELECT type FROM intg.outbox_event WHERE type LIKE 'incident.%' ORDER BY id`.execute(tx)).rows.map((x) => x.type));
    assert.deepEqual(ev, ['incident.created', 'incident.updated', 'incident.cleared']);
  });

  test('optical poll: levels, signal alarm, thresholds, metrics, ONU list filter', async () => {
    simOnu('5A544547C0FFEE01').rx = -25.8;
    const r = await run('olt.poll_optical');
    assert.equal(r.status, 'succeeded', JSON.stringify(r.error));
    assert.equal(r.result.levels.warning, 1);
    const low = (await call('GET', `/onus?olt_id=${olt}&signal_level=warning`, admin)).json().data;
    assert.deepEqual(low.map((o: any) => o.serial_number), ['ZTEGC0FFEE01']);
    assert.equal(low[0].latest.onu_rx_dbm, -25.8);
    assert.equal(low[0].latest.distance_m, 1500);
    assert.deepEqual((await alarmsOf()).map((x) => x.type), ['onu.signal.low']);
    const ev = await db.system(async (tx) => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM intg.outbox_event WHERE type = 'onu.signal.warning'`.execute(tx)).rows[0]!.n);
    assert.equal(ev, 1);
    // Worse: the same alarm becomes critical.
    simOnu('5A544547C0FFEE01').rx = -28;
    await new Promise((r) => setTimeout(r, 1000)); // the metrics API averages raw points into 1 s buckets; real polls are >= 60 s apart
    await run('olt.poll_optical');
    assert.deepEqual((await alarmsOf()).map((x) => `${x.type}/${x.severity}`), ['onu.signal.critical/major']);
    // A tenant threshold of −30/−32 makes −28 dBm acceptable: cleared.
    const t = await call('POST', '/thresholds', admin, { metric: 'onu.rx_dbm', warning_value: -30, critical_value: -32 });
    assert.equal(t.statusCode, 201, t.body);
    assert.equal((await call('POST', '/thresholds', admin, { metric: 'onu.rx_dbm', warning_value: -30 })).statusCode, 409);
    assert.equal((await call('POST', '/thresholds', admin, { metric: 'onu.rx_dbm', direction: 'above', warning_value: -30 })).statusCode, 400);
    await new Promise((r) => setTimeout(r, 1000)); // the metrics API averages raw points into 1 s buckets; real polls are >= 60 s apart
    await run('olt.poll_optical');
    assert.equal((await alarmsOf()).length, 0);
    const m = (await call('GET', `/onus/${onu.ZTEGC0FFEE01}/metrics?family=optical&from=${new Date(Date.now() - 600_000).toISOString()}`, admin)).json();
    assert.equal(m.resolution, 'raw');
    const rx = m.series.find((s: any) => s.metric === 'onu_rx_dbm' && s.aggregation === 'avg');
    assert.equal(rx.points.length, 3);
    assert.deepEqual(m.thresholds.onu_rx_dbm, { warning: -30, critical: -32 });
    assert.equal((await call('GET', `/onus/${onu.ZTEGC0FFEE01}/metrics`, admin)).statusCode, 400);
    assert.equal((await call('GET', `/olts/${olt}/metrics`, admin)).json().series.find((s: any) => s.metric === 'onus_online').points.length > 0, true);
  });

  test('read-optical on demand: one poll, repeated taps reuse it; the map bbox filter', async () => {
    simOnu('5A544547C0FFEE01').rx = -19.5;
    // Polls from the earlier tests finished seconds ago and would be reused.
    await db.system((tx) => sql`UPDATE ops.job SET finished_at = now() - interval '1 minute' WHERE kind = 'olt.poll_optical'`.execute(tx));
    const a = await call('POST', `/onus/${onu.ZTEGC0FFEE01}/read-optical?wait=20`, admin);
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(a.json().status, 'succeeded');
    assert.equal((await call('GET', `/onus/${onu.ZTEGC0FFEE01}`, admin)).json().latest.onu_rx_dbm, -19.5);
    const b = await call('POST', `/onus/${onu.ZTEGC0FFEE01}/read-optical`, admin);
    assert.equal(b.json().id, a.json().id, 'a poll in the last 20 s is reused');
    const v = (await call('GET', `/onus/${onu.ZTEGC0FFEE01}`, admin)).json().version;
    assert.equal((await call('PATCH', `/onus/${onu.ZTEGC0FFEE01}`, admin, { lat: -1.2921, lng: 36.8219 }, { 'if-match': `"${v}"` })).statusCode, 200);
    assert.deepEqual((await call('GET', '/onus?bbox=36.8,-1.3,36.9,-1.2', admin)).json().data.map((o: any) => o.serial_number), ['ZTEGC0FFEE01']);
    assert.equal((await call('GET', '/onus?bbox=0,0,1,1', admin)).json().data.length, 0);
  });

  test('an unreachable OLT: critical alarm and an OLT-outage incident until it answers', async () => {
    await db.tenant(tenant, (tx) => sql`UPDATE inv.olt SET ssh_port = 1 WHERE id = ${olt}`.execute(tx));
    const r = await run('olt.poll_status');
    assert.equal(r.status, 'failed');
    assert.equal(r.error.code, 'olt_unreachable');
    const a = await alarmsOf();
    assert.deepEqual(a.map((x) => `${x.type}/${x.severity}`), ['olt.unreachable/critical']);
    const inc = (await call('GET', `/incidents?olt_id=${olt}&kind=olt_outage`, admin)).json().data;
    assert.equal(inc.length, 1);
    assert.equal(inc[0].affected_onu_count, 7);
    await db.tenant(tenant, (tx) => sql`UPDATE inv.olt SET ssh_port = ${sim.sshPort} WHERE id = ${olt}`.execute(tx));
    assert.equal((await run('olt.poll_status')).status, 'succeeded');
    assert.equal((await alarmsOf()).length, 0);
    assert.equal((await call('GET', `/incidents/${inc[0].id}`, admin)).json().status, 'resolved');
    const ev = await db.system(async (tx) => (await sql<{ type: string }>`SELECT type FROM intg.outbox_event WHERE subject_id = ${olt} AND type IN ('olt.online', 'olt.offline') ORDER BY id`.execute(tx)).rows.map((x) => x.type));
    assert.deepEqual(ev, ['olt.offline', 'olt.online']);
  });

  test('maintenance windows suppress new alarms; manual acknowledge and clear', async () => {
    const now = Date.now();
    const w = await call('POST', '/maintenance-windows', admin, { name: 'Splice work', scope_type: 'olt', scope_ids: [olt], starts_at: new Date(now - 60_000).toISOString(), ends_at: new Date(now + 3600_000).toISOString() });
    assert.equal(w.statusCode, 201, w.body);
    simOnu('48575443A1B2C3D4').state = 'LOS';
    await run('olt.poll_status');
    assert.equal((await alarmsOf()).length, 0);
    const hidden = (await call('GET', `/alarms?olt_id=${olt}&include_suppressed=true`, admin)).json().data;
    assert.equal(hidden[0].suppressed_reason, 'maintenance');
    assert.equal((await call('DELETE', `/maintenance-windows/${w.json().id}`, admin)).statusCode, 204);
    assert.equal((await call('GET', '/maintenance-windows?active=true', admin)).json().data.length, 0);
    const id = hidden[0].id;
    assert.equal((await call('POST', `/alarms/${id}/acknowledge`, admin, { note: 'seen' })).json().status, 'acknowledged');
    assert.equal((await call('POST', `/alarms/${id}/acknowledge`, admin)).statusCode, 409);
    const c = (await call('POST', `/alarms/${id}/clear`, admin, { note: 'fixed by hand' })).json();
    assert.equal(c.status, 'cleared');
    assert.equal(c.cleared_by_type, 'user');
    const one = (await call('GET', `/alarms/${id}`, admin)).json();
    assert.deepEqual(one.transitions.map((t: any) => t.to_status), ['active', 'acknowledged', 'cleared']);
    simOnu('48575443A1B2C3D4').state = 'online';
  });

  test('a trap from the OLT is recorded and triggers a status poll', async () => {
    const port = await new Promise<number>((r) => { const s = createSocket('udp4'); s.bind(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    const rx = await startTrapReceiver(db, quietLog, { port, host: '127.0.0.1' });
    // A poll that ran in the last 15 s already covers a trap; start clean.
    await db.system((tx) => sql`DELETE FROM ops.job WHERE kind = 'olt.poll_status'`.execute(tx));
    try {
      const session = netSnmp.createSession('127.0.0.1', 'public', { trapPort: port, version: netSnmp.Version2c });
      await new Promise<void>((r, j) => session.trap(netSnmp.TrapType.LinkDown, (e: Error | null) => (e ? j(e) : r())));
      session.close();
      await until(async () => rx.stats.recorded === 1).catch((e) => { throw new Error(`${(e as Error).message}: ${JSON.stringify(rx.stats)}`); });
      const ev = await db.system(async (tx) => (await sql<{ type: string; source: string }>`SELECT type, source FROM flt.event WHERE olt_id = ${olt} AND source = 'trap'`.execute(tx)).rows);
      assert.deepEqual(ev, [{ type: 'olt.link_down', source: 'trap' }]);
      await until(async () => (await db.system(async (tx) => (await sql`SELECT 1 FROM ops.job WHERE olt_id = ${olt} AND kind = 'olt.poll_status' AND input->>'trigger' = 'trap'`.execute(tx)).rows.length)) === 1);
    } finally { await rx.stop(); }
  });

  test('the scheduler queues each due poll once', async () => {
    await db.system((tx) => sql`DELETE FROM ops.job WHERE kind LIKE 'olt.poll_%'`.execute(tx));
    await runner.stop(2000);
    assert.equal(await schedulePolls(db), 2);
    assert.equal(await schedulePolls(db), 0);
    const kinds = await db.system(async (tx) => (await sql<{ kind: string }>`SELECT kind FROM ops.job WHERE olt_id = ${olt} AND status = 'queued' ORDER BY kind`.execute(tx)).rows.map((r) => r.kind));
    assert.deepEqual(kinds, ['olt.poll_optical', 'olt.poll_status']);
  });
});
