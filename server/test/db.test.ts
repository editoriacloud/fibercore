import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import { needsDb, resetDatabase, openDb, createTenant } from './helpers/db.ts';
import { enqueue } from '../src/platform/jobs.ts';
import type { Database } from '../src/platform/db.ts';

let db: Database; let A: string; let B: string;
const by = { type: 'system' as const };
before(async () => { if (needsDb.skip) return; await resetDatabase(); db = openDb(1); A = await createTenant(db, 'tenant-a'); B = await createTenant(db, 'tenant-b');
  await db.tenant(A, (tx) => enqueue(tx, { tenantId: A, kind: 'x', requestedBy: by }));
  await db.tenant(B, (tx) => enqueue(tx, { tenantId: B, kind: 'x', requestedBy: by }));
});
after(async () => { await db?.close(); });

test('a tenant transaction sees only its own rows', needsDb, async () => {
  const a = await db.tenant(A, (tx) => tx.selectFrom('ops.job').select('tenant_id').execute());
  assert.deepEqual(a.map((r) => r.tenant_id), [A]);
});

test('no context means no rows (fail-closed), even on the same pooled connection', needsDb, async () => {
  await db.tenant(A, (tx) => tx.selectFrom('ops.job').selectAll().execute()); // pool max = 1: same connection next
  const r = await db.pool.query('SELECT count(*)::int AS n FROM ops.job');
  assert.equal(r.rows[0].n, 0);
  const g = await db.pool.query("SELECT current_setting('fc.tenant_id', true) AS t");
  assert.ok(!g.rows[0].t, 'tenant context leaked past the transaction');
});

test('a tenant cannot write rows for another tenant', needsDb, async () => {
  await assert.rejects(db.tenant(A, (tx) => enqueue(tx, { tenantId: B, kind: 'x', requestedBy: by })), /row-level security/);
});

test('a tenant cannot update or delete another tenant\'s rows', needsDb, async () => {
  const n = await db.tenant(A, async (tx) => Number((await tx.updateTable('ops.job').set({ priority: 0 }).where('tenant_id', '=', B).executeTakeFirst()).numUpdatedRows));
  assert.equal(n, 0);
});

test('system context sees every tenant', needsDb, async () => {
  const r = await db.system((tx) => tx.selectFrom('ops.job').select('tenant_id').execute());
  assert.deepEqual(new Set(r.map((x) => x.tenant_id)), new Set([A, B]));
});

test('tenant context switches cleanly between transactions', needsDb, async () => {
  for (const t of [A, B, A]) {
    const seen = await db.tenant(t, async (tx) => (await sql<{ t: string }>`SELECT fc.current_tenant()::text AS t`.execute(tx)).rows[0]!.t);
    assert.equal(seen, t);
  }
});

test('invalid tenant ids are rejected before reaching SQL', needsDb, async () => {
  await assert.rejects(db.tenant("x' OR 1=1 --", async () => 1), /invalid tenant id/);
});

test('an error rolls the whole transaction back', needsDb, async () => {
  await assert.rejects(db.tenant(A, async (tx) => { await enqueue(tx, { tenantId: A, kind: 'rolled-back', requestedBy: by }); throw new Error('boom'); }));
  const n = await db.tenant(A, async (tx) => (await tx.selectFrom('ops.job').select('id').where('kind', '=', 'rolled-back').execute()).length);
  assert.equal(n, 0);
});
