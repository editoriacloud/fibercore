/** Module 4 (inventory): sites, credentials, OLTs, scopes, reconciliation, ONUs, models. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule, applyInventorySnapshot, openCredential, setOnuOperState, matchModel, deviceHostProblem, type InventorySnapshot } from '../src/modules/inventory/index.ts';
import { globToRegExp } from '../src/modules/inventory/models.ts';
import { needsDb, openDb, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, setupAdmin, otherTenant, MASTER, PW } from './helpers/app.ts';

let db: Database;
let app: FastifyInstance;
const { call, tokenOf } = client(() => app);

test('device host guard', () => {
  for (const h of ['10.0.0.1', '192.168.1.10', 'olt-1.core.example.net', '2001:db8::1', '100.64.0.5']) assert.equal(deviceHostProblem(h), null, h);
  for (const h of ['127.0.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'localhost', 'metadata.google.internal', '224.0.0.1', 'bad host', 'a..b']) assert.ok(deviceHostProblem(h), h);
  process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
  assert.equal(deviceHostProblem('127.0.0.1'), null);
  delete process.env.FC_DEVICE_HOST_ALLOW;
});

test('model patterns are globs, safe and case-insensitive', () => {
  assert.ok(globToRegExp('HG8245H*').test('hg8245h5'));
  assert.ok(!globToRegExp('HG8245H').test('HG8245H5'));
  assert.ok(globToRegExp('F6?0').test('F660'));
  assert.ok(!globToRegExp('(a+)+').test('aaaa'), 'regex syntax is literal');
});

describe('inventory', needsDb, () => {
  let admin = '';
  let tenant = '';
  let siteA = '';
  let siteB = '';
  let sshCred = '';
  let snmpCred = '';
  let olt = '';
  before(async () => {
    await resetDatabase();
    db = openDb();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule]);
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
  });
  after(async () => { await app?.close(); await db?.close(); });

  const events = (type: string) => db.system(async (tx) => (await sql<{ subject_id: string; data: any }>`SELECT subject_id, data FROM intg.outbox_event WHERE type = ${type} ORDER BY id`.execute(tx)).rows);
  const auditOf = (action: string) => db.system(async (tx) => (await sql<any>`SELECT * FROM audit.entry WHERE action = ${action} AND outcome = 'success' ORDER BY occurred_at, id`.execute(tx)).rows);

  test('regions and sites', async () => {
    const east = (await call('POST', '/regions', admin, { code: 'EAST', name: 'East' })).json();
    const nai = (await call('POST', '/regions', admin, { code: 'NBO', name: 'Nairobi', parent_id: east.id })).json();
    const loop = await call('PATCH', `/regions/${east.id}`, admin, { parent_id: nai.id });
    assert.equal(loop.statusCode, 400);
    const a = await call('POST', '/sites', admin, { code: 'CO-1', name: 'Central Office 1', region_id: nai.id, lat: -1.2921, lng: 36.8219, tags: ['core'] });
    assert.equal(a.statusCode, 201, a.body);
    siteA = a.json().id;
    assert.equal(a.json().lat, -1.2921);
    siteB = (await call('POST', '/sites', admin, { code: 'POP-2', name: 'POP 2', kind: 'pop' })).json().id;
    assert.equal((await call('POST', '/sites', admin, { code: 'CO-1', name: 'dup' })).statusCode, 409);
    assert.equal((await call('POST', '/sites', admin, { code: 'X', name: 'x', lat: 1 })).statusCode, 400, 'lat without lng');
    const list = (await call('GET', '/sites?q=central', admin)).json().data;
    assert.deepEqual(list.map((s: any) => s.code), ['CO-1']);
    const cur = await call('GET', `/sites/${siteA}`, admin);
    const stale = await call('PATCH', `/sites/${siteA}`, admin, { name: 'x' }, { 'if-match': '"99"' });
    assert.equal(stale.statusCode, 412);
    const upd = await call('PATCH', `/sites/${siteA}`, admin, { address: 'Moi Ave 1' }, { 'if-match': cur.headers.etag });
    assert.equal(upd.statusCode, 200);
    const [e] = await auditOf('site.update');
    assert.deepEqual(e.changes, { address: [null, 'Moi Ave 1'] });
    assert.equal((await call('DELETE', `/regions/${east.id}`, admin)).statusCode, 409, 'has a sub-region');
  });

  test('credential sets: validated, sealed, never returned', async () => {
    const bad = await call('POST', '/credential-sets', admin, { name: 'v3', kind: 'snmp_v3', params: { username: 'nms', security_level: 'authPriv' }, secret: { auth_key: 'authkey123' } });
    assert.equal(bad.statusCode, 400);
    assert.deepEqual(bad.json().errors.map((e: any) => e.path).sort(), ['/params/auth_protocol', '/params/priv_protocol', '/secret/priv_key']);
    const r = await call('POST', '/credential-sets', admin, { name: 'core-ssh', kind: 'ssh', params: { username: 'fibercore' }, secret: { password: 'S3cret-OLT-pass', enable_password: 'En4ble!' } });
    assert.equal(r.statusCode, 201, r.body);
    sshCred = r.json().id;
    assert.deepEqual(r.json().secret_fields, ['enable_password', 'password']);
    assert.ok(!r.body.includes('S3cret-OLT-pass') && !r.body.includes('En4ble!'));
    const raw = await db.system(async (tx) => (await sql<{ b: Buffer }>`SELECT secret_enc AS b FROM inv.credential_set WHERE id = ${sshCred}`.execute(tx)).rows[0]!.b);
    assert.ok(!raw.toString().includes('S3cret'), 'stored sealed');
    const opened = await db.tenant(tenant, (tx) => openCredential(tx, MASTER, sshCred));
    assert.deepEqual(opened.secret, { password: 'S3cret-OLT-pass', enable_password: 'En4ble!' });
    snmpCred = (await call('POST', '/credential-sets', admin, { name: 'core-snmp', kind: 'snmp_v2c', secret: { read_community: 'n0t-public' } })).json().id;
    // The sealed blob is bound to its row: copied to another row it does not open.
    await db.system((tx) => sql`UPDATE inv.credential_set SET secret_enc = ${raw} WHERE id = ${snmpCred}`.execute(tx));
    await assert.rejects(db.tenant(tenant, (tx) => openCredential(tx, MASTER, snmpCred)));
    const rot = await call('PATCH', `/credential-sets/${snmpCred}`, admin, { secret: { read_community: 'n0t-public-2' } });
    assert.equal(rot.statusCode, 200, rot.body);
    assert.ok(rot.json().rotated_at);
    assert.equal((await db.tenant(tenant, (tx) => openCredential(tx, MASTER, snmpCred))).secret.read_community, 'n0t-public-2');
    const [a] = await auditOf('credential_set.update');
    assert.deepEqual(a.changes, { secret: '[redacted]' });
    assert.ok(!JSON.stringify(await auditOf('credential_set.create')).includes('S3cret'));
  });

  test('OLTs: validation, create, update, events and audit', async () => {
    const wrong = await call('POST', '/olts', admin, { name: 'OLT-1', mgmt_host: '10.10.0.2', site_id: siteA, cli_credential_id: snmpCred });
    assert.equal(wrong.statusCode, 400); assert.equal(wrong.json().errors[0].code, 'wrong_kind');
    const meta = await call('POST', '/olts', admin, { name: 'OLT-1', mgmt_host: '169.254.169.254' });
    assert.equal(meta.statusCode, 400); assert.equal(meta.json().errors[0].code, 'host_not_allowed');
    const r = await call('POST', '/olts', admin, { name: 'OLT-1', mgmt_host: '10.10.0.2', site_id: siteA, vendor: 'huawei', cli_credential_id: sshCred, snmp_credential_id: snmpCred, lifecycle: 'staging', tags: ['core'] });
    assert.equal(r.statusCode, 201, r.body);
    olt = r.json().id;
    assert.equal(r.json().site.code, 'CO-1'); assert.equal(r.json().onu_count, 0); assert.deepEqual(r.json().transports, ['ssh', 'snmp']);
    assert.equal((await call('POST', '/olts', admin, { name: 'OLT-1', mgmt_host: '10.10.0.3' })).statusCode, 409);
    const upd = await call('PATCH', `/olts/${olt}`, admin, { lifecycle: 'active', ssh_port: 2222 }, { 'if-match': r.headers.etag });
    assert.equal(upd.statusCode, 200, upd.body);
    assert.deepEqual((await events('olt.lifecycle_changed')).map((e) => e.data), [{ from: 'staging', to: 'active' }]);
    assert.equal((await events('olt.created')).length, 1);
    const [a] = await auditOf('olt.update');
    assert.deepEqual(a.changes, { lifecycle: ['staging', 'active'], ssh_port: [22, 2222] });
    assert.equal((await auditOf('olt.create')).length, 1, 'recorded once, inside the transaction');
    assert.equal((await call('DELETE', `/credential-sets/${sshCred}`, admin)).statusCode, 409, 'in use');
    const list = (await call('GET', `/olts?site_id=${siteA}&q=OLT`, admin)).json().data;
    assert.deepEqual(list.map((o: any) => o.id), [olt]);
    const del = await call('DELETE', `/sites/${siteA}`, admin);
    assert.equal(del.statusCode, 409);
  });

  test('site and OLT scopes: out of scope is invisible (404) and read-only', async () => {
    const oltB = (await call('POST', '/olts', admin, { name: 'OLT-B', mgmt_host: '10.20.0.2', site_id: siteB })).json().id;
    const u = await call('POST', '/users', admin, { email: 'eng@acme.test', display_name: 'Eng', password: PW, must_change_password: false, roles: [{ role_key: 'network_engineer', scope_type: 'site', scope_id: siteA }] });
    assert.equal(u.statusCode, 201, u.body);
    const eng = await tokenOf('eng@acme.test');
    assert.deepEqual((await call('GET', '/olts', eng)).json().data.map((o: any) => o.name), ['OLT-1']);
    assert.equal((await call('GET', `/olts/${oltB}`, eng)).statusCode, 404);
    assert.deepEqual((await call('GET', '/sites', eng)).json().data.map((s: any) => s.code), ['CO-1']);
    assert.equal((await call('POST', '/olts', eng, { name: 'X', mgmt_host: '10.20.0.9', site_id: siteB })).statusCode, 403);
    const mine = await call('POST', '/olts', eng, { name: 'OLT-A2', mgmt_host: '10.10.0.9', site_id: siteA });
    assert.equal(mine.statusCode, 201, mine.body);
    assert.equal((await call('PATCH', `/olts/${mine.json().id}`, eng, { site_id: siteB })).statusCode, 403, 'cannot move it out of scope');
    assert.equal((await call('POST', '/credential-sets', eng, { name: 'x', kind: 'snmp_v2c', secret: { read_community: 'x' } })).statusCode, 403, 'credential sets are tenant-wide');
    assert.equal((await call('DELETE', `/olts/${mine.json().id}`, admin)).statusCode, 204);
    assert.equal((await call('GET', `/olts/${mine.json().id}`, admin)).statusCode, 404);
    assert.equal((await call('POST', '/olts', admin, { name: 'OLT-A2', mgmt_host: '10.10.0.9', site_id: siteA })).statusCode, 201, 'name free again');
  });

  const snap1: InventorySnapshot = {
    olt: { vendor: 'huawei', model: 'MA5800-X7', firmware_version: 'V100R021', serial_number: '2102351234' },
    boards: [
      { slot: 0, kind: 'pon', board_type: 'H901GPHF', status: 'normal', serial_number: 'B0' },
      { slot: 1, kind: 'pon', board_type: 'H901GPHF', status: 'normal', serial_number: 'B1' },
      { slot: 8, kind: 'control', board_type: 'H901MPLA', status: 'normal', serial_number: 'C8' },
    ],
    ports: [
      { kind: 'pon', technology: 'gpon', slot: 0, port: 0, name: '0/0/0', max_onus: 128, sfp: { vendor: 'Huawei', serial_number: 'S00', module_type: 'GPON C+' } },
      { kind: 'pon', technology: 'gpon', slot: 0, port: 1, name: '0/0/1', max_onus: 128, sfp: { vendor: 'Huawei', serial_number: 'S01', module_type: 'GPON C+' } },
      { kind: 'pon', technology: 'gpon', slot: 1, port: 0, name: '0/1/0', max_onus: 128, sfp: null },
      { kind: 'uplink', technology: 'ethernet', slot: 8, port: 0, name: '0/8/0', speed_mbps: 10000 },
    ],
  };

  test('inventory reconciliation: first sync discovers, later syncs record differences', async () => {
    const r1 = await db.tenant(tenant, (tx) => applyInventorySnapshot(tx, tenant, olt, snap1));
    assert.equal(r1.first_sync, true); assert.equal(r1.changes.length, 0); assert.equal(r1.sfps, 2);
    const o = (await call('GET', `/olts/${olt}`, admin)).json();
    assert.equal(o.model, 'MA5800-X7'); assert.deepEqual(o.pon_technologies, ['gpon']); assert.equal(o.pon_port_count, 3); assert.ok(o.last_inventory_sync_at);
    assert.equal((await db.tenant(tenant, (tx) => applyInventorySnapshot(tx, tenant, olt, snap1))).changes.length, 0, 'unchanged snapshot, no changes');

    const snap2: InventorySnapshot = structuredClone(snap1);
    snap2.boards[1] = { slot: 1, kind: 'pon', board_type: 'H902GPHF', status: 'normal', serial_number: 'B1-NEW' }; // board swapped
    snap2.boards[0]!.status = 'fault';
    snap2.ports[1]!.sfp = { vendor: 'Huawei', serial_number: 'S01-NEW', module_type: 'GPON C++' }; // SFP swapped
    snap2.ports[0]!.sfp = null; // SFP pulled
    snap2.ports.splice(2, 1); // port gone
    snap2.ports.push({ kind: 'uplink', technology: 'ethernet', slot: 8, port: 1, name: '0/8/1', speed_mbps: 10000 }); // new port
    const r2 = await db.tenant(tenant, (tx) => applyInventorySnapshot(tx, tenant, olt, snap2));
    const summary = r2.changes.map((c) => `${c.kind}:${c.change}:${c.position}`).sort();
    assert.deepEqual(summary, ['board:replaced:0/0/1', 'board:updated:0/0/0', 'port:added:uplink:0/0/8/1', 'port:removed:pon:0/0/1/0', 'sfp:removed:pon:0/0/0/0', 'sfp:replaced:pon:0/0/0/1'].sort());
    const changed = await events('olt.inventory_changed');
    assert.equal(changed.length, 1); assert.equal(changed[0]!.data.changes.length, 6);
    const ports = (await call('GET', `/olts/${olt}/ports`, admin)).json().data;
    assert.deepEqual(ports.map((p: any) => p.name), ['0/0/0', '0/0/1', '0/8/0', '0/8/1']);
    assert.equal(ports[1].sfp.serial_number, 'S01-NEW'); assert.equal(ports[0].sfp, null);
    const boards = (await call('GET', `/olts/${olt}/boards?include_removed=true`, admin)).json().data;
    assert.equal(boards.length, 4); assert.equal(boards.filter((b: any) => b.removed_at).length, 1);
    const hist = (await call('GET', `/olts/${olt}/asset-history`, admin)).json().data.map((h: any) => `${h.asset_type}:${h.event}`);
    assert.equal(hist.filter((h: string) => h.endsWith(':discovered')).length, 5, '3 boards + 2 SFPs discovered on the first sync');
    for (const h of ['olt_board:replaced', 'olt_board:installed', 'sfp_module:replaced', 'sfp_module:installed', 'sfp_module:removed']) assert.ok(hist.includes(h), h);
  });

  let onuA = '';
  test('ONUs: list, filter, describe; state changes with history and events', async () => {
    const port0 = (await call('GET', `/olts/${olt}/ports?kind=pon`, admin)).json().data[0].id;
    const model = await db.tenant(tenant, (tx) => matchModel(tx, 'HWTC1A2B3C4D', 'HG8245H'));
    assert.equal(model?.model, 'HG8245H');
    const ids = await db.tenant(tenant, async (tx) => {
      const out: string[] = [];
      for (const [i, sn] of ['HWTC1A2B3C4D', 'HWTC00000001', 'ZTEG00000002'].entries()) {
        out.push((await sql<{ id: string }>`INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number, model_id, oper_state, provisioning_status, description)
          VALUES (${tenant}, ${olt}, ${port0}, ${i}, ${sn}, ${i === 0 ? model!.id : null}, ${i === 2 ? 'offline' : 'online'}, 'provisioned', ${`Customer ${i}`}) RETURNING id`.execute(tx)).rows[0]!.id);
      }
      return out;
    });
    onuA = ids[0]!;
    const all = (await call('GET', '/onus', admin)).json().data;
    assert.equal(all.length, 3);
    assert.equal(all[0].model.model, 'HG8245H'); assert.equal(all[0].pon_port_name, '0/0/0'); assert.equal(all[0].olt_name, 'OLT-1');
    assert.equal((await call('GET', '/onus?oper_state=offline,los', admin)).json().data.length, 1);
    assert.equal((await call('GET', '/onus?q=customer%201', admin)).json().data[0].serial_number, 'HWTC00000001');
    assert.equal((await call('GET', '/onus?serial_number=hwtc1a2b3c4d', admin)).json().data[0].id, onuA);
    assert.equal((await call('GET', '/onus?oper_state=bogus', admin)).statusCode, 400);
    const p = await call('PATCH', `/onus/${onuA}`, admin, { external_ref: 'CUST-0001', address: 'Kilimani, Nairobi' });
    assert.equal(p.statusCode, 200, p.body);
    assert.equal((await call('PATCH', `/onus/${ids[1]}`, admin, { external_ref: 'CUST-0001' })).statusCode, 409);
    assert.equal((await call('GET', '/onus?external_ref=CUST-0001', admin)).json().data[0].id, onuA);
    assert.equal((await call('DELETE', `/olts/${olt}`, admin)).statusCode, 409, 'OLT with ONUs');

    const t0 = new Date();
    assert.equal(await db.tenant(tenant, (tx) => setOnuOperState(tx, { onuId: onuA, state: 'los', cause: 'fibre cut', source: 'trap', at: t0 })), true);
    assert.equal(await db.tenant(tenant, (tx) => setOnuOperState(tx, { onuId: onuA, state: 'los', source: 'poll' })), false, 'same state');
    assert.equal(await db.tenant(tenant, (tx) => setOnuOperState(tx, { onuId: onuA, state: 'online', source: 'poll', at: new Date(t0.getTime() - 60_000) })), false, 'older observation ignored');
    assert.equal(await db.tenant(tenant, (tx) => setOnuOperState(tx, { onuId: onuA, state: 'online', source: 'poll', at: new Date(t0.getTime() + 1000) })), true);
    const onu = (await call('GET', `/onus/${onuA}`, admin)).json();
    assert.equal(onu.oper_state, 'online'); assert.equal(onu.last_down_cause, 'fibre cut'); assert.ok(onu.last_offline_at && onu.last_online_at);
    const h = (await call('GET', `/onus/${onuA}/state-history`, admin)).json().data;
    assert.deepEqual(h.map((x: any) => `${x.from_state}>${x.to_state}:${x.source}`), ['los>online:poll', 'online>los:trap']);
    assert.deepEqual((await events('onu.state_changed')).map((e) => `${e.data.from}>${e.data.to}`), ['online>los', 'los>online']);
  });

  test('ONU model catalogue: built-ins read-only, tenant models win', async () => {
    const models = (await call('GET', '/onu-models', admin)).json().data;
    assert.ok(models.length >= 18 && models.every((m: any) => m.is_builtin));
    const hg = models.find((m: any) => m.model === 'HG8245H');
    assert.equal(hg.onu_count, 1);
    assert.equal((await call('PATCH', `/onu-models/${hg.id}`, admin, { eth_ports: 2 })).statusCode, 409);
    assert.equal((await call('POST', '/onu-models', admin, { vendor: 'huawei', model: 'Bad', device_type: 'hgu', equipment_id_patterns: ['(a+)+$'] })).statusCode, 400, 'only glob characters');
    const mine = await call('POST', '/onu-models', admin, { vendor: 'huawei', model: 'HG8245H (ISP firmware)', device_type: 'hgu', equipment_id_patterns: ['HG8245H'], eth_ports: 4 });
    assert.equal(mine.statusCode, 201, mine.body);
    assert.equal((await db.tenant(tenant, (tx) => matchModel(tx, 'HWTC1A2B3C4D', 'HG8245H')))?.id, mine.json().id);
    assert.deepEqual((await call('GET', '/onu-models?equipment_id=HG8245H', admin)).json().data.map((m: any) => m.model).sort(), ['HG8245H', 'HG8245H (ISP firmware)']);
  });

  test('tenant isolation', async () => {
    const g = await otherTenant(db, 'globex');
    const t = await tokenOf(g.email);
    assert.equal((await call('GET', `/olts/${olt}`, t)).statusCode, 404);
    assert.equal((await call('GET', `/sites/${siteA}`, t)).statusCode, 404);
    assert.equal((await call('GET', `/onus/${onuA}`, t)).statusCode, 404);
    assert.equal((await call('GET', `/credential-sets/${sshCred}`, t)).statusCode, 404);
    assert.deepEqual((await call('GET', '/olts', t)).json().data, []);
    const s = await call('POST', '/sites', t, { code: 'CO-1', name: 'Same code, other tenant' });
    assert.equal(s.statusCode, 201, 'codes are unique per tenant');
    assert.equal((await call('POST', '/olts', t, { name: 'X', mgmt_host: '10.0.0.1', cli_credential_id: sshCred })).statusCode, 400, "another tenant's credential set does not exist here");
  });
});
