// Unit tests for increment 2 (FC-P9-002): the rule matcher the editor's dry test
// uses must agree with the server's, and the bulk runner's limits. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, globToRegExp, matches } from '../src/lib/rules.ts';
import { runPool } from '../src/lib/bulk.ts';
import type { UnauthorizedOnu } from '../src/lib/types.ts';

const onu = (p: Partial<UnauthorizedOnu>) => ({ olt_id: 'o1', pon_port_id: 'p1', serial_number: 'HWTCA1B2C3D4', equipment_id: 'EG8145V5', ...p }) as UnauthorizedOnu;

test('rule matching: every condition must hold; empty lists do not restrict', () => {
  assert.equal(matches({ match: { sn_prefixes: ['hwtc'] } }, onu({})), true, 'prefix is case-insensitive');
  assert.equal(matches({ match: { sn_prefixes: ['ZTEG', 'ALCL'] } }, onu({})), false);
  assert.equal(matches({ match: { sn_prefixes: ['HWTC'], olt_ids: ['o2'] } }, onu({})), false);
  assert.equal(matches({ match: { olt_ids: [], models: ['EG8145*'] } }, onu({})), true, 'model globs like the server');
  assert.equal(matches({ match: { models: ['HG8?45H'] } }, onu({ equipment_id: 'HG8245H' })), true);
  assert.equal(matches({ match: { models: ['EG8145V5'] } }, onu({ equipment_id: null })), false, 'unknown model never matches a model rule');
  assert.equal(matches({ match: { pon_port_ids: ['p1'] } }, onu({})), true);
});

test('glob escapes regex characters', () => {
  assert.equal(globToRegExp('A.B(1)').test('A.B(1)'), true);
  assert.equal(globToRegExp('A.B').test('AxB'), false);
});

test('rule description reads as a sentence', () => {
  assert.equal(describe({ match: { sn_prefixes: ['HWTC', 'ZTEG'], olt_ids: ['a'] } }), 'serial starts HWTC or ZTEG; 1 OLT(s)');
  assert.equal(describe({ match: {} }), 'every discovered ONU');
});

test('bulk runner: keeps order, limits concurrency, records failures, stops on abort', async () => {
  let live = 0, peak = 0;
  const seen: number[] = [];
  const res = await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
    if (n === 4) throw new Error('busy');
  }, (done) => seen.push(done));
  assert.equal(peak, 3);
  assert.deepEqual(res.map((r) => r.item), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(res.filter((r) => !r.ok).map((r) => [r.item, r.error]), [[4, 'busy']]);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
  const ac = new AbortController();
  const r2 = await runPool([1, 2, 3, 4], 1, async (n) => { if (n === 2) ac.abort(); }, undefined, ac.signal);
  assert.deepEqual(r2.map((r) => r.ok), [true, true, false, false]);
  assert.equal(r2[3]!.error, 'cancelled');
});

test('bulk retry: waits on 429 as advised, gives up after the limit, passes other errors through', async () => {
  const { with429Retry } = await import('../src/lib/bulk.ts');
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  let n = 0;
  assert.equal(await with429Retry(async () => { if (n++ < 2) throw Object.assign(new Error('slow down'), { status: 429, problem: { retry_after: 1 } }); return 'ok'; }, 3, sleep), 'ok');
  assert.deepEqual(waits, [1000, 1000]);
  await assert.rejects(with429Retry(async () => { throw Object.assign(new Error('busy'), { status: 429, problem: {} }); }, 2, sleep), /busy/);
  await assert.rejects(with429Retry(async () => { throw Object.assign(new Error('nope'), { status: 409 }); }, 3, sleep), /nope/);
});
