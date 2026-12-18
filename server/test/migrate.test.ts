/**
 * Runs against a real PostgreSQL when FC_TEST_DATABASE_URL points at an empty
 * database owned by a NON-superuser (as on cPanel); skipped otherwise.
 * verify.sh sets it up.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { migrate, readMigrations, checkServer, pendingMigrations, type MigrationFile } from '../src/platform/migrate.ts';

const url = process.env.FC_TEST_DATABASE_URL;
const opts = { skip: url ? false : 'FC_TEST_DATABASE_URL not set' };
const quiet = { info() {}, warn() {} };
const DDL = new URL('../migrations/', import.meta.url).pathname;

async function client() { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; }
async function reset() {
  const c = await client();
  const { rows } = await c.query<{ n: string }>("SELECT nspname AS n FROM pg_namespace WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)");
  for (const r of rows) await c.query(`DROP SCHEMA "${r.n}" CASCADE`);
  await c.query('DROP TABLE IF EXISTS public.fc_schema_migrations, public.t_mig');
  await c.end();
}

test('readMigrations: ordered, checksummed, no-transaction header honoured', () => {
  const d = mkdtempSync(join(tmpdir(), 'fcmig-'));
  writeFileSync(join(d, '010_b.sql'), 'select 2');
  writeFileSync(join(d, '002_a.sql'), '-- fc:no-transaction\nselect 1');
  writeFileSync(join(d, 'README.md'), 'x');
  writeFileSync(join(d, '3_bad.sql'), 'x');
  const m = readMigrations(d);
  assert.deepEqual(m.map((x) => x.name), ['002_a.sql', '010_b.sql']);
  assert.equal(m[0]!.transactional, false);
  assert.equal(m[1]!.transactional, true);
  assert.match(m[0]!.checksum, /^[0-9a-f]{64}$/);
});

test('all migrations apply as a non-superuser, then is a no-op', opts, async () => {
  await reset();
  const files = readMigrations(DDL);
  assert.ok(files.length >= 14);
  const N = files.length;
  const c = await client();
  try {
    assert.equal((await pendingMigrations(c, files)).length, N, 'everything is pending before the first run');
    const first = await migrate(c, files, quiet, { appVersion: 'test' });
    assert.equal(first.applied.length, N);
    assert.deepEqual(await pendingMigrations(c, files), []);
    assert.deepEqual(await pendingMigrations(c, [...files, { ...files[0]!, version: '999', name: '999_next.sql' }]), ['999_next.sql']);
    const second = await migrate(c, files, quiet);
    assert.equal(second.applied.length, 0);
    assert.equal(second.alreadyApplied, N);
  } finally { await c.end(); }
});

test('concurrent migrators: exactly one applies, the other waits', opts, async () => {
  await reset();
  const files = readMigrations(DDL);
  const [a, b] = [await client(), await client()];
  try {
    const [ra, rb] = await Promise.all([migrate(a, files, quiet), migrate(b, files, quiet)]);
    assert.deepEqual([ra.applied.length, rb.applied.length].sort((x, y) => x - y), [0, files.length]);
    const waiter = ra.applied.length ? rb : ra;
    assert.ok(waiter.waitedMs > 0);
  } finally { await a.end(); await b.end(); }
});

test('a failing migration rolls back fully and records nothing', opts, async () => {
  await reset();
  const bad: MigrationFile[] = [
    { version: '001', name: '001_ok.sql', sql: 'CREATE TABLE public.t_mig (id int)', checksum: 'a', transactional: true },
    { version: '002', name: '002_bad.sql', sql: 'INSERT INTO public.t_mig VALUES (1); SELECT nope_fn();', checksum: 'b', transactional: true },
  ];
  const c = await client();
  try {
    await assert.rejects(migrate(c, bad, quiet), /002_bad\.sql failed/);
    const { rows } = await c.query('SELECT version FROM public.fc_schema_migrations');
    assert.deepEqual(rows.map((r) => r.version), ['001']);
    const t = await c.query('SELECT count(*)::int AS n FROM public.t_mig');
    assert.equal(t.rows[0].n, 0);
    // The lock was released, so another run can proceed.
    const r = await c.query('SELECT pg_try_advisory_lock(1178825317, 1) AS ok');
    assert.equal(r.rows[0].ok, true);
    await c.query('SELECT pg_advisory_unlock(1178825317, 1)');
  } finally { await c.end(); }
});

test('an edited applied migration is refused; newer DB versions only warn', opts, async () => {
  await reset();
  const c = await client();
  const warnings: object[] = [];
  try {
    await migrate(c, [{ version: '001', name: '001_x.sql', sql: 'select 1', checksum: 'one', transactional: true }, { version: '002', name: '002_y.sql', sql: 'select 1', checksum: 'two', transactional: true }], quiet);
    await assert.rejects(migrate(c, [{ version: '001', name: '001_x.sql', sql: 'select 2', checksum: 'changed', transactional: true }], quiet), /checksum mismatch/);
    const r = await migrate(c, [{ version: '001', name: '001_x.sql', sql: 'select 1', checksum: 'one', transactional: true }], { info() {}, warn: (o: object) => { warnings.push(o); } });
    assert.deepEqual(r.unknownInDatabase, ['002_y.sql']);
    assert.equal(warnings.length, 1);
  } finally { await c.end(); await reset(); }
});

test('server check: PostgreSQL 15+ and a non-superuser pass', opts, async () => {
  const c = await client();
  try {
    const r = await checkServer(c, true);
    assert.ok(r.version >= 150000);
    assert.equal(r.superuser, false);
    assert.deepEqual(r.problems, []);
  } finally { await c.end(); }
});
