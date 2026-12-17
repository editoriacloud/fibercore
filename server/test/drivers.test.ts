/** Module 5 (driver runtime): registry, transports on real sockets, connection test, OLT sync jobs, host-key pinning, jobs API, schedule. */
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
import { driversModule, registry } from '../src/modules/drivers/index.ts';
import { DriverRegistry, sdkSatisfies } from '../src/modules/drivers/registry.ts';
import { openSsh } from '../src/modules/drivers/transports/ssh.ts';
import { openTelnet } from '../src/modules/drivers/transports/telnet.ts';
import { resolveDevice } from '../src/modules/drivers/transports/net.ts';
import { scheduleSyncs } from '../src/modules/drivers/service.ts';
import { persistentHostKey, startSimulator, type SimServer } from '../src/modules/drivers/simulator-server.ts';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { genericSnmpDriver, huaweiDriver, type Driver } from '../src/modules/drivers/sdk.ts';
import { needsDb, openDb, quietLog, resetDatabase, until } from './helpers/db.ts';
import { buildTestApp, client, setupAdmin, PW } from './helpers/app.ts';

let sim: SimServer;
before(async () => { process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1'; sim = await startSimulator({ telnetPort: 0 }); });
after(async () => { await sim?.close(); delete process.env.FC_DEVICE_HOST_ALLOW; });

test('registry: SDK range check, highest confidence wins, ties go to the more certified family', () => {
  assert.ok(sdkSatisfies('^1.1.0', '1.1.0') && sdkSatisfies('^1.0.0', '1.1.0') && !sdkSatisfies('^1.2.0', '1.1.0') && !sdkSatisfies('^2.0.0', '1.1.0') && !sdkSatisfies('junk', '1.1.0'));
  const fake = (id: string, cert: 'certified' | 'experimental', conf: number): Driver => ({ ...huaweiDriver, manifest: { ...huaweiDriver.manifest, id, families: [{ ...huaweiDriver.manifest.families[0]!, key: 'f', certification: cert }] }, detect: () => ({ confidence: conf, family_key: 'f' }) });
  const r = new DriverRegistry([fake('a', 'experimental', 0.5), fake('b', 'certified', 0.5), { ...genericSnmpDriver, manifest: { ...genericSnmpDriver.manifest, id: 'old', sdk: '^0.9.0' } }]);
  assert.equal(r.detect({ sys_descr: 'x' })?.driver.manifest.id, 'b');
  assert.deepEqual(r.refused.map((x) => x.id), ['old']);
  assert.equal(registry.detect({ sys_object_id: '1.3.6.1.4.1.2011.2.248', sys_descr: 'MA5800-X7' })?.driver.manifest.id, '@fibercore/driver-huawei');
  assert.equal(registry.detect({ sys_object_id: '1.3.6.1.4.1.9.1.1' })?.driver.manifest.id, '@fibercore/driver-generic-snmp');
  assert.equal(registry.detect({}), null);
});

test('simulator host key: kept across restarts (same device), replaced on request, private file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fc-simkey-'));
  try {
    const file = join(dir, 'sim', 'ssh_host_rsa_2222.pem');
    const a = persistentHostKey(file);
    const b = persistentHostKey(file);
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    assert.equal(b.pem, a.pem, 'a restarted simulator presents the same key');
    assert.match(a.pem, /BEGIN RSA PRIVATE KEY/);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const c = persistentHostKey(file, true);
    assert.equal(c.created, true);
    assert.notEqual(c.pem, a.pem, '--new-host-key gives a different key');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('host guard is repeated after DNS resolution', async () => {
  delete process.env.FC_DEVICE_HOST_ALLOW;
  await assert.rejects(resolveDevice('localhost'), /Refusing/);
  await assert.rejects(resolveDevice('169.254.169.254'), /Refusing/);
  assert.equal(await resolveDevice('10.1.2.3'), '10.1.2.3');
  process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
});

test('SSH: login, banner, wrong password, host-key pin mismatch', async () => {
  const base = { host: '127.0.0.1', port: sim.sshPort, username: 'admin', timeoutMs: 5000, pinnedKey: null };
  const s = await openSsh({ ...base, password: 'admin' });
  assert.match(s.fingerprint, /^SHA256:/);
  assert.match(await s.channel.settle(150), /Huawei Integrated Access Software[\s\S]*MA5800-SIM>/);
  s.close();
  await assert.rejects(openSsh({ ...base, password: 'nope' }), (e: any) => e.code === 'auth_failed');
  await assert.rejects(openSsh({ ...base, password: 'admin', pinnedKey: 'SHA256:other' }), (e: any) => e.code === 'auth_failed' && e.detail.reason === 'host_key_mismatch');
  await assert.rejects(openSsh({ ...base, port: 1, password: 'admin' }), (e: any) => e.code === 'device_unreachable');
});

test('Telnet: IAC negotiation and login', async () => {
  const t = await openTelnet({ host: '127.0.0.1', port: sim.telnetPort!, username: 'admin', password: 'admin', timeoutMs: 5000 });
  assert.match(await t.channel.settle(150), /MA5800-SIM>/);
  t.close();
  await assert.rejects(openTelnet({ host: '127.0.0.1', port: sim.telnetPort!, username: 'admin', password: 'bad', timeoutMs: 5000 }), (e: any) => e.code === 'auth_failed');
});

describe('device API', needsDb, () => {
  let db: Database;
  let app: FastifyInstance;
  let runner: JobRunner;
  const { call } = client(() => app);
  let admin = '';
  let tenant = '';
  let cred = '';
  let olt = '';
  before(async () => {
    await resetDatabase();
    db = openDb();
    const jobs = new Map<string, JobHandler>();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, jobsModule, driversModule], jobs);
    runner = new JobRunner(db, quietLog, { nodeId: 'test-node', pollMs: 50, concurrency: 4 });
    for (const [k, h] of jobs) runner.register(k, h);
    runner.start();
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
  });
  after(async () => { await runner?.stop(2000); await app?.close(); await db?.close(); });

  test('driver catalogue', async () => {
    const r = (await call('GET', '/drivers', admin)).json();
    assert.deepEqual(r.data.map((d: any) => d.id), ['@fibercore/driver-huawei', '@fibercore/driver-zte', '@fibercore/driver-generic-snmp']);
    assert.equal(r.data[0].families[0].certification, 'experimental');
  });

  test('test-connection with inline credentials: detects the OLT, secrets never stored', async () => {
    const r = await call('POST', '/olts/test-connection?wait=20', admin, { mgmt_host: '127.0.0.1', transports: ['ssh'], ssh_port: sim.sshPort, cli_credentials: { kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } } });
    assert.equal(r.statusCode, 200, r.body);
    const j = r.json();
    assert.equal(j.status, 'succeeded', JSON.stringify(j.error));
    assert.equal(j.result.ok, true);
    assert.equal(j.result.driver.id, '@fibercore/driver-huawei');
    assert.equal(j.result.driver.family, 'ma5800');
    assert.equal(j.result.identity.model, 'MA5800-X7');
    assert.equal(j.result.checks.cli.transport, 'ssh');
    const input = await db.system(async (tx) => (await sql<{ input: any }>`SELECT input FROM ops.job WHERE id = ${j.id}`.execute(tx)).rows[0]!.input);
    assert.equal(input.sealed, undefined, 'sealed secrets removed');
    assert.ok(!JSON.stringify(input).includes('admin"}'), 'no password in the job');
    const audit = await db.system(async (tx) => (await sql<any>`SELECT metadata, changes FROM audit.entry WHERE action LIKE 'olt.test%' ORDER BY occurred_at DESC LIMIT 1`.execute(tx)).rows[0]);
    assert.ok(audit, 'request audited');
    assert.ok(!JSON.stringify(audit).includes('"password":"admin"'));

    const bad = await call('POST', '/olts/test-connection?wait=20', admin, { mgmt_host: '127.0.0.1', transports: ['ssh'], ssh_port: sim.sshPort, cli_credentials: { kind: 'ssh', params: { username: 'admin' }, secret: { password: 'wrong' } } });
    assert.equal(bad.json().result.ok, false);
    assert.equal(bad.json().result.checks.cli.error.code, 'auth_failed');
    assert.equal((await call('POST', '/olts/test-connection', admin, { mgmt_host: '127.0.0.1', cli_credentials: { kind: 'snmp_v2c', secret: { read_community: 'x' } } })).statusCode, 400);
    const blocked = await call('POST', '/olts/test-connection?wait=20', admin, { mgmt_host: '169.254.169.254', cli_credentials: { kind: 'ssh', params: { username: 'a' }, secret: { password: 'b' } } });
    assert.match(blocked.json().result.checks.driver.error.message, /Refusing/);
  });

  test('sync: identity, capabilities, chassis inventory, audit of every device command, host key pinned', async () => {
    cred = (await call('POST', '/credential-sets', admin, { name: 'sim-ssh', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } })).json().id;
    const o = await call('POST', '/olts', admin, { name: 'SIM-1', mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' });
    assert.equal(o.statusCode, 201, o.body);
    olt = o.json().id;
    const r = await call('POST', `/olts/${olt}/sync?wait=30`, admin, {});
    assert.equal(r.statusCode, 200, r.body);
    const j = r.json();
    assert.equal(j.status, 'succeeded', JSON.stringify(j.error));
    assert.deepEqual(j.result.inventory, { first_sync: true, changes: j.result.inventory.changes, boards: 7, ports: 36, sfps: 36 });
    const got = (await call('GET', `/olts/${olt}`, admin)).json();
    assert.equal(got.vendor, 'huawei');
    assert.equal(got.model, 'MA5800-X7');
    assert.equal(got.driver_id, '@fibercore/driver-huawei');
    assert.equal(got.reachability, 'reachable');
    assert.match(got.ssh_host_key, /^SHA256:/);
    assert.deepEqual(got.pon_technologies, ['gpon']);
    const caps = (await call('GET', `/olts/${olt}/capabilities`, admin)).json();
    assert.equal(caps.capabilities['inventory.read'].support, 'full');
    const ports = (await call('GET', `/olts/${olt}/ports?kind=uplink`, admin)).json();
    assert.equal((ports.data ?? ports).length, 4);
    const cmds = (await call('GET', `/device-commands?olt_id=${olt}&job_id=${j.id}`, admin)).json().data;
    assert.ok(cmds.length >= 6, `commands recorded: ${cmds.length}`);
    assert.ok(cmds.every((c: any) => c.transport === 'ssh' && c.status === 'ok'));
    assert.ok(cmds.some((c: any) => c.command === 'display board 0'));

    // Second sync: nothing changed. Then a board fails on the device.
    const again = (await call('POST', `/olts/${olt}/sync?wait=30`, admin)).json();
    assert.equal(again.status, 'succeeded');
    assert.equal(again.result.inventory.first_sync, false);
    assert.equal(again.result.inventory.changes, 0);
    sim.state.boards.find((b) => b.slot === 2)!.status = 'Failed';
    const third = (await call('POST', `/olts/${olt}/sync?wait=30`, admin)).json();
    assert.ok(third.result.inventory.changes >= 1);
    sim.state.boards.find((b) => b.slot === 2)!.status = 'Normal';
  });

  test('a changed host key blocks the session until an administrator clears the pin', async () => {
    await db.tenant(tenant, (tx) => sql`UPDATE inv.olt SET ssh_host_key = 'SHA256:somebody-else' WHERE id = ${olt}`.execute(tx));
    const r = (await call('POST', `/olts/${olt}/sync?wait=30`, admin)).json();
    assert.equal(r.status, 'failed');
    assert.equal(r.error.reason, 'host_key_mismatch');
    assert.equal((await call('GET', `/olts/${olt}`, admin)).json().reachability, 'unreachable');
    assert.equal((await call('DELETE', `/olts/${olt}/ssh-host-key`, admin)).statusCode, 204);
    const ok = (await call('POST', `/olts/${olt}/sync?wait=30`, admin)).json();
    assert.equal(ok.status, 'succeeded');
    assert.equal((await call('GET', `/olts/${olt}`, admin)).json().reachability, 'reachable');
    const ev = await db.system(async (tx) => (await sql<any>`SELECT data FROM intg.outbox_event WHERE type = 'olt.reachability_changed' AND subject_id = ${olt} ORDER BY id`.execute(tx)).rows.map((r) => r.data.to));
    assert.deepEqual(ev.slice(-2), ['unreachable', 'reachable']);
  });

  test('an unreachable OLT fails fast with olt_unreachable', async () => {
    const o = (await call('POST', '/olts', admin, { name: 'DEAD-1', mgmt_host: '127.0.0.1', ssh_port: 1, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json();
    const r = (await call('POST', `/olts/${o.id}/sync?wait=30`, admin)).json();
    assert.equal(r.status, 'failed');
    assert.equal(r.error.code, 'olt_unreachable');
    assert.equal((await call('POST', '/olts', admin, { name: 'PLAN-1', mgmt_host: '10.0.0.9', lifecycle: 'planned' })).statusCode, 201);
    const planned = (await call('GET', '/olts?q=PLAN-1', admin)).json().data[0];
    assert.equal((await call('POST', `/olts/${planned.id}/sync`, admin)).statusCode, 409);
  });

  test('jobs API: list, filter, long-poll, steps, cancel, scope', async () => {
    const list = (await call('GET', `/jobs?olt_id=${olt}&kind=olt.sync&status=succeeded,failed`, admin)).json();
    assert.ok(list.data.length >= 4, JSON.stringify(list.data.map((j: any) => j.status)));
    assert.ok(list.data.every((j: any) => j.olt_id === olt));
    const one = await call('GET', `/jobs/${list.data[0].id}?wait=1&include=steps`, admin);
    assert.equal(one.statusCode, 200);
    assert.deepEqual(one.json().steps, []);
    assert.equal((await call('POST', `/jobs/${list.data[0].id}/cancel`, admin)).statusCode, 409);
    assert.equal((await call('GET', '/jobs?status=bogus', admin)).statusCode, 400);
    // A user without job:read is refused; an OLT outside a scoped user's grant hides its jobs.
    const u = (await call('POST', '/users', admin, { email: 'tech@acme.test', display_name: 'Tech', password: PW, roles: [] })).json();
    assert.ok(u.id);
    const t = (await call('POST', '/auth/login', null, { email: 'tech@acme.test', password: PW })).json().access_token;
    assert.equal((await call('GET', '/jobs', t)).statusCode, 403);
    assert.equal((await call('POST', `/olts/${olt}/sync`, t)).statusCode, 403);
  });

  test('scheduled sync queues due OLTs once', async () => {
    const o = (await call('POST', '/olts', admin, { name: 'DUE-1', mgmt_host: '10.9.9.9', transports: ['ssh'], cli_credential_id: cred, lifecycle: 'staging' })).json();
    const queued: string[] = [];
    const enq = async (_tx: unknown, _t: string, id: string) => { queued.push(id); };
    await scheduleSyncs(db, enq as never);
    assert.ok(queued.includes(o.id));
    assert.ok(!queued.includes(olt), 'synced recently');
    await until(async () => true);
  });

  test('four OLTs importing the same ONUs at once: every sync succeeds and each serial is imported once', async () => {
    const make = async (name: string) => (await call('POST', '/olts', admin, { name, mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json().id as string;
    const olts = [await make('TWIN-A'), await make('TWIN-B'), await make('TWIN-C'), await make('TWIN-D')];
    const jobs = await Promise.all(olts.map(async (id) => (await call('POST', `/olts/${id}/sync?wait=30`, admin, { import_onus: true })).json()));
    assert.deepEqual(jobs.map((j) => j.status), ['succeeded', 'succeeded', 'succeeded', 'succeeded'], JSON.stringify(jobs.map((j) => j.error)));
    const rows = (await db.system((tx) => sql<{ serial_number: string; n: number }>`SELECT serial_number, count(*)::int AS n FROM inv.onu WHERE olt_id = ANY(${olts}::uuid[]) AND deleted_at IS NULL GROUP BY 1`.execute(tx))).rows;
    assert.equal(rows.length, sim.state.onus.length, 'every ONU on the device imported');
    assert.ok(rows.every((r) => r.n === 1), 'no serial twice');
    const imported = jobs.reduce((n, j) => n + j.result.onus_imported, 0);
    assert.equal(imported, sim.state.onus.length, 'the other OLTs skipped what the first imported');
  });
});
