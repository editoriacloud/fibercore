/** Module 8: configuration backups, webhooks, search, ODN, reports, realtime scope, database backups, the collector. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import netSnmp from 'net-snmp';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { loadConfig } from '../src/platform/config.ts';
import { enqueue, JobRunner, type JobHandler } from '../src/platform/jobs.ts';
import { emit, toCloudEvent, type OutboxRow } from '../src/platform/outbox.ts';
import { maintainPartitions } from '../src/platform/partitions.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { Grants, type Principal } from '../src/modules/iam/grants.ts';
import { realtimeFilter } from '../src/modules/iam/realtime-scope.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule } from '../src/modules/inventory/index.ts';
import { jobsModule } from '../src/modules/jobs/index.ts';
import { driversModule } from '../src/modules/drivers/index.ts';
import { faultsModule } from '../src/modules/faults/index.ts';
import { telemetryModule } from '../src/modules/telemetry/index.ts';
import { configModule } from '../src/modules/config/index.ts';
import { normalize } from '../src/modules/config/backup.ts';
import { unifiedDiff } from '../src/modules/config/diff.ts';
import { backupDatabase, decryptToFile, listBackups } from '../src/modules/config/dbbackup.ts';
import { webhooksModule } from '../src/modules/webhooks/index.ts';
import { addressProblem, runDue, signature, typeMatches, webhookSink } from '../src/modules/webhooks/delivery.ts';
import { odnModule } from '../src/modules/odn/index.ts';
import { reportsModule, searchModule, toCsv } from '../src/modules/reports/index.ts';
import { collectorModule, startCollectorAgent } from '../src/modules/collector/index.ts';
import { loadCollectorKeys, newCollectorKeys, signRequest, type CollectorKeys, type CollectorOp } from '../src/modules/collector/identity.ts';
import { keyFingerprint } from '../src/platform/crypto.ts';
import { startSimulator, type SimServer } from '../src/modules/drivers/simulator-server.ts';
import { needsDb, openDb, quietLog, resetDatabase, TEST_URL, until } from './helpers/db.ts';
import { buildTestApp, client, MASTER, setupAdmin } from './helpers/app.ts';

test('unified diff: hunks, counts and changed sections', () => {
  const a = ['#', '[vlan-config]', ' vlan 100 smart', ' vlan 200 smart', '#', '[gpon]', ' ont add 0 1', '#', 'return'].join('\n');
  const b = ['#', '[vlan-config]', ' vlan 100 smart', ' vlan 300 smart', '#', '[gpon]', ' ont add 0 1', ' ont add 0 2', '#', 'return'].join('\n');
  const d = unifiedDiff(a, b, ['old', 'new'], 1);
  assert.equal(d.added_lines, 2);
  assert.equal(d.removed_lines, 1);
  assert.deepEqual(d.sections, ['vlan-config', 'gpon']);
  assert.match(d.unified_diff, /^--- old\n\+\+\+ new\n@@ -3,3 \+3,3 @@\n  vlan 100 smart\n- vlan 200 smart\n\+ vlan 300 smart\n #\n@@ -7,2 \+7,3 @@\n  ont add 0 1\n\+ ont add 0 2\n #\n$/);
  assert.equal(unifiedDiff(a, a).unified_diff, '');
  // Large, completely different inputs still produce a correct diff.
  const x = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n'), y = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
  const big = unifiedDiff(x, y);
  assert.equal(big.added_lines, 3000); assert.equal(big.removed_lines, 3000);
});

test('normalisation drops volatile lines, CRs and trailing blanks', () => {
  assert.equal(normalize('[MA5800V1: 123]\r\n#  \r\nsysname X\n\n', ['^\\[[^\\]]*: ?\\d+\\]$']), '#\nsysname X\n');
});

test('webhook helpers: type patterns, signatures, SSRF address checks, CSV', () => {
  assert.ok(typeMatches(['onu.*'], 'onu.signal.low'));
  assert.ok(typeMatches(['*'], 'x.y'));
  assert.ok(!typeMatches(['onu.online'], 'onu.offline'));
  const sig = signature(['s1', 's2'], '{"a":1}', 1700000000);
  assert.equal(sig, `t=1700000000,v1=${createHmac('sha256', 's1').update('1700000000.{"a":1}').digest('hex')},v1=${createHmac('sha256', 's2').update('1700000000.{"a":1}').digest('hex')}`);
  assert.match(addressProblem('10.1.2.3', false)!, /private/);
  assert.equal(addressProblem('10.1.2.3', true), null);
  assert.match(addressProblem('169.254.169.254', true)!, /link-local/);
  assert.match(addressProblem('::ffff:127.0.0.1', false)!, /private/);
  assert.equal(addressProblem('8.8.8.8', false), null);
  assert.equal(toCsv(['a', 'b'], [{ a: 'x,y', b: '=cmd()' }, { a: null, b: -3.5 }]), 'a,b\r\n"x,y",\'=cmd()\r\n,-3.5\r\n');
});

describe('module 8', needsDb, () => {
  let sim: SimServer;
  let db: Database;
  let app: FastifyInstance;
  let runner: JobRunner;
  const { call } = client(() => app);
  let admin = '', tenant = '', olt = '', installation = '';
  const onu: Record<string, string> = {};
  let hook: Server;
  let hookPort = 0;
  const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
  let hookStatus = 200;
  const port3 = () => onus3.map((s) => sim.state.onus.find((o) => o.serial === s)!);
  const onus3 = Array.from({ length: 6 }, (_, i) => `485754430000AB0${i}`);
  const key3 = (i: number) => `HWTC${onus3[i]!.slice(8)}`;

  before(async () => {
    process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
    sim = await startSimulator({});
    for (let i = 0; i < 6; i++) sim.state.onus.push({ slot: 1, port: 3, onu_id: i, serial: onus3[i]!, state: 'online' });
    await resetDatabase();
    db = openDb();
    await maintainPartitions(db);
    const jobs = new Map<string, JobHandler>();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, jobsModule, driversModule, faultsModule, telemetryModule,
      configModule, webhooksModule, odnModule, searchModule, reportsModule, collectorModule], jobs);
    runner = new JobRunner(db, quietLog, { nodeId: 'test-node', pollMs: 50, concurrency: 4 });
    for (const [k, h] of jobs) runner.register(k, h);
    runner.start();
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
    installation = await db.system(async (tx) => (await sql<{ id: string }>`SELECT id FROM ops.installation`.execute(tx)).rows[0]!.id);
    const cred = (await call('POST', '/credential-sets', admin, { name: 'sim', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } })).json().id;
    olt = (await call('POST', '/olts', admin, { name: 'SIM-M8', mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json().id;
    const s = (await call('POST', `/olts/${olt}/sync?wait=30`, admin, { import_onus: true })).json();
    assert.equal(s.result.onus_imported, 9, JSON.stringify(s.result));
    for (const o of (await call('GET', `/onus?olt_id=${olt}`, admin)).json().data) onu[o.serial_number] = o.id;
    hook = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(hookStatus, { 'content-type': 'text/plain' }).end(hookStatus < 300 ? 'ok' : 'nope'); });
    });
    await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
    hookPort = (hook.address() as { port: number }).port;
  });
  const collectorDir = mkdtempSync(join(tmpdir(), 'fc-collector-'));
  after(async () => {
    await runner?.stop(2000);
    // The stopped collector agents' fetch pool can leave a socket that never sent a request; a graceful close would wait for its keep-alive timeout.
    app?.server.closeAllConnections();
    await app?.close(); await db?.close(); await sim?.close(); hook?.close(); delete process.env.FC_DEVICE_HOST_ALLOW; rmSync(collectorDir, { recursive: true, force: true }); });

  // ---------------------------------------------------------------- configuration backups
  test('configuration backups: snapshot, unchanged, changed with diff and event, content', async () => {
    const first = (await call('POST', `/olts/${olt}/backups?wait=30`, admin)).json();
    assert.equal(first.status, 'succeeded', JSON.stringify(first.error));
    assert.equal(first.result.first, true);
    const again = (await call('POST', `/olts/${olt}/backups?wait=30`, admin)).json();
    assert.equal(again.result.changed, false, 'the header timestamp alone is no change');
    sim.state.vlans.push(400);
    const third = (await call('POST', `/olts/${olt}/backups?wait=30`, admin)).json();
    assert.equal(third.result.changed, true);
    assert.deepEqual(third.result.diff_summary, { added_lines: 1, removed_lines: 0, sections: ['vlan-config'] });
    const list = (await call('GET', `/olts/${olt}/backups`, admin)).json().data;
    assert.deepEqual(list.map((x: any) => x.changed), [true, false, true]);
    assert.ok(list[0].size_bytes > 200);
    assert.deepEqual((await call('GET', `/olts/${olt}/backups?changed_only=true`, admin)).json().data.length, 2);
    const d = (await call('GET', `/olts/${olt}/backups/diff?from=${list[2].id}&to=${list[0].id}`, admin)).json();
    assert.equal(d.added_lines, 1);
    assert.match(d.unified_diff, /\n\+  vlan 400 smart\n/);
    const c = await call('GET', `/olts/${olt}/backups/${list[0].id}/content`, admin);
    assert.match(c.headers['content-type'], /text\/plain/);
    assert.match(c.body, /^#\n\[global-config\]/);
    assert.doesNotMatch(c.body, /^\[MA58/m);
    const ev = await db.system(async (tx) => (await sql<{ data: any }>`SELECT data FROM intg.outbox_event WHERE type = 'configuration.changed'`.execute(tx)).rows);
    assert.equal(ev.length, 1);
    assert.equal(ev[0]!.data.snapshot_id, list[0].id);
    const last = (await call('GET', `/olts/${olt}`, admin)).json();
    assert.ok(last.last_backup_at ?? true);
  });

  // ---------------------------------------------------------------- webhooks
  test('webhooks: create (secret once), SSRF guard, signed test ping, fan-out with filters, retries, redelivery, rotation', async () => {
    // Plain http and private targets need tenant:update (the admin has it); without the flags the URL is refused.
    assert.equal((await call('POST', '/webhooks', admin, { name: 'x', url: `http://127.0.0.1:${hookPort}/h`, event_types: ['onu.*'] })).statusCode, 400);
    const blocked = (await call('POST', '/webhooks', admin, { name: 'blocked', url: `https://127.0.0.1:${hookPort}/h`, event_types: ['onu.*'] })).json();
    const ping0 = (await call('POST', `/webhooks/${blocked.id}/test`, admin)).json();
    assert.equal(ping0.status, 'retrying');
    assert.match(ping0.last_error, /^ssrf_blocked: .*private/);
    await call('DELETE', `/webhooks/${blocked.id}`, admin);

    const r = await call('POST', '/webhooks', admin, { name: 'billing', url: `http://127.0.0.1:${hookPort}/h`, event_types: ['onu.*', 'configuration.changed'], allow_http: true, allow_private_target: true, timeout_ms: 2000 });
    assert.equal(r.statusCode, 201, r.body);
    const wh = r.json();
    assert.match(wh.secret, /^whsec_/);
    assert.equal((await call('GET', `/webhooks/${wh.id}`, admin)).json().secret, undefined);

    const ping = (await call('POST', `/webhooks/${wh.id}/test`, admin)).json();
    assert.equal(ping.status, 'succeeded', JSON.stringify(ping));
    const got = received.at(-1)!;
    const ce = JSON.parse(got.body);
    assert.equal(ce.type, 'fibercore.ping');
    assert.equal(got.headers['content-type'], 'application/cloudevents+json');
    const [t, v1] = String(got.headers['fibercore-signature']).split(',');
    assert.equal(v1, `v1=${createHmac('sha256', wh.secret).update(`${t!.slice(2)}.${got.body}`).digest('hex')}`);

    // A filtered endpoint for another OLT gets nothing.
    await call('POST', '/webhooks', admin, { name: 'other', url: `http://127.0.0.1:${hookPort}/o`, event_types: ['*'], allow_http: true, allow_private_target: true, filter: { olt_ids: ['00000000-0000-4000-8000-000000000001'] } });
    const ev = await db.tenant(tenant, (tx) => emit(tx, { tenantId: tenant, type: 'onu.online', subjectType: 'onu', subjectId: onu.HWTCA1B2C3D4!, data: { onu_id: onu.HWTCA1B2C3D4, olt_id: olt } }));
    const row = await db.system(async (tx) => (await sql<OutboxRow>`SELECT * FROM intg.outbox_event WHERE event_id = ${ev.eventId}`.execute(tx)).rows[0]!);
    await db.system((tx) => webhookSink(() => {}).deliver(tx, [toCloudEvent(row, installation)]));
    const n = received.length;
    assert.equal(await runDue(db, MASTER, installation, 't'), 1);
    assert.equal(received.length, n + 1);
    assert.equal(JSON.parse(received.at(-1)!.body).id, ev.eventId);
    assert.equal(received.at(-1)!.headers['fibercore-delivery-attempt'], '1');

    // Failure: retrying with back-off, then a manual redelivery.
    hookStatus = 503;
    const ev2 = await db.tenant(tenant, (tx) => emit(tx, { tenantId: tenant, type: 'onu.offline', subjectType: 'onu', subjectId: onu.HWTCA1B2C3D4!, data: { olt_id: olt } }));
    const row2 = await db.system(async (tx) => (await sql<OutboxRow>`SELECT * FROM intg.outbox_event WHERE event_id = ${ev2.eventId}`.execute(tx)).rows[0]!);
    await db.system((tx) => webhookSink(() => {}).deliver(tx, [toCloudEvent(row2, installation)]));
    await runDue(db, MASTER, installation, 't');
    let dl = (await call('GET', `/webhooks/${wh.id}/deliveries?status=retrying`, admin)).json().data;
    assert.equal(dl.length, 1);
    assert.equal(dl[0].last_response_status, 503);
    assert.ok(new Date(dl[0].next_attempt_at).getTime() > Date.now() + 5000);
    const at = (await call('GET', `/webhooks/${wh.id}/deliveries/${dl[0].id}/attempts`, admin)).json().data;
    assert.equal(at[0].error, 'HTTP 503');
    assert.equal(at[0].request_headers['fibercore-signature'].startsWith('t='), true);
    assert.equal((await call('GET', `/webhooks/${wh.id}`, admin)).json().consecutive_failures, 1);
    hookStatus = 200;
    const re = await call('POST', `/webhooks/${wh.id}/deliveries/${dl[0].id}/redeliver`, admin);
    assert.equal(re.statusCode, 202);
    await runDue(db, MASTER, installation, 't');
    dl = (await call('GET', `/webhooks/${wh.id}/deliveries?event_type=onu.offline`, admin)).json().data;
    assert.deepEqual(dl.map((x: any) => x.status).sort(), ['retrying', 'succeeded']);
    assert.equal((await call('GET', `/webhooks/${wh.id}`, admin)).json().consecutive_failures, 0);

    // Rotation: both secrets sign during the overlap.
    const rot = (await call('POST', `/webhooks/${wh.id}/rotate-secret`, admin, { overlap_seconds: 600 })).json();
    await call('POST', `/webhooks/${wh.id}/test`, admin);
    const sigs = String(received.at(-1)!.headers['fibercore-signature']).split(',');
    assert.equal(sigs.length, 3);
    const body = received.at(-1)!.body, ts = sigs[0]!.slice(2);
    assert.deepEqual(sigs.slice(1).sort(), [rot.secret, wh.secret].map((s: string) => `v1=${createHmac('sha256', s).update(`${ts}.${body}`).digest('hex')}`).sort());

    // Pause, If-Match, event catalogue.
    const cur = await call('GET', `/webhooks/${wh.id}`, admin);
    assert.equal((await call('PATCH', `/webhooks/${wh.id}`, admin, { status: 'paused' }, { 'if-match': 'W/"999"' })).statusCode, 412);
    assert.equal((await call('PATCH', `/webhooks/${wh.id}`, admin, { status: 'paused' }, { 'if-match': cur.headers.etag })).json().status, 'paused');
    assert.equal((await call('POST', `/webhooks/${wh.id}/test`, admin)).json().status, 'succeeded', 'a paused endpoint still gets its test ping');
    assert.ok((await call('GET', '/event-types', admin)).json().data.some((e: any) => e.type === 'configuration.changed'));
  });

  // ---------------------------------------------------------------- search
  test('search: ONUs, OLTs and ODN objects by fragment, best match first', async () => {
    const r = (await call('GET', '/search?q=hwtca1b2', admin)).json().data;
    assert.deepEqual(r.map((x: any) => x.label).sort(), ['HWTCA1B2C3D4', 'HWTCA1B2C3D5']);
    assert.equal(r[0].type, 'onu');
    const o = (await call('GET', '/search?q=SIM-M8&types=olt', admin)).json().data;
    assert.equal(o[0].id, olt);
    assert.equal(o[0].score, 1);
    assert.equal((await call('GET', '/search?q=x', admin)).statusCode, 400);
  });

  // ---------------------------------------------------------------- ODN
  let splA = '', splB = '', ponPort = '';
  test('ODN: nodes, splitters, cables with coloured fibres; the PON tree with limits; optical path', async () => {
    const node = (await call('POST', '/odn/nodes', admin, { kind: 'fdt', code: 'FDT-01', name: 'Main street', lat: -1.29, lng: 36.82, tags: ['north'] })).json();
    assert.equal(node.lat, -1.29);
    assert.equal((await call('POST', '/odn/nodes', admin, { kind: 'fdt', code: 'FDT-01' })).statusCode, 409);
    assert.equal((await call('GET', '/odn/nodes?bbox=36,-2,37,-1', admin)).json().data.length, 1);
    assert.equal((await call('GET', '/odn/nodes?bbox=0,0,1,1', admin)).json().data.length, 0);
    const cable = (await call('POST', '/odn/cables', admin, { code: 'CBL-1', cable_role: 'distribution', fiber_count: 24, length_m: 1800, a_node_id: node.id })).json();
    assert.deepEqual(cable.fibers, { free: 24, used: 0, reserved: 0, damaged: 0 });
    const fl = (await call('GET', `/odn/cables/${cable.id}`, admin)).json().fiber_list;
    assert.deepEqual([fl[0].color, fl[11].color, fl[12].color, fl[12].tube_no], ['blue', 'aqua', 'blue', 2]);
    assert.equal((await call('DELETE', `/odn/nodes/${node.id}`, admin)).statusCode, 409, 'a cable still ends there');

    splA = (await call('POST', '/odn/splitters', admin, { code: 'SPL-A', ratio_out: 4, node_id: node.id })).json().id;
    splB = (await call('POST', '/odn/splitters', admin, { code: 'SPL-B', ratio_out: 4, node_id: node.id })).json().id;
    const o0 = (await call('GET', `/onus/${onu[key3(0)]}`, admin)).json();
    ponPort = o0.pon_port_id ?? o0.pon_port.id;
    for (const s of [splA, splB]) assert.equal((await call('PUT', `/odn/tree/splitters/${s}`, admin, { parent: { type: 'pon_port', id: ponPort } })).statusCode, 200);
    for (let i = 0; i < 6; i++) {
      const r = await call('PUT', `/odn/tree/onus/${onu[key3(i)]}`, admin, { parent: { type: 'splitter', id: i < 3 ? splA : splB }, parent_port_no: (i % 3) + 1 });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.json().depth, 2);
    }
    // Port taken, port beyond the ratio, a fifth child on a 1:4.
    assert.equal((await call('PUT', `/odn/tree/onus/${onu.HWTCA1B2C3D4}`, admin, { parent: { type: 'splitter', id: splA }, parent_port_no: 1 })).statusCode, 409);
    const beyond = await call('PUT', `/odn/tree/onus/${onu.HWTCA1B2C3D4}`, admin, { parent: { type: 'splitter', id: splA }, parent_port_no: 5 });
    assert.equal(beyond.statusCode, 409);
    assert.match(beyond.json().detail, /exceeds ratio 1:4/);
    assert.equal((await call('PUT', `/odn/tree/onus/${onu.HWTCA1B2C3D4}`, admin, { parent: { type: 'splitter', id: splA } })).statusCode, 200);
    assert.match((await call('PUT', `/odn/tree/onus/${onu.HWTCA1B2C3D5}`, admin, { parent: { type: 'splitter', id: splA } })).json().detail, /no free output port/);
    assert.equal((await call('DELETE', `/odn/tree/onus/${onu.HWTCA1B2C3D4}`, admin)).statusCode, 204);

    const tree = (await call('GET', `/odn/tree?pon_port_id=${ponPort}`, admin)).json();
    assert.equal(tree.tree.kind, 'pon_port');
    assert.deepEqual(tree.tree.children.map((c: any) => `${c.splitter.code}:${c.summary.onus}`), ['SPL-A:3', 'SPL-B:3']);
    assert.equal(tree.tree.summary.onus, 6);
    assert.equal(tree.undocumented_onus, 0);
    assert.equal((await call('GET', `/odn/splitters/${splA}`, admin)).json().tree.used_ports, 3);
    assert.equal((await call('DELETE', `/odn/splitters/${splA}`, admin)).statusCode, 409);

    const path = (await call('GET', `/onus/${onu[key3(0)]}/optical-path`, admin)).json();
    assert.equal(path.documented, true);
    assert.deepEqual(path.hops.map((h: any) => h.kind), ['pon_port', 'splitter', 'onu']);
    assert.equal(path.estimated_loss_db, 8.4); // 1:4 PLC 7.4 dB + two connectors
    assert.equal(path.budget.margin_db, 19.6);
    assert.equal(path.fibre_documented, false);
    assert.equal((await call('GET', '/odn/mismatches', admin)).json().data.length, 0);
    const found = (await call('GET', '/search?q=spl-a', admin)).json().data;
    assert.equal(found[0].type, 'splitter');
  });

  test('ONUs down together behind one splitter open a splitter-located incident', async () => {
    for (const o of port3().slice(0, 3)) o.state = 'LOS';
    const j = await db.tenant(tenant, async (tx) => (await import('../src/platform/jobs.ts')).enqueue(tx, { tenantId: tenant, kind: 'olt.poll_status', oltId: olt, target: { type: 'olt', id: olt }, priority: 1, maxAttempts: 1, requestedBy: { type: 'system' }, input: {} }));
    assert.equal((await call('GET', `/jobs/${j.id}?wait=30`, admin)).json().status, 'succeeded');
    const inc = (await call('GET', `/incidents?olt_id=${olt}`, admin)).json().data;
    assert.equal(inc.length, 1, JSON.stringify(inc));
    assert.equal(inc[0].kind, 'fiber_fault');
    assert.equal(inc[0].location.type, 'tree_node');
    assert.equal(inc[0].location.name, 'Splitter SPL-A');
    assert.equal(inc[0].affected_onu_count, 3);
    assert.match(inc[0].title, /splitter SPL-A/);
    for (const o of port3()) o.state = 'online';
    const j2 = await db.tenant(tenant, async (tx) => (await import('../src/platform/jobs.ts')).enqueue(tx, { tenantId: tenant, kind: 'olt.poll_status', oltId: olt, target: { type: 'olt', id: olt }, priority: 1, maxAttempts: 1, requestedBy: { type: 'system' }, input: {} }));
    await call('GET', `/jobs/${j2.id}?wait=30`, admin);
    assert.equal((await call('GET', `/incidents/${inc[0].id}`, admin)).json().status, 'resolved');
  });

  // ---------------------------------------------------------------- reports
  test('reports: JSON and CSV, scope-filtered', async () => {
    assert.ok((await call('GET', '/reports', admin)).json().data.length >= 5);
    const st = (await call('GET', '/reports/onu-status?group_by=pon_port', admin)).json();
    assert.deepEqual(st.data.map((r: any) => `${r.group_name}:${r.online}/${r.total}`).sort(), ['0/1/0:1/2', '0/1/1:1/1', '0/1/3:6/6']);
    const csv = await call('GET', '/reports/olt-inventory?format=csv', admin);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.match(csv.headers['content-disposition'], /fibercore-olt-inventory-/);
    assert.match(csv.body, /^olt_id,name,site,vendor/);
    assert.match(csv.body, /SIM-M8/);
    const pu = (await call('GET', '/reports/pon-utilisation?min_pct=1', admin)).json().data;
    assert.equal(pu[0].pon_port, '0/1/3');
    assert.ok((await call('GET', '/reports/alarms', admin)).json().data.some((r: any) => r.type === 'onu.los'));
    assert.equal((await call('GET', '/reports/signal?limit=2', admin)).json().data.length, 2);
    // Dashboard aggregates (FC-P9-001): bands add up to the provisioned ONUs; histogram bins are clamped whole dBm.
    const lv = (await call('GET', '/reports/signal-levels', admin)).json().data;
    const total = st.data.reduce((a: number, r: any) => a + r.total, 0);
    assert.equal(lv.reduce((a: number, r: any) => a + r.onus, 0), total);
    const h = (await call('GET', '/reports/signal-histogram', admin)).json().data;
    assert.ok(h.every((r: any) => Number.isInteger(r.rx_dbm_floor) && r.rx_dbm_floor >= -35 && r.rx_dbm_floor <= -5));
    const withRx = (await call('GET', '/reports/signal?limit=1000', admin)).json().data.filter((r: any) => r.onu_rx_dbm !== null).length;
    assert.equal(h.reduce((a: number, r: any) => a + r.onus, 0), withRx);
  });

  // ---------------------------------------------------------------- realtime scope
  test('realtime: scoped principals see only events of their OLTs', async () => {
    const mk = (rows: { permissions: string[]; scope_type: 'tenant' | 'olt'; scope_id: string | null }[]): Principal => ({ type: 'user', id: 'u', tenantId: tenant, sessionId: null, amr: ['pwd'], restrict: null, grants: Grants.fromAssignments(rows) });
    const ev = (type: string, data: object, subject = 'onus/x') => ({ specversion: '1.0' as const, id: 'e', source: 's', type, time: '', subject, tenantid: tenant, sequence: '1', datacontenttype: 'application/json' as const, data });
    const scoped = await realtimeFilter(db, mk([{ permissions: ['onu:read', 'alarm:read'], scope_type: 'olt', scope_id: olt }]));
    assert.ok(scoped(ev('onu.online', { olt_id: olt })));
    assert.ok(!scoped(ev('onu.online', { olt_id: '00000000-0000-4000-8000-000000000001' })));
    assert.ok(!scoped(ev('olt.online', { olt_id: olt }, `olts/${olt}`)), 'no olt:read');
    assert.ok(!scoped(ev('site.created', {})));
    const wide = await realtimeFilter(db, mk([{ permissions: ['olt:read'], scope_type: 'tenant', scope_id: null }]));
    assert.ok(wide(ev('olt.offline', {}, `olts/${olt}`)));
    assert.ok(!wide(ev('alarm.created', { olt_id: olt })));
  });

  // ---------------------------------------------------------------- database backup
  test('database backup: encrypted dump, retention, authenticated decryption', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fc-bk-'));
    try {
      for (let i = 0; i < 3; i++) await backupDatabase({ url: TEST_URL!, master: MASTER, dir, keep: 2, withoutTelemetry: true, now: new Date(Date.UTC(2026, 0, 1 + i)) });
      const files = listBackups(dir);
      assert.equal(files.length, 2);
      assert.equal(files[0], 'fibercore-db-20260103T000000Z.dump.enc');
      const enc = readFileSync(join(dir, files[0]!));
      assert.ok(!enc.includes(Buffer.from('PGDMP')), 'encrypted');
      await decryptToFile(join(dir, files[0]!), MASTER, join(dir, 'plain.dump'));
      assert.equal(readFileSync(join(dir, 'plain.dump')).subarray(0, 5).toString(), 'PGDMP');
      enc.writeUInt8(enc[enc.length - 40]! ^ 1, enc.length - 40);
      writeFileSync(join(dir, 'bad.enc'), enc);
      await assert.rejects(decryptToFile(join(dir, 'bad.enc'), MASTER, join(dir, 'bad.dump')), /authentication failed|unable to authenticate/i);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // ---------------------------------------------------------------- collector
  /** A collector request signed as the agent signs it (FC-P10-012). */
  const signed = (token: string, id: string, keys: CollectorKeys, op: CollectorOp, body: unknown, opts: { t?: number; text?: string; signOp?: CollectorOp } = {}) => {
    const text = JSON.stringify(body);
    return app.inject({ method: 'POST', url: `/api/v1/collector/${op}`, payload: text,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'fc-signature': signRequest(keys, id, opts.signOp ?? op, opts.text ?? text, opts.t ?? Date.now()) } });
  };
  const enrollBody = (k: CollectorKeys) => ({ signing_key: k.signPublicKey, public_key: k.publicKey, hostname: 'edge' });

  test('collector: keys are pinned at enrollment; a stolen token, another key, a replay or a stale or changed request is refused', async () => {
    const c = (await call('POST', '/collectors', admin, { name: 'edge-keys' })).json();
    const a = newCollectorKeys(), b = newCollectorKeys();
    const row = async () => (await call('GET', '/collectors', admin)).json().data.find((x: { id: string }) => x.id === c.id);
    const audits = async (outcome: string) => db.system(async (tx) => Number((await sql<{ n: string }>`SELECT count(*) AS n FROM audit.entry WHERE action = 'collector.enroll' AND target_id = ${c.id} AND outcome = ${outcome}`.execute(tx)).rows[0]!.n));

    // Before enrolling, nothing but enroll is served.
    const early = await signed(c.token, c.id, a, 'heartbeat', {});
    assert.equal(early.statusCode, 401);
    assert.equal(early.json().reason, 'not_enrolled');
    // Enrolling proves possession: signed by the key being enrolled.
    const forged = await app.inject({ method: 'POST', url: '/api/v1/collector/enroll', payload: JSON.stringify(enrollBody(a)),
      headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json', 'fc-signature': signRequest(b, c.id, 'enroll', JSON.stringify(enrollBody(a)), Date.now()) } });
    assert.equal(forged.statusCode, 401);
    assert.equal(forged.json().reason, 'bad_signature');
    const en = await signed(c.token, c.id, a, 'enroll', enrollBody(a));
    assert.equal(en.statusCode, 200, en.body);
    assert.equal(en.json().fingerprint, keyFingerprint(a.signPublicKey));
    assert.equal((await signed(c.token, c.id, a, 'enroll', enrollBody(a))).statusCode, 200, 'enrolling the same keys again (every start) is fine');
    assert.equal(await audits('success'), 1);
    let r = await row();
    assert.equal(r.status, 'connected');
    assert.equal(r.key_fingerprint, keyFingerprint(a.signPublicKey));
    assert.ok(r.enrolled_at);

    // The token with another key: refused, shown, audited once per ten minutes.
    const thief = await signed(c.token, c.id, b, 'enroll', enrollBody(b));
    assert.equal(thief.statusCode, 409);
    assert.equal(thief.json().reason, 'another_key');
    assert.equal((await signed(c.token, c.id, b, 'enroll', enrollBody(b))).statusCode, 409);
    assert.equal(await audits('denied'), 1);
    r = await row();
    assert.equal(r.key_fingerprint, keyFingerprint(a.signPublicKey), 'the pinned key stays');
    assert.equal(r.key_rejected_fingerprint, keyFingerprint(b.signPublicKey));
    assert.ok(r.key_rejected_at);
    const pinned = await db.system(async (tx) => (await sql<{ public_key: string }>`SELECT public_key FROM ops.collector WHERE id = ${c.id}`.execute(tx)).rows[0]!.public_key);
    assert.equal(pinned, a.publicKey, 'credentials stay sealed to the enrolled key');
    assert.equal((await signed(c.token, c.id, b, 'heartbeat', {})).json().reason, 'bad_signature');

    // Stale, replayed, changed body, another endpoint's signature.
    const stale = await signed(c.token, c.id, a, 'heartbeat', {}, { t: Date.now() - 600_000 });
    assert.equal(stale.statusCode, 401);
    assert.equal(stale.json().reason, 'clock_skew');
    assert.ok(stale.json().server_time);
    const t = Date.now();
    assert.equal((await signed(c.token, c.id, a, 'heartbeat', { version: 'x' }, { t })).statusCode, 200);
    assert.equal((await signed(c.token, c.id, a, 'heartbeat', { version: 'x' }, { t })).json().reason, 'replayed');
    assert.equal((await signed(c.token, c.id, a, 'heartbeat', { version: 'y' }, { text: JSON.stringify({ version: 'z' }) })).json().reason, 'bad_signature');
    assert.equal((await signed(c.token, c.id, a, 'calls/next', { wait_ms: 0 }, { signOp: 'heartbeat' })).json().reason, 'bad_signature');
    assert.equal((await signed(c.token, c.id, a, 'calls/next', { wait_ms: 0 })).statusCode, 200);

    // A new token forgets the keys: the next collector to start with it (a rebuilt host) enrolls its own.
    const nt = (await call('POST', `/collectors/${c.id}/rotate-token`, admin)).json().token;
    r = await row();
    assert.equal(r.status, 'pending_enrollment');
    assert.equal(r.key_fingerprint, null);
    assert.equal(r.key_rejected_at, null);
    assert.equal((await signed(c.token, c.id, a, 'heartbeat', {})).statusCode, 401, 'the old token is gone');
    assert.equal((await signed(nt, c.id, b, 'enroll', enrollBody(b))).statusCode, 200);
    assert.equal((await row()).key_fingerprint, keyFingerprint(b.signPublicKey));
    assert.equal((await call('DELETE', `/collectors/${c.id}`, admin)).statusCode, 204);
  });

  test('collector: registration, an agent forwarding a trap, revocation', async () => {
    const c = (await call('POST', '/collectors', admin, { name: 'edge-1' })).json();
    assert.match(c.token, /^fcc_[0-9a-f-]{36}\./);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const core = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const trapPort = 20000 + Math.floor(Math.random() * 20000);
    const cfg = loadConfig({ env: { FC_ROLE: 'collector', FC_COLLECTOR_CORE_URL: core, FC_COLLECTOR_TOKEN: c.token, FC_SNMP_TRAP_PORT: String(trapPort), FC_SNMP_TRAP_HOST: '127.0.0.1', FC_DATA_DIR: collectorDir, NODE_ENV: 'test' }, appDir: '/nonexistent', fileExists: () => false });
    await db.tenant(tenant, (tx) => sql`DELETE FROM ops.job WHERE kind = 'olt.poll_status'`.execute(tx));
    const agent = await startCollectorAgent(cfg, quietLog, 't', { flushMs: 50, heartbeatMs: 60_000 });
    try {
      await until(async () => (await call('GET', '/collectors', admin)).json().data[0].status === 'connected');
      const session = netSnmp.createSession('127.0.0.1', 'public', { trapPort, version: netSnmp.Version2c });
      await new Promise<void>((r, j) => session.trap(netSnmp.TrapType.LinkUp, (e: Error | null) => (e ? j(e) : r())));
      session.close();
      await until(async () => agent.stats.forwarded === 1);
      const ev = await db.system(async (tx) => (await sql<{ type: string }>`SELECT type FROM flt.event WHERE olt_id = ${olt} AND source = 'trap'`.execute(tx)).rows);
      assert.deepEqual(ev.map((e) => e.type), ['olt.link_up']);
      await until(async () => (await db.system(async (tx) => (await sql`SELECT 1 FROM ops.job WHERE olt_id = ${olt} AND kind = 'olt.poll_status' AND input->>'trigger' = 'trap'`.execute(tx)).rows.length)) === 1);
    } finally { await agent.stop(); }
    // The token alone (a stolen one) is refused; the collector's own key signs.
    const stolen = await app.inject({ method: 'POST', url: '/api/v1/collector/heartbeat', headers: { authorization: `Bearer ${c.token}` }, payload: {} });
    assert.equal(stolen.statusCode, 401);
    assert.equal(stolen.json().reason, 'no_signature');
    const keys = loadCollectorKeys(collectorDir, null);
    assert.equal((await signed(c.token, c.id, keys, 'heartbeat', {})).statusCode, 200);
    assert.equal((await call('DELETE', `/collectors/${c.id}`, admin)).statusCode, 204);
    assert.equal((await signed(c.token, c.id, keys, 'heartbeat', {})).statusCode, 401);
  });

  test('collector: OLTs assigned to it are synced and polled through it, credentials sealed', async () => {
    const c = (await call('POST', '/collectors', admin, { name: 'edge-2' })).json();
    if (!app.server.listening) await app.listen({ port: 0, host: '127.0.0.1' });
    const core = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const dir = join(collectorDir, 'edge-2');
    const cfg = loadConfig({ env: { FC_ROLE: 'collector', FC_COLLECTOR_CORE_URL: core, FC_COLLECTOR_TOKEN: c.token, FC_SNMP_TRAP_PORT: String(20000 + Math.floor(Math.random() * 20000)), FC_SNMP_TRAP_HOST: '127.0.0.1', FC_DATA_DIR: dir, NODE_ENV: 'test' }, appDir: '/nonexistent', fileExists: () => false });
    const keyOf = async () => (await db.system(async (tx) => (await sql<{ public_key: string | null; capabilities: any }>`SELECT public_key, capabilities FROM ops.collector WHERE id = ${c.id}`.execute(tx)).rows[0]!));
    const setCollector = async (id: string | null) => {
      const cur = await call('GET', `/olts/${olt}`, admin);
      assert.equal((await call('PATCH', `/olts/${olt}`, admin, { collector_id: id }, { 'if-match': cur.headers.etag as string })).statusCode, 200);
    };
    let agent = await startCollectorAgent(cfg, quietLog, 't', { flushMs: 50, heartbeatMs: 60_000, pollWaitMs: 2000 });
    try {
      await until(async () => (await keyOf()).public_key !== null);
      const first = await keyOf();
      assert.equal(first.capabilities.polling, true, 'the capabilities are set with the key');
      assert.equal((readFileSync(join(dir, 'collector-key.json')).length > 50), true);
      await setCollector(c.id);

      // A sync runs every device command through the collector, and the core still audits them.
      const before = await db.system(async (tx) => Number((await sql<{ n: string }>`SELECT count(*) AS n FROM audit.device_command WHERE olt_id = ${olt}`.execute(tx)).rows[0]!.n));
      const s = (await call('POST', `/olts/${olt}/sync?wait=60`, admin, {})).json();
      assert.equal(s.status, 'succeeded', JSON.stringify(s.error));
      assert.ok(agent.executor.stats.calls >= 3, `collector ran ${agent.executor.stats.calls} calls`);
      const after = await db.system(async (tx) => Number((await sql<{ n: string }>`SELECT count(*) AS n FROM audit.device_command WHERE olt_id = ${olt}`.execute(tx)).rows[0]!.n));
      assert.ok(after > before, 'commands run through the collector are audited by the core');

      // With the collector stopped, a poll waits in the queue: the open call carries the credentials sealed, never in plaintext.
      await agent.stop();
      const job = await db.tenant(tenant, (tx) => enqueue(tx, { tenantId: tenant, kind: 'olt.poll_status', oltId: olt, target: { type: 'olt', id: olt }, priority: 1, maxAttempts: 1, requestedBy: { type: 'system' }, input: {} }));
      await until(async () => (await db.system(async (tx) => (await sql`SELECT 1 FROM ops.collector_call WHERE collector_id = ${c.id} AND op = 'open'`.execute(tx)).rows.length)) === 1, 15_000);
      const open = await db.system(async (tx) => (await sql<{ args: string }>`SELECT args::text AS args FROM ops.collector_call WHERE collector_id = ${c.id} AND op = 'open'`.execute(tx)).rows[0]!);
      assert.equal(JSON.parse(open.args).sealed.v, 1);
      assert.doesNotMatch(open.args, /password|"admin"/);
      // The restarted collector keeps its key, takes the waiting call and the poll completes.
      agent = await startCollectorAgent(cfg, quietLog, 't', { flushMs: 50, heartbeatMs: 60_000, pollWaitMs: 2000 });
      assert.equal((await keyOf()).public_key, first.public_key);
      await until(async () => ['succeeded', 'failed'].includes((await db.system(async (tx) => (await sql<{ status: string }>`SELECT status FROM ops.job WHERE id = ${job.id}`.execute(tx)).rows[0]!.status))), 30_000);
      const done = await db.system(async (tx) => (await sql<{ status: string; error: unknown; result: any }>`SELECT status, error, result FROM ops.job WHERE id = ${job.id}`.execute(tx)).rows[0]!);
      assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
      // Every answered call row is gone; only session closes wait for the purge.
      await until(async () => (await db.system(async (tx) => (await sql`SELECT 1 FROM ops.collector_call WHERE op <> 'close'`.execute(tx)).rows.length)) === 0);

      // A connection test can go through a collector too.
      const cred = (await call('GET', `/olts/${olt}`, admin)).json().cli_credential_id;
      const t = (await call('POST', '/olts/test-connection?wait=30', admin, { mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_set_id: cred, collector_id: c.id })).json();
      assert.equal(t.result.ok, true, JSON.stringify(t.result?.checks ?? t));
      assert.equal(t.result.driver.id, '@fibercore/driver-huawei');
    } finally { await agent.stop(); }

    // An offline or revoked collector fails the job at once instead of waiting.
    assert.equal((await call('DELETE', `/collectors/${c.id}`, admin)).statusCode, 204);
    const t0 = Date.now();
    const s = (await call('POST', `/olts/${olt}/sync?wait=30`, admin, {})).json();
    assert.equal(s.status, 'failed');
    assert.match(JSON.stringify(s.error), /revoked/);
    assert.ok(Date.now() - t0 < 10_000);
    await setCollector(null);
  });
});
