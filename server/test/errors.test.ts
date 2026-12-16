import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/platform/config.ts';
import { Problem, PROBLEMS, toProblem } from '../src/platform/errors.ts';
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;
before(async () => {
  const cfg = loadConfig({ env: { DATABASE_URL: 'postgres://x@y/z', FC_MASTER_KEY: randomBytes(32).toString('base64'), NODE_ENV: 'test' }, appDir: '/nonexistent', fileExists: () => false });
  app = buildApp({ cfg, version: 't', appDir: '/nonexistent', db: null, isReady: () => true, isDraining: () => false, logger: false });
  await app.register(async (api) => {
    api.post('/things', { schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'vlan'], properties: { name: { type: 'string', minLength: 1 }, vlan: { type: 'integer', minimum: 1, maximum: 4094 } } } } }, async (req) => req.body);
    api.get('/conflict', async () => { throw new Problem('onu_busy', 'Job 123 is running for this ONU.', { job_id: '123' }); });
    api.get('/crash', async () => { throw new Error('SELECT secret_column FROM credentials failed: password=hunter2'); });
    api.get('/db-down', async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }); });
  }, { prefix: '/api/v1' });
  await app.ready();
});
after(() => app?.close());

const isProblem = (r: { headers: Record<string, unknown>; json(): Record<string, unknown> }, status: number, code: string) => {
  assert.match(String(r.headers['content-type']), /^application\/problem\+json/);
  const b = r.json();
  assert.equal(b.status, status); assert.equal(b.code, code); assert.equal(b.type, `urn:fibercore:problem:${code}`);
  assert.equal(b.request_id, r.headers['x-request-id']);
  return b;
};

test('unknown route: 404 not_found problem with request id and instance', async () => {
  const r = await app.inject({ method: 'GET', url: '/api/v1/nope?x=1' });
  assert.equal(r.statusCode, 404);
  const b = isProblem(r, 404, 'not_found');
  assert.equal(b.instance, '/api/v1/nope');
});

test('schema validation: 400 with JSON-pointer paths for every field', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/v1/things', payload: { vlan: 5000, extra: 1 } });
  const b = isProblem(r, 400, 'validation_failed');
  const paths = (b.errors as { path: string; code: string }[]).map((e) => `${e.path}:${e.code}`).sort();
  assert.deepEqual(paths, ['/extra:additionalProperties', '/name:required', '/vlan:maximum']);
});

test('malformed JSON and wrong media type are problems too', async () => {
  isProblem(await app.inject({ method: 'POST', url: '/api/v1/things', headers: { 'content-type': 'application/json' }, payload: '{"name":' }), 400, 'malformed_request');
  isProblem(await app.inject({ method: 'POST', url: '/api/v1/things', headers: { 'content-type': 'text/csv' }, payload: 'a,b' }), 415, 'unsupported_media_type');
  isProblem(await app.inject({ method: 'POST', url: '/api/v1/things', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ name: 'x'.repeat(1_100_000), vlan: 1 }) }), 413, 'payload_too_large');
});

test('a thrown Problem keeps its code, detail and extra members', async () => {
  const b = isProblem(await app.inject('/api/v1/conflict'), 409, 'onu_busy');
  assert.equal(b.detail, 'Job 123 is running for this ONU.');
  assert.equal(b.job_id, '123');
});

test('unexpected errors become 500 internal_error without leaking the message', async () => {
  const r = await app.inject('/api/v1/crash');
  const b = isProblem(r, 500, 'internal_error');
  assert.ok(!r.body.includes('hunter2') && !r.body.includes('SELECT'));
  assert.equal(b.detail, undefined);
});

test('database outages become 503 unavailable', async () => {
  isProblem(await app.inject('/api/v1/db-down'), 503, 'unavailable');
});

test('client X-Request-Id is kept when safe and replaced when not', async () => {
  assert.equal((await app.inject({ url: '/health/live', headers: { 'x-request-id': 'billing-42:abc' } })).headers['x-request-id'], 'billing-42:abc');
  const r = await app.inject({ url: '/health/live', headers: { 'x-request-id': 'bad id\nwith newline' } });
  assert.match(String(r.headers['x-request-id']), /^req_[A-Za-z0-9_-]{16}$/);
});

test('security headers on every response; API responses are not cached', async () => {
  const r = await app.inject('/api/v1/version');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['strict-transport-security'], undefined);
  const s = await app.inject({ url: '/api/v1/version', headers: { 'x-forwarded-proto': 'https' } });
  assert.match(String(s.headers['strict-transport-security']), /max-age=31536000/);
});

test('every catalogue code maps to a 4xx/5xx status and a title', () => {
  for (const [code, [status, title]] of Object.entries(PROBLEMS)) {
    assert.ok(status >= 400 && status < 600, code); assert.ok(title.length > 3, code);
    assert.equal(new Problem(code as keyof typeof PROBLEMS).toJSON().type, `urn:fibercore:problem:${code}`);
  }
  assert.equal(toProblem('just a string').code, 'internal_error');
});
