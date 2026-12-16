import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { needsDb, resetDatabase, openDb, sleep } from './helpers/db.ts';
import { acquireLease, takeLease, releaseLease, fencingValid } from '../src/platform/lease.ts';
import type { Database } from '../src/platform/db.ts';

let db: Database;
before(async () => { if (needsDb.skip) return; await resetDatabase(); db = openDb(); });
after(async () => { await db?.close(); });

test('acquire, renew, refuse while held, take over after expiry with a new token', needsDb, async () => {
  const t1 = await acquireLease(db, 'poller-shard:1', 'a', 300);
  assert.equal(t1, '1');
  assert.equal(await acquireLease(db, 'poller-shard:1', 'a', 300), '1', 'renewal keeps the token');
  assert.equal(await acquireLease(db, 'poller-shard:1', 'b', 300), null, 'held by a');
  await sleep(400);
  assert.equal(await acquireLease(db, 'poller-shard:1', 'b', 300), '2', 'takeover bumps the token');
  await releaseLease(db, 'poller-shard:1', 'b');
  assert.equal(await acquireLease(db, 'poller-shard:1', 'c', 300), '1');
});

test('takeLease always bumps; a stale token is rejected in the writer transaction', needsDb, async () => {
  const old = await takeLease(db, 'scheduler', 'node-1', 60_000);
  const cur = await takeLease(db, 'scheduler', 'node-2', 60_000);
  assert.equal(BigInt(cur), BigInt(old) + 1n);
  assert.equal(await db.system((tx) => fencingValid(tx, 'scheduler', old)), false);
  assert.equal(await db.system((tx) => fencingValid(tx, 'scheduler', cur)), true);
});
