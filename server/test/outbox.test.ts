import { test, before, after, beforeEach } from 'node:test';
import { PgListener } from '../src/platform/listen.ts';
import assert from 'node:assert/strict';
import { needsDb, resetDatabase, openDb, createTenant, truncateWork, quietLog, until, TEST_URL } from './helpers/db.ts';
import { emit, OutboxDispatcher, EventListener, toCloudEvent, type CloudEvent, type OutboxSink } from '../src/platform/outbox.ts';
import { topicMatches } from '../src/platform/realtime.ts';
import type { Database } from '../src/platform/db.ts';

let db: Database; let A: string;
const S = '0193a1c2-0000-7000-8000-000000000001';
before(async () => { if (needsDb.skip) return; await resetDatabase(); db = openDb(); A = await createTenant(db, 'outbox-a'); });
after(async () => { await db?.close(); });
beforeEach(async () => { if (!needsDb.skip) await truncateWork(db); });

const ev = (type = 'onu.online') => ({ tenantId: A, type, subjectType: 'onu', subjectId: S, data: { onu: { id: S } } });

test('an event is written only if its transaction commits', needsDb, async () => {
  await assert.rejects(db.tenant(A, async (tx) => { await emit(tx, ev()); throw new Error('rollback'); }));
  await db.tenant(A, (tx) => emit(tx, ev()));
  const n = await db.system(async (tx) => (await tx.selectFrom('intg.outbox_event').select('id').execute()).length);
  assert.equal(n, 1);
});

test('sequence increases per subject', needsDb, async () => {
  const seqs: string[] = [];
  for (let i = 0; i < 3; i++) seqs.push((await db.tenant(A, (tx) => emit(tx, ev()))).sequence);
  const other = await db.tenant(A, (tx) => emit(tx, { ...ev(), subjectId: '0193a1c2-0000-7000-8000-000000000002' }));
  assert.deepEqual(seqs, ['1', '2', '3']);
  assert.equal(other.sequence, '1');
});

test('dispatcher hands CloudEvents to sinks and marks them published', needsDb, async () => {
  for (let i = 0; i < 5; i++) await db.tenant(A, (tx) => emit(tx, ev()));
  const got: CloudEvent[] = [];
  const d = new OutboxDispatcher(db, [{ name: 't', deliver: async (_tx, e) => { got.push(...e); } }], 'inst-1', quietLog, { batch: 3 });
  assert.equal(await d.tick(), 3);
  assert.equal(await d.tick(), 2);
  assert.equal(await d.tick(), 0);
  assert.equal(got.length, 5);
  const e = got[0]!;
  assert.equal(e.specversion, '1.0'); assert.equal(e.subject, `onus/${S}`); assert.equal(e.tenantid, A);
  assert.equal(e.source, `/fibercore/inst-1/tenants/${A}`);
  assert.deepEqual(got.map((x) => x.sequence), ['1', '2', '3', '4', '5']);
});

test('a failing sink publishes nothing (retried next tick)', needsDb, async () => {
  await db.tenant(A, (tx) => emit(tx, ev()));
  let fail = true;
  const sink: OutboxSink = { name: 'flaky', deliver: async () => { if (fail) throw new Error('webhook store down'); } };
  const d = new OutboxDispatcher(db, [sink], 'i', quietLog);
  await assert.rejects(d.tick(), /webhook store down/);
  fail = false;
  assert.equal(await d.tick(), 1);
});

test('two dispatchers never publish the same event twice', needsDb, async () => {
  for (let i = 0; i < 200; i++) await db.tenant(A, (tx) => emit(tx, ev()));
  const seen: string[] = [];
  const mk = () => new OutboxDispatcher(db, [{ name: 's', deliver: async (_t, e) => { await new Promise((r) => setTimeout(r, 5)); seen.push(...e.map((x) => x.id)); } }], 'i', quietLog, { batch: 20 });
  const [d1, d2] = [mk(), mk()];
  const drain = async (d: OutboxDispatcher) => { while (await d.tick()) { /* loop */ } };
  await Promise.all([drain(d1), drain(d2)]);
  assert.equal(seen.length, 200);
  assert.equal(new Set(seen).size, 200);
});

test('listeners in other processes receive published events via NOTIFY', needsDb, async () => {
  const received: CloudEvent[] = [];
  const l = new PgListener(TEST_URL!, quietLog);
  new EventListener(l, db, 'i', (e) => received.push(...e), quietLog);
  await l.start();
  try {
    await db.tenant(A, (tx) => emit(tx, ev('onu.offline')));
    await new OutboxDispatcher(db, [], 'i', quietLog).tick();
    await until(() => received.length === 1);
    assert.equal(received[0]!.type, 'onu.offline');
  } finally { await l.stop(); }
});

test('purge removes published events past retention only', needsDb, async () => {
  await db.tenant(A, (tx) => emit(tx, ev()));
  await db.tenant(A, (tx) => emit(tx, ev()));
  const d = new OutboxDispatcher(db, [], 'i', quietLog, { batch: 1, retainMs: 0 });
  await d.tick(); // publishes one
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(await d.purge(), 1);
  const left = await db.system((tx) => tx.selectFrom('intg.outbox_event').select('published_at').execute());
  assert.equal(left.length, 1); assert.equal(left[0]!.published_at, null);
});

test('topic matching for realtime subscriptions', () => {
  const e = toCloudEvent({ id: '1', event_id: 'e', tenant_id: 't', type: 'onu.signal.warning', subject_type: 'onu', subject_id: 's', subject_seq: 1, occurred_at: new Date(), data: {} }, 'i');
  assert.ok(topicMatches('onu.*', e)); assert.ok(topicMatches('*', e)); assert.ok(topicMatches('onu.signal.warning', e)); assert.ok(topicMatches('onus/s', e));
  assert.ok(!topicMatches('olt.*', e)); assert.ok(!topicMatches('onu.signal', e)); assert.ok(!topicMatches('onus/other', e));
});
