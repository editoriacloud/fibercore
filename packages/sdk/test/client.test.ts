// The SDK: generated types are current, URLs and auth are built right, retries are safe (FC-P10-001).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createClient, fillPath, FiberCoreError, queryString, type Schemas } from '../src/index.ts';

type Call = { url: string; init: RequestInit };
function fake(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); const r = responses.shift(); if (!r) throw new Error('no more responses'); return r(); }) as unknown as typeof fetch;
  return { calls, f };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('src/schema.ts matches the OpenAPI document', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/generate.mjs', import.meta.url)), '--check'], { stdio: 'pipe' });
});

test('path and query building', () => {
  assert.equal(fillPath('/onus/{onu_id}/reboot', { onu_id: 'a b' }), '/onus/a%20b/reboot');
  assert.throws(() => fillPath('/onus/{onu_id}', {}), /missing path parameter onu_id/);
  assert.equal(queryString({ oper_state: ['los', 'offline'], limit: 50, cursor: undefined }), '?oper_state=los%2Coffline&limit=50');
  assert.equal(queryString({}), '');
});

test('typed calls send auth, JSON and If-Match, and return the body', async () => {
  const { calls, f } = fake([json(200, { data: [{ id: '1' }], page: { has_more: false, next_cursor: null } }), json(200, { id: 'o1', version: 3 }), () => new Response(null, { status: 204 })]);
  const fc = createClient({ baseUrl: 'https://noc.example.net/', apiKey: 'fc_live_x', fetch: f });
  const list = await fc.get('/onus', { query: { limit: 10 } });
  assert.equal(list.data?.length, 1);
  const onu = await fc.patch('/onus/{onu_id}', { path: { onu_id: 'o1' }, body: { description: 'Shop' }, ifMatch: '"3"' });
  assert.equal((onu as Schemas['Onu']).id, 'o1');
  assert.equal(await fc.delete('/sites/{site_id}', { path: { site_id: 's1' } }), undefined);
  assert.equal(calls[0]!.url, 'https://noc.example.net/api/v1/onus?limit=10');
  const h1 = calls[1]!.init.headers as Record<string, string>;
  assert.equal(h1.authorization, 'Bearer fc_live_x');
  assert.equal(h1['if-match'], '"3"');
  assert.equal(h1['content-type'], 'application/json');
  assert.equal(calls[1]!.init.body, JSON.stringify({ description: 'Shop' }));
  assert.equal(calls[2]!.init.method, 'DELETE');
});

test('errors carry the problem; GET retries after 429 with the server wait; POST is never repeated', async () => {
  const { calls, f } = fake([json(429, { code: 'rate_limited', retry_after: 0.01 }), json(200, { data: [], page: { has_more: false, next_cursor: null } }),
    json(429, { code: 'rate_limited', retry_after: 0.01 }), json(404, { code: 'not_found', detail: 'No such ONU.' })]);
  const fc = createClient({ baseUrl: 'http://x', token: async () => 'jwt', fetch: f });
  await fc.get('/alarms');
  assert.equal(calls.length, 2, 'one retry');
  await assert.rejects(fc.post('/onus/{onu_id}/reboot', { path: { onu_id: 'o' } }), (e: FiberCoreError) => e.status === 429 && e.code === 'rate_limited');
  assert.equal(calls.length, 3, 'POST not repeated');
  await assert.rejects(fc.get('/onus/{onu_id}', { path: { onu_id: 'o' } }), (e: FiberCoreError) => e instanceof FiberCoreError && e.code === 'not_found' && /No such ONU/.test(e.message));
  assert.equal((calls[3]!.init.headers as Record<string, string>).authorization, 'Bearer jwt');
});

test('paginate follows cursors; waitForJob long-polls until a final state', async () => {
  const { calls, f } = fake([json(200, { data: [{ id: 'a' }, { id: 'b' }], page: { has_more: true, next_cursor: 'c2' } }), json(200, { data: [{ id: 'c' }], page: { has_more: false, next_cursor: null } }),
    json(200, { id: 'j', status: 'running' }), json(200, { id: 'j', status: 'succeeded' })]);
  const fc = createClient({ baseUrl: 'http://x', fetch: f });
  const ids: string[] = [];
  for await (const o of fc.paginate('/onus', { query: { limit: 2 } })) ids.push(o.id);
  assert.deepEqual(ids, ['a', 'b', 'c']);
  assert.match(calls[1]!.url, /limit=2&cursor=c2$/);
  const job = await fc.waitForJob('j');
  assert.equal(job.status, 'succeeded');
  assert.match(calls[2]!.url, /\/jobs\/j\?wait=\d+$/);
});
