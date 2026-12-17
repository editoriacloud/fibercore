/** Read path (FC-P10-007): prepared statements, shared report results, per-OLT counts. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import { needsDb, resetDatabase, openDb, createTenant } from './helpers/db.ts';
import { StatementNames } from '../src/platform/prepared.ts';
import { SharedResults } from '../src/platform/shared.ts';
import type { Database } from '../src/platform/db.ts';

test('a parameterised statement is prepared from its second run, up to the limit', () => {
  const n = new StatementNames(2);
  assert.equal(n.config('BEGIN', []), 'BEGIN', 'fixed text runs as it is');
  const first = n.config('SELECT $1', [1]);
  assert.equal(typeof first === 'object' && 'name' in first ? first.name : undefined, undefined, 'first sight: not prepared');
  const second = n.config('SELECT $1', [2]) as { name: string; values: unknown[] };
  assert.match(second.name, /^fc_[0-9a-f]{20}$/); assert.deepEqual(second.values, [2]);
  assert.equal((n.config('SELECT $1', [3]) as { name: string }).name, second.name, 'the same text keeps its name');
  for (const t of ['SELECT $1 + 1', 'SELECT $1 + 2']) { n.config(t, [1]); n.config(t, [1]); }
  assert.equal((n.config('SELECT $1 + 2', [1]) as { name?: string }).name, undefined, 'over the limit: runs unprepared');
  assert.deepEqual(n.stats, { prepared: 2, executions: 3, unprepared: 5 });
});

test('shared results: one load per key and window, failures not kept, bounded', async () => {
  const s = new SharedResults<number>(1000, 2);
  let loads = 0;
  const load = async () => { loads++; await new Promise((r) => setTimeout(r, 5)); return loads; };
  const [a, b] = await Promise.all([s.get('k', load, 0), s.get('k', load, 10)]);
  assert.equal(a, 1); assert.equal(b, 1); assert.equal(loads, 1, 'a request during the load shares it');
  assert.equal(await s.get('k', load, 999), 1);
  assert.equal(await s.get('k', load, 1000), 2, 'a new window loads again');
  await assert.rejects(s.get('bad', () => Promise.reject(new Error('x')), 0));
  assert.equal(await s.get('bad', async () => 7, 1), 7, 'a failure is not shared');
  await s.get('c', load, 1); await s.get('d', load, 1);
  assert.equal(s.size, 2);
  assert.equal(await new SharedResults<number>(0).get('k', async () => 9), 9, 'zero turns sharing off');
});

let db: Database; let T: string;
before(async () => { if (needsDb.skip) return; await resetDatabase(); db = openDb(1); T = await createTenant(db, 'read-path'); });
after(async () => { await db?.close(); });

test('repeated queries run as prepared statements on the connection', needsDb, async () => {
  for (let i = 0; i < 3; i++) await db.tenant(T, (tx) => sql`SELECT count(*) FROM inv.olt WHERE name = ${'x' + i}`.execute(tx));
  const r = await db.pool.query("SELECT count(*)::int AS n FROM pg_prepared_statements WHERE name LIKE 'fc\\_%'");
  assert.ok(r.rows[0].n >= 1, 'a named statement exists on the pooled connection');
  assert.ok(db.prepared!.stats.executions >= 2);
});

test('OLT counts follow ONU and PON-port inserts, deletes, soft deletes and moves', needsDb, async () => {
  const counts = () => db.system(async (tx) => (await sql<{ name: string; onu_count: number; pon_port_count: number }>`
    SELECT o.name, c.onu_count, c.pon_port_count FROM inv.olt o JOIN inv.olt_count c ON c.olt_id = o.id ORDER BY o.name`.execute(tx)).rows
    .map((r) => `${r.name}:${r.onu_count}/${r.pon_port_count}`));
  const recount = () => db.system(async (tx) => (await sql<{ bad: number }>`SELECT count(*)::int AS bad FROM inv.olt o JOIN inv.olt_count c ON c.olt_id = o.id
    WHERE c.onu_count <> (SELECT count(*) FROM inv.onu u WHERE u.olt_id = o.id AND u.deleted_at IS NULL)
       OR c.pon_port_count <> (SELECT count(*) FROM inv.olt_port p WHERE p.olt_id = o.id AND p.kind = 'pon' AND p.removed_at IS NULL)`.execute(tx)).rows[0]!.bad);
  await db.tenant(T, async (tx) => {
    const olt = async (name: string) => (await sql<{ id: string }>`INSERT INTO inv.olt (tenant_id, name, mgmt_host) VALUES (${T}, ${name}, '192.0.2.1') RETURNING id`.execute(tx)).rows[0]!.id;
    const port = async (o: string, p: number, kind = 'pon') => (await sql<{ id: string }>`INSERT INTO inv.olt_port (tenant_id, olt_id, kind, technology, slot, port, name)
      VALUES (${T}, ${o}, ${kind}, ${kind === 'pon' ? 'gpon' : 'ethernet'}, 1, ${p}, ${`1/${p}`}) RETURNING id`.execute(tx)).rows[0]!.id;
    const a = await olt('A'); const b = await olt('B');
    const pa = await port(a, 0); await port(a, 1); await port(a, 9, 'uplink'); const pb = await port(b, 0);
    for (let i = 0; i < 3; i++) await sql`INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, loid) VALUES (${T}, ${a}, ${pa}, ${i}, ${`a${i}`})`.execute(tx);
    await sql`INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, loid) VALUES (${T}, ${b}, ${pb}, 0, 'b0')`.execute(tx);
  });
  assert.deepEqual(await counts(), ['A:3/2', 'B:1/1']);
  await db.tenant(T, async (tx) => {
    await sql`UPDATE inv.onu SET deleted_at = now() WHERE onu_index = 0 AND olt_id = (SELECT id FROM inv.olt WHERE name = 'A')`.execute(tx);
    await sql`UPDATE inv.onu SET deleted_at = now() WHERE onu_index = 1 AND deleted_at IS NULL AND olt_id = (SELECT id FROM inv.olt WHERE name = 'A')`.execute(tx);
    await sql`UPDATE inv.onu SET deleted_at = now() + interval '1 second' WHERE onu_index = 1 AND olt_id = (SELECT id FROM inv.olt WHERE name = 'A')`.execute(tx); // already deleted: no change
    await sql`UPDATE inv.onu SET description = 'state only' WHERE deleted_at IS NULL`.execute(tx);
    await sql`UPDATE inv.onu SET olt_id = (SELECT id FROM inv.olt WHERE name = 'B'), pon_port_id = (SELECT id FROM inv.olt_port WHERE olt_id = (SELECT id FROM inv.olt WHERE name = 'B') AND kind = 'pon'), onu_index = 5
      WHERE onu_index = 2 AND olt_id = (SELECT id FROM inv.olt WHERE name = 'A')`.execute(tx);
    await sql`UPDATE inv.olt_port SET removed_at = now() WHERE name = '1/1' AND olt_id = (SELECT id FROM inv.olt WHERE name = 'A')`.execute(tx);
    await sql`DELETE FROM inv.onu WHERE onu_index = 0 AND olt_id = (SELECT id FROM inv.olt WHERE name = 'B')`.execute(tx);
  });
  assert.deepEqual(await counts(), ['A:0/1', 'B:1/1']);
  assert.equal(await recount(), 0, 'every counter matches a recount');
});

test('a shared report key separates tenants, scopes and parameters, and not users of one scope', async () => {
  const { sharedKey } = await import('../src/modules/reports/index.ts');
  const { Grants } = await import('../src/modules/iam/grants.ts');
  const r = { title: 't', permission: 'onu:read', params: { olt_id: {}, group_by: {} }, columns: [], run: () => { throw new Error('unused'); } } as const;
  const who = (tenantId: string, rows: { scope_type: 'tenant' | 'site' | 'olt'; scope_id: string | null; permissions?: string[] }[], id = 'u1') =>
    ({ type: 'user', id, tenantId, sessionId: null, amr: ['pwd'], restrict: null, grants: Grants.fromAssignments(rows.map((x) => ({ permissions: x.permissions ?? ['onu:read'], ...x }))) }) as const;
  const k = (p: ReturnType<typeof who>, q: Record<string, unknown> = {}) => sharedKey('onu-status', r as never, p as never, q);
  const all = who('T1', [{ scope_type: 'tenant', scope_id: null }]);
  assert.equal(k(all), k(who('T1', [{ scope_type: 'tenant', scope_id: null }], 'u2')), 'two users with the same scope share');
  assert.notEqual(k(all), k(who('T2', [{ scope_type: 'tenant', scope_id: null }])), 'tenants never share');
  const siteA = who('T1', [{ scope_type: 'site', scope_id: 'A' }, { scope_type: 'olt', scope_id: 'O1' }]);
  assert.notEqual(k(all), k(siteA));
  assert.notEqual(k(siteA), k(who('T1', [{ scope_type: 'site', scope_id: 'B' }, { scope_type: 'olt', scope_id: 'O1' }])));
  assert.equal(k(siteA), k(who('T1', [{ scope_type: 'olt', scope_id: 'O1' }, { scope_type: 'site', scope_id: 'A' }])), 'order of grants does not matter');
  assert.notEqual(k(all), k(who('T1', [{ scope_type: 'tenant', scope_id: null, permissions: ['olt:read'] }])), 'scope is taken for the report\'s permission');
  assert.notEqual(k(all, { group_by: 'olt' }), k(all, { group_by: 'site' }));
  assert.equal(k(all, { group_by: 'olt', format: 'csv' }), k(all, { group_by: 'olt', format: 'json' }), 'the format is not part of the rows');
});
