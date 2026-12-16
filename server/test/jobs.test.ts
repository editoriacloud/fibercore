import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import { needsDb, resetDatabase, openDb, createTenant, truncateWork, quietLog, until, sleep } from './helpers/db.ts';
import { enqueue, requestCancel, JobRunner, RetryableError, type JobRow } from '../src/platform/jobs.ts';
import { Problem } from '../src/platform/errors.ts';
import type { Database } from '../src/platform/db.ts';

let db: Database; let A: string;
const by = { type: 'user' as const, id: '0193a1c2-0000-7000-8000-00000000000a' };
before(async () => { if (needsDb.skip) return; await resetDatabase(); db = openDb(10); A = await createTenant(db, 'jobs-a'); });
after(async () => { await db?.close(); });
beforeEach(async () => { if (!needsDb.skip) await truncateWork(db); });

const runner = (nodeId: string, o: object = {}) => new JobRunner(db, quietLog, { nodeId, pollMs: 20, leaseMs: 3000, backoffBaseMs: 50, reapEveryMs: 100, ...o });
const add = (o: Partial<Parameters<typeof enqueue>[1]> = {}) => db.tenant(A, (tx) => enqueue(tx, { tenantId: A, kind: 'k', requestedBy: by, ...o }));
const job = (id: string) => db.tenant(A, (tx) => tx.selectFrom('ops.job').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
const events = () => db.system((tx) => tx.selectFrom('intg.outbox_event').select(['type', 'subject_id', 'data']).orderBy('id').execute());

test('a job runs, records its result and emits job.succeeded', needsDb, async () => {
  const r = runner('n1');
  r.register('k', async (ctx) => { await ctx.progress(50); return { echoed: (ctx.job.input as { v: number }).v }; });
  const j = await add({ input: { v: 7 } });
  r.start();
  try {
    await until(async () => (await job(j.id)).status === 'succeeded');
    const done = await job(j.id);
    assert.deepEqual(done.result, { echoed: 7 }); assert.equal(done.progress, 100); assert.equal(done.attempts, 1); assert.ok(done.finished_at);
    const ev = await events();
    assert.deepEqual(ev.map((e) => e.type), ['job.succeeded']);
    assert.equal(ev[0]!.subject_id, j.id);
  } finally { await r.stop(); }
});

test('handlers work inside the job tenant context', needsDb, async () => {
  const r = runner('n1');
  r.register('k', (ctx) => ctx.tx(async (tx) => (await sql<{ t: string }>`SELECT fc.current_tenant()::text AS t`.execute(tx)).rows[0]!.t));
  const j = await add();
  r.start();
  try { await until(async () => (await job(j.id)).status === 'succeeded'); assert.equal((await job(j.id)).result, A); } finally { await r.stop(); }
});

test('lower priority number runs first; equal priority runs in order', needsDb, async () => {
  const order: string[] = [];
  const r = runner('n1', { concurrency: 1 });
  r.register('k', async (ctx) => { order.push((ctx.job.input as { n: string }).n); });
  await add({ input: { n: 'p5-a' } }); await add({ input: { n: 'p5-b' } }); await add({ input: { n: 'p0' }, priority: 0 }); await add({ input: { n: 'p9' }, priority: 9 });
  r.start();
  try { await until(() => order.length === 4); assert.deepEqual(order, ['p0', 'p5-a', 'p5-b', 'p9']); } finally { await r.stop(); }
});

test('one job at a time per OLT across runners; other OLTs run in parallel', needsDb, async () => {
  const OLT1 = '0193a1c2-0000-7000-8000-0000000000b1', OLT2 = '0193a1c2-0000-7000-8000-0000000000b2';
  const busy = new Map<string, number>(); let maxPerOlt = 0; let maxTotal = 0; let total = 0; let done = 0;
  const h = async (ctx: { job: JobRow }) => {
    const o = ctx.job.olt_id!; busy.set(o, (busy.get(o) ?? 0) + 1); total++;
    maxPerOlt = Math.max(maxPerOlt, busy.get(o)!); maxTotal = Math.max(maxTotal, total);
    await sleep(30);
    busy.set(o, busy.get(o)! - 1); total--; done++;
  };
  const rs = [runner('a', { concurrency: 4 }), runner('b', { concurrency: 4 }), runner('c', { concurrency: 4 })];
  for (const r of rs) r.register('k', h);
  for (let i = 0; i < 10; i++) { await add({ oltId: OLT1 }); await add({ oltId: OLT2 }); }
  rs.forEach((r) => r.start());
  try {
    await until(() => done === 20, 15_000);
    assert.equal(maxPerOlt, 1, 'two jobs ran at once on one OLT');
    assert.equal(maxTotal, 2, 'the two OLTs should run in parallel');
  } finally { await Promise.all(rs.map((r) => r.stop())); }
});

test('retryable failures are retried with back-off, then succeed', needsDb, async () => {
  let calls = 0;
  const r = runner('n1');
  r.register('k', async () => { if (++calls < 3) throw new RetryableError('OLT busy'); return 'ok'; });
  const j = await add({ maxAttempts: 5 });
  r.start();
  try {
    await until(async () => (await job(j.id)).status === 'succeeded');
    assert.equal((await job(j.id)).attempts, 3); assert.equal(r.stats.retried, 2);
  } finally { await r.stop(); }
});

test('non-retryable errors fail at once with a Problem; job.failed is emitted', needsDb, async () => {
  const r = runner('n1');
  r.register('k', async () => { throw new Problem('capability_not_supported', 'No ACS for this ONU.'); });
  const j = await add({ maxAttempts: 5 });
  r.start();
  try {
    await until(async () => (await job(j.id)).status === 'failed');
    const f = await job(j.id);
    assert.equal(f.attempts, 1);
    assert.equal((f.error as { code: string }).code, 'capability_not_supported');
    assert.deepEqual((await events()).map((e) => e.type), ['job.failed']);
  } finally { await r.stop(); }
});

test('retryable errors stop at max_attempts', needsDb, async () => {
  const r = runner('n1');
  r.register('k', async () => { throw new RetryableError('timeout', 0); });
  const j = await add({ maxAttempts: 2 });
  r.start();
  try { await until(async () => (await job(j.id)).status === 'failed'); assert.equal((await job(j.id)).attempts, 2); } finally { await r.stop(); }
});

test('a crashed worker\'s job is recovered from its expired lease, and its late result is discarded', needsDb, async () => {
  const j = await add({ maxAttempts: 3 });
  const dead = runner('dead', { leaseMs: 200 });
  dead.register('k', async () => 'never');
  const claimed = await dead.claim(); // claims, then "crashes" (never runs, never renews)
  assert.equal(claimed?.id, j.id);
  await sleep(300);
  const alive = runner('alive');
  alive.register('k', async () => 'from alive');
  alive.start();
  try {
    await until(async () => (await job(j.id)).status === 'succeeded');
    const f = await job(j.id);
    assert.equal(f.result, 'from alive'); assert.equal(f.attempts, 2); assert.equal(f.worker_node, 'alive');
    assert.ok(alive.stats.recovered >= 1);
    // The dead worker comes back and tries to record its outcome: fenced off.
    await (dead as unknown as { finish(j: JobRow, s: string, r: unknown, e: unknown): Promise<void> }).finish(claimed!, 'succeeded', 'stale', null);
    assert.equal((await job(j.id)).result, 'from alive');
  } finally { await alive.stop(); }
});

test('a job whose lease expires too often fails with a clear error', needsDb, async () => {
  const j = await add({ maxAttempts: 1 });
  const dead = runner('dead', { leaseMs: 100 });
  dead.register('k', async () => 1);
  await dead.claim();
  await sleep(200);
  assert.equal(await runner('x').reap(), 1);
  const f = await job(j.id);
  assert.equal(f.status, 'failed'); assert.match((f.error as { detail: string }).detail, /stopped responding/);
});

test('cancel: queued jobs stop at once, running jobs see the abort signal', needsDb, async () => {
  const q = await add({ runAfter: new Date(Date.now() + 60_000) });
  assert.equal((await db.tenant(A, (tx) => requestCancel(tx, q.id))).status, 'cancelled');
  await assert.rejects(db.tenant(A, (tx) => requestCancel(tx, q.id)), (e: Problem) => e.code === 'job_not_cancellable');

  const r = runner('n1', { leaseMs: 600 });
  let sawAbort = false;
  r.register('k', (ctx) => new Promise((_res, rej) => { ctx.signal.addEventListener('abort', () => { sawAbort = true; rej(new Error('aborted')); }); }));
  const j = await add();
  r.start();
  try {
    await until(async () => (await job(j.id)).status === 'running');
    await db.tenant(A, (tx) => requestCancel(tx, j.id));
    await until(async () => (await job(j.id)).status === 'cancelled');
    assert.ok(sawAbort);
  } finally { await r.stop(); }
});

test('stop() waits for running jobs to finish', needsDb, async () => {
  const r = runner('n1');
  r.register('k', async () => { await sleep(300); return 'finished'; });
  const j = await add();
  r.start();
  await until(async () => (await job(j.id)).status === 'running');
  await r.stop(5000);
  assert.equal((await job(j.id)).status, 'succeeded');
});

test('a tenant cannot see another tenant\'s jobs through the API transaction', needsDb, async () => {
  const B = await createTenant(db, `jobs-b-${Date.now()}`);
  const j = await add();
  const seen = await db.tenant(B, (tx) => tx.selectFrom('ops.job').select('id').where('id', '=', j.id).execute());
  assert.equal(seen.length, 0);
  await assert.rejects(db.tenant(B, (tx) => requestCancel(tx, j.id)), (e: Problem) => e.code === 'not_found');
});
