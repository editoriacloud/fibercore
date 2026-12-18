/** Several API processes (FC-P10-008): the parts that do not need processes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeMetrics, childSpec, apiPoolSize } from '../src/platform/cluster.ts';
import { limiter, useSharedLimits } from '../src/platform/ratelimit.ts';

test('metrics of several processes merge into one valid exposition', () => {
  const out = mergeMetrics([
    { process: 'api:0', lines: ['# TYPE fc_http_requests_total counter', 'fc_http_requests_total 3', '# TYPE fc_jobs_total counter', 'fc_jobs_total{outcome="succeeded"} 0'] },
    { process: 'jobs', lines: ['# TYPE fc_http_requests_total counter', 'fc_http_requests_total 0', '# TYPE fc_jobs_total counter', 'fc_jobs_total{outcome="succeeded"} 4', 'not a sample line'] },
  ]);
  assert.equal(out, [
    '# TYPE fc_http_requests_total counter', 'fc_http_requests_total{process="api:0"} 3', 'fc_http_requests_total{process="jobs"} 0',
    '# TYPE fc_jobs_total counter', 'fc_jobs_total{process="api:0",outcome="succeeded"} 0', 'fc_jobs_total{process="jobs",outcome="succeeded"} 4',
  ].join('\n') + '\n');
});

test('outside a cluster a process is not a child', () => {
  assert.equal(childSpec(), null);
});

test('a limiter counts in the supervisor when there is one, and locally when it does not answer', async () => {
  const local = limiter('t-local', 2, 60_000);
  assert.deepEqual([await local.hit('k'), await local.hit('k'), (await local.hit('k')) !== null], [null, null, true]);
  const seen: string[] = [];
  useSharedLimits(async (name, limit, _w, key) => { seen.push(`${name}/${limit}/${key}`); if (key === 'down') throw new Error('no answer'); return 7; });
  try {
    const shared = limiter('t-shared', 2, 60_000);
    assert.equal(await shared.hit('a'), 7);
    assert.deepEqual(seen, ['t-shared/2/a']);
    assert.deepEqual([await shared.hit('down'), await shared.hit('down'), (await shared.hit('down')) !== null], [null, null, true], 'falls back to counting locally');
  } finally { useSharedLimits(null); }
});

test('API processes split the pool; each keeps at least 4 connections', () => {
  assert.deepEqual([apiPoolSize(40, 1), apiPoolSize(40, 2), apiPoolSize(40, 4), apiPoolSize(40, 3), apiPoolSize(5, 4)], [40, 20, 10, 14, 4]);
});
