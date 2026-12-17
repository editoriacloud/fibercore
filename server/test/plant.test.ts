/** Phase 10 step 2: stock (technicians, warehouses, items, the movement ledger, linking by serial) and the physical plant (ODF ports, splices, fibre trace, SFP modules). */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { JobRunner, type JobHandler } from '../src/platform/jobs.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule, linkStockBySerial } from '../src/modules/inventory/index.ts';
import { jobsModule } from '../src/modules/jobs/index.ts';
import { driversModule } from '../src/modules/drivers/index.ts';
import { odnModule } from '../src/modules/odn/index.ts';
import { startSimulator, type SimServer } from '../src/modules/drivers/simulator-server.ts';
import { needsDb, openDb, quietLog, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, PW, setupAdmin } from './helpers/app.ts';

describe('stock and physical plant', needsDb, () => {
  let sim: SimServer;
  let db: Database;
  let app: FastifyInstance;
  let runner: JobRunner;
  const { call, tokenOf } = client(() => app);
  let admin = '', tenant = '', olt = '', wh1 = '', wh2 = '', tech = '';

  before(async () => {
    process.env.FC_DEVICE_HOST_ALLOW = '127.0.0.1';
    sim = await startSimulator({});
    await resetDatabase();
    db = openDb();
    const jobs = new Map<string, JobHandler>();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, jobsModule, driversModule, odnModule], jobs);
    runner = new JobRunner(db, quietLog, { nodeId: 'test-node', pollMs: 50, concurrency: 2 });
    for (const [k, h] of jobs) runner.register(k, h);
    runner.start();
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
  });
  after(async () => { await runner?.stop(2000); await app?.close(); await db?.close(); await sim?.close(); delete process.env.FC_DEVICE_HOST_ALLOW; });

  test('warehouses and technicians', async () => {
    wh1 = (await call('POST', '/warehouses', admin, { name: 'Central store' })).json().id;
    wh2 = (await call('POST', '/warehouses', admin, { name: 'Van 7' })).json().id;
    assert.equal((await call('POST', '/warehouses', admin, { name: 'Van 7' })).statusCode, 409);
    tech = (await call('POST', '/technicians', admin, { name: 'Amina W.', phone: '+254700000001' })).json().id;
    const list = (await call('GET', '/warehouses?limit=1', admin)).json();
    assert.equal(list.data[0].name, 'Central store');
    assert.equal((await call('GET', `/warehouses?cursor=${list.page.next_cursor}`, admin)).json().data[0].name, 'Van 7');
    assert.deepEqual((await call('GET', `/warehouses/${wh1}`, admin)).json().stock, { items: 0, serialised: 0, quantity: 0 });
    assert.equal((await call('GET', '/technicians?q=amina', admin)).json().data[0].items_held, 0);
  });

  test('receive, transfer, issue, install, return, RMA and scrap follow the ledger rules', async () => {
    const r = await call('POST', '/stock-movements', admin, { type: 'receive', warehouse_id: wh1, reference: 'DN-1001', items: [
      { item_type: 'onu', sku: 'HG8546M', serial_number: '48575443A1B2C3D4' },
      { item_type: 'onu', sku: 'HG8546M', serial_number: 'hwtc-00000099' },
      { item_type: 'sfp', sku: 'GPON-C+', serial_number: 'sfp-0001' },
      { item_type: 'connector', sku: 'SC-APC', quantity: 100 },
    ] });
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().data.length, 4);
    assert.deepEqual(r.json().data.map((m: any) => m.serial_number), ['HWTCA1B2C3D4', 'HWTC00000099', 'SFP-0001', null], 'GPON serials in vendor form');
    // Receiving the same quantity SKU again merges; a known serial is refused; a bad GPON serial is refused.
    await call('POST', '/stock-movements', admin, { type: 'receive', warehouse_id: wh1, items: [{ item_type: 'connector', sku: 'SC-APC', quantity: 20 }] });
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'receive', warehouse_id: wh1, items: [{ item_type: 'onu', sku: 'X', serial_number: 'HWTCA1B2C3D4' }] })).statusCode, 409);
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'receive', warehouse_id: wh1, items: [{ item_type: 'onu', sku: 'X', serial_number: 'nope' }] })).statusCode, 400);
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'receive', warehouse_id: wh1, items: [{ item_type: 'other', sku: 'X' }] })).statusCode, 400, 'serial or quantity');
    const items = (await call('GET', `/stock-items?warehouse_id=${wh1}`, admin)).json().data;
    const conn = items.find((i: any) => i.sku === 'SC-APC');
    assert.equal(conn.quantity, 120);
    const onu2 = items.find((i: any) => i.serial_number === 'HWTC00000099');

    // Part of the connectors go to the van and to the technician; the van row is a new row, the technician's merges.
    const t1 = (await call('POST', '/stock-movements', admin, { type: 'transfer', stock_item_id: conn.id, quantity: 30, warehouse_id: wh2 })).json().data[0];
    assert.equal(t1.to_warehouse_name, 'Van 7');
    const vanRow = t1.to_stock_item_id;
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'issue', stock_item_id: conn.id, quantity: 500, technician_id: tech })).statusCode, 409, 'more than available');
    await call('POST', '/stock-movements', admin, { type: 'issue', stock_item_id: conn.id, quantity: 10, technician_id: tech });
    const iss = (await call('POST', '/stock-movements', admin, { type: 'issue', stock_item_id: conn.id, quantity: 5, technician_id: tech })).json().data[0];
    const techRow = (await call('GET', `/stock-items/${iss.to_stock_item_id}`, admin)).json();
    assert.deepEqual([techRow.status, techRow.quantity, techRow.technician_name], ['issued', 15, 'Amina W.']);
    assert.equal((await call('GET', `/stock-items/${conn.id}`, admin)).json().quantity, 75);
    assert.equal((await call('GET', `/stock-items/${vanRow}`, admin)).json().quantity, 30);
    // The technician uses 4 and returns the rest; RMA is for serialised items only.
    await call('POST', '/stock-movements', admin, { type: 'install', stock_item_id: techRow.id, quantity: 4 });
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'rma', stock_item_id: techRow.id })).statusCode, 409);
    await call('POST', '/stock-movements', admin, { type: 'return', stock_item_id: techRow.id, warehouse_id: wh1 });
    assert.equal((await call('GET', `/stock-items/${conn.id}`, admin)).json().quantity, 86);
    assert.equal((await call('GET', `/stock-items?technician_id=${tech}`, admin)).json().data.length, 0, 'empty rows are hidden');
    assert.equal((await call('GET', `/stock-items?technician_id=${tech}&include_empty=true`, admin)).json().data.length, 1);

    // A serialised ONU: issue, the wrong moves, RMA, return, scrap; then nothing more.
    const mv = (b: object) => call('POST', '/stock-movements', admin, { stock_item_id: onu2.id, ...b });
    assert.equal((await mv({ type: 'return', warehouse_id: wh1 })).statusCode, 409, 'not issued');
    assert.equal((await mv({ type: 'transfer', warehouse_id: wh1 })).statusCode, 409, 'already there');
    assert.equal((await mv({ type: 'issue' })).statusCode, 400, 'technician needed');
    assert.equal((await mv({ type: 'issue', technician_id: tech, quantity: 2 })).statusCode, 400);
    assert.equal((await mv({ type: 'issue', technician_id: tech })).statusCode, 201);
    assert.equal((await call('PATCH', `/technicians/${tech}`, admin, { active: false })).statusCode, 409, 'holds stock');
    assert.equal((await mv({ type: 'rma', reference: 'RMA-77', note: 'No light' })).statusCode, 201);
    assert.equal((await mv({ type: 'return', warehouse_id: wh2 })).statusCode, 201);
    assert.equal((await mv({ type: 'scrap' })).statusCode, 201);
    assert.equal((await mv({ type: 'issue', technician_id: tech })).statusCode, 409);
    const hist = (await call('GET', `/stock-items/${onu2.id}`, admin)).json();
    assert.deepEqual(hist.movements.map((m: any) => m.type), ['scrap', 'return', 'rma', 'issue', 'receive']);
    assert.equal(hist.movements[2].reference, 'RMA-77');
    assert.equal(hist.movements[0].actor_type, 'user');
    // A scrapped serial can be received again (a refurbished unit).
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'receive', warehouse_id: wh1, items: [{ item_type: 'onu', sku: 'HG8546M', serial_number: 'HWTC00000099' }] })).statusCode, 201);

    const moves = (await call('GET', `/stock-movements?technician_id=${tech}&limit=2`, admin)).json();
    assert.equal(moves.data.length, 2);
    assert.ok(moves.page.has_more);
    assert.equal((await call('GET', `/stock-movements?type=scrap`, admin)).json().data.length, 1);
    // The ledger is append-only.
    await assert.rejects(db.tenant(tenant, (tx) => sql`UPDATE inv.stock_movement SET note = 'x'`.execute(tx)));
    assert.equal((await call('DELETE', `/warehouses/${wh2}`, admin)).statusCode, 409, 'has history');
    assert.equal((await call('DELETE', `/technicians/${tech}`, admin)).statusCode, 409, 'has history');
    // Item details: SKU of a serialised item with If-Match; quantity rows keep their SKU.
    const etag = (await call('GET', `/stock-items/${onu2.id}`, admin)).headers.etag;
    assert.equal((await call('PATCH', `/stock-items/${onu2.id}`, admin, { notes: 'x' }, { 'if-match': 'W/"999"' })).statusCode, 412);
    assert.equal((await call('PATCH', `/stock-items/${onu2.id}`, admin, { notes: 'Scrapped: cracked case' }, { 'if-match': etag })).statusCode, 200);
    assert.equal((await call('PATCH', `/stock-items/${conn.id}`, admin, { sku: 'SC-UPC' })).statusCode, 409);
  });

  test('ONUs imported from the OLT link their stock item by serial; SFPs too', async () => {
    const cred = (await call('POST', '/credential-sets', admin, { name: 'sim', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } })).json().id;
    olt = (await call('POST', '/olts', admin, { name: 'SIM-P10', mgmt_host: '127.0.0.1', ssh_port: sim.sshPort, transports: ['ssh'], cli_credential_id: cred, lifecycle: 'active' })).json().id;
    const s = (await call('POST', `/olts/${olt}/sync?wait=30`, admin, { import_onus: true })).json();
    assert.ok(s.result.onus_imported > 0, JSON.stringify(s.result));
    const onu = (await call('GET', '/onus?q=HWTCA1B2C3D4', admin)).json().data[0];
    const item = (await call('GET', '/stock-items?q=HWTCA1B2C3D4', admin)).json().data[0];
    assert.deepEqual([item.status, item.installed_ref, item.warehouse_id, item.installed_on.serial_number], ['installed', onu.id, null, 'HWTCA1B2C3D4']);
    const last = (await call('GET', `/stock-items/${item.id}`, admin)).json().movements[0];
    assert.deepEqual([last.type, last.automatic, last.actor_type], ['install', true, 'system']);
    assert.equal((await call('GET', `/stock-items?installed_ref=${onu.id}`, admin)).json().data.length, 1);
    // A manual install on an ONU whose serial differs is refused.
    const spare = (await call('GET', '/stock-items?q=HWTC00000099&status=in_stock', admin)).json().data[0];
    assert.equal((await call('POST', '/stock-movements', admin, { type: 'install', stock_item_id: spare.id, onu_id: onu.id })).statusCode, 409);

    // SFP modules: what the OLT reports, linked to stock by serial.
    const port = (await call('GET', `/olts/${olt}/ports?kind=pon`, admin)).json().data[0];
    const sfp = await db.tenant(tenant, async (tx) => {
      await sql`UPDATE inv.sfp_module SET removed_at = now() WHERE olt_port_id = ${port.id} AND removed_at IS NULL`.execute(tx);
      const id = (await sql<{ id: string }>`INSERT INTO inv.sfp_module (tenant_id, olt_port_id, vendor, part_number, serial_number, module_type) VALUES (${tenant}, ${port.id}, 'Hisense', 'LTE3680M', 'SFP-0001', 'GPON C+') RETURNING id`.execute(tx)).rows[0]!.id;
      await linkStockBySerial(tx, tenant, 'sfp', 'sfp-0001', id, { type: 'system', id: null });
      return id;
    });
    const list = (await call('GET', `/sfp-modules?olt_id=${olt}`, admin)).json().data;
    const mine = list.find((m: any) => m.id === sfp);
    assert.equal(mine.port_name, port.name);
    assert.ok(mine.stock_item_id);
    assert.equal((await call('GET', `/stock-items/${mine.stock_item_id}`, admin)).json().installed_on.type, 'sfp_module');
    assert.equal((await call('GET', `/sfp-modules/${sfp}`, admin)).json().serial_number, 'SFP-0001');
  });

  test('ODF ports, splices and the fibre trace', async () => {
    const odf = (await call('POST', '/odn/nodes', admin, { kind: 'odf', code: 'ODF-CO1' })).json().id;
    const clo = (await call('POST', '/odn/nodes', admin, { kind: 'closure', code: 'CLO-7' })).json().id;
    const fat = (await call('POST', '/odn/nodes', admin, { kind: 'fat', code: 'FAT-12' })).json().id;
    const feeder = (await call('POST', '/odn/cables', admin, { code: 'F-1', cable_role: 'feeder', fiber_count: 12, length_m: 2000, a_node_id: odf, b_node_id: clo })).json();
    const dist = (await call('POST', '/odn/cables', admin, { code: 'D-1', cable_role: 'distribution', fiber_count: 12, length_m: 500, a_node_id: clo, b_node_id: fat })).json();
    const fibres = async (c: string) => (await call('GET', `/odn/cables/${c}`, admin)).json().fiber_list;
    const [f1, d3] = [(await fibres(feeder.id))[0], (await fibres(dist.id))[2]];

    // Ports go on panels, not in closures; numbers are unique per panel.
    assert.equal((await call('POST', '/odn/odf-ports', admin, { node_id: clo, count: 4 })).statusCode, 409);
    const ports = (await call('POST', '/odn/odf-ports', admin, { node_id: odf, panel: 'A', count: 24, connector: 'sc_apc' })).json().data;
    assert.equal(ports.length, 24);
    assert.equal((await call('POST', '/odn/odf-ports', admin, { node_id: odf, panel: 'A', count: 2, first_port_no: 24 })).statusCode, 409);
    const pon = (await call('GET', `/olts/${olt}/ports?kind=pon`, admin)).json().data[0];
    const p1 = await call('PATCH', `/odn/odf-ports/${ports[0].id}`, admin, { fiber_id: f1.id, olt_port_id: pon.id, label: 'PON 0/1/0' });
    assert.equal(p1.statusCode, 200, p1.body);
    assert.deepEqual([p1.json().status, p1.json().fiber.cable_code, p1.json().olt_port.name], ['used', 'F-1', pon.name]);
    assert.equal((await call('PATCH', `/odn/odf-ports/${ports[1].id}`, admin, { olt_port_id: pon.id })).statusCode, 409, 'one patch per OLT port');
    assert.equal((await call('PATCH', `/odn/odf-ports/${ports[1].id}`, admin, { fiber_id: f1.id })).statusCode, 409, 'fibre already terminated here');
    assert.equal((await call('PATCH', `/odn/odf-ports/${ports[1].id}`, admin, { fiber_id: d3.id })).statusCode, 409, 'cable does not end here');

    // Splice F-1/1 to D-1/3 in the closure; a fibre end splices once.
    assert.equal((await call('POST', '/odn/splices', admin, { node_id: odf, fiber_a_id: f1.id, fiber_b_id: d3.id })).statusCode, 409, 'terminated here / D-1 not here');
    const sp = await call('POST', '/odn/splices', admin, { node_id: clo, fiber_a_id: f1.id, fiber_b_id: d3.id, loss_db: 0.05, technician_id: tech, spliced_at: '2026-12-01T10:00:00Z' });
    assert.equal(sp.statusCode, 201, sp.body);
    assert.deepEqual([sp.json().fiber_a.fiber_no, sp.json().fiber_b.color, sp.json().technician_name], [1, 'green', 'Amina W.']);
    const d4 = (await fibres(dist.id))[3];
    assert.equal((await call('POST', '/odn/splices', admin, { node_id: clo, fiber_a_id: f1.id, fiber_b_id: d4.id })).statusCode, 409);
    assert.equal((await call('POST', '/odn/splices', admin, { node_id: clo, fiber_a_id: d4.id, fiber_b_id: d4.id })).statusCode, 400);
    assert.equal((await fibres(dist.id))[2].status, 'used');
    assert.equal((await call('GET', `/odn/splices?node_id=${clo}`, admin)).json().data.length, 1);
    assert.equal((await call('GET', `/odn/splices?cable_id=${feeder.id}`, admin)).json().data.length, 1);
    assert.equal((await call('GET', '/odn/splices', admin)).statusCode, 400);
    assert.equal((await call('PATCH', `/odn/splices/${sp.json().id}`, admin, { loss_db: 0.08 })).json().loss_db, 0.08);

    // The trace runs from the patched OLT port through the closure to the open end at the FAT.
    const tr = (await call('GET', `/odn/fibers/${d3.id}/trace`, admin)).json();
    assert.deepEqual(tr.path.map((s: any) => s.kind), ['odf_port', 'fiber', 'splice', 'fiber', 'end']);
    assert.equal(tr.path[0].port.olt_port.name, pon.name);
    assert.equal(tr.path[2].node_code, 'CLO-7');
    assert.deepEqual(tr.ends, ['odf_port', 'open']);
    assert.equal(tr.length_m, 2500);
    assert.equal(tr.estimated_loss_db, 1.46); // 2.5 km × 0.35 dB/km + 0.08 splice + one connector 0.5
    assert.equal(tr.splices, 1);

    // Scope: a planner limited to another site cannot splice here; a technician without stock:write cannot move stock.
    await call('POST', '/users', admin, { email: 'tech@acme.test', display_name: 'Tech', password: PW, must_change_password: false, roles: [{ role_key: 'field_technician' }] });
    const t = await tokenOf('tech@acme.test');
    const ts = await call('GET', '/stock-items', t);
    assert.equal(ts.statusCode, 200, ts.body);
    assert.equal((await call('POST', '/stock-movements', t, { type: 'scrap', stock_item_id: (await call('GET', '/stock-items?limit=1', admin)).json().data[0].id })).statusCode, 403);
    assert.equal((await call('DELETE', `/odn/splices/${sp.json().id}`, t)).statusCode, 204, 'odn:write');
    const site = (await call('POST', '/sites', admin, { code: 'S2', name: 'Other', kind: 'pop' })).json().id;
    await call('POST', '/users', admin, { email: 'scoped@acme.test', display_name: 'Scoped', password: PW, must_change_password: false, roles: [{ role_key: 'storekeeper', scope_type: 'site', scope_id: site }] });
    const sc = await tokenOf('scoped@acme.test');
    const denied = await call('GET', '/warehouses', sc);
    assert.equal(denied.statusCode, 403, 'stock is granted tenant-wide only');
    assert.match(denied.json().detail, /whole tenant/);
    // Deleting a port with a fibre keeps the fibre; deleting the cable removes its splices.
    assert.equal((await call('DELETE', `/odn/odf-ports/${ports[0].id}`, admin)).statusCode, 204);
    assert.equal((await call('GET', `/odn/odf-ports?node_id=${odf}`, admin)).json().data.length, 23);
  });
});
