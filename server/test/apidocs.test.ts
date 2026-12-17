// The API document and Swagger UI are served from the artefact, public, with a strict CSP (FC-P10-001).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { installErrorHandling } from '../src/platform/errors.ts';
import { apiDocsRoutes, DOCS_CSP } from '../src/modules/apidocs/index.ts';

async function appWith(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'fc-docs-'));
  for (const [p, c] of Object.entries(files)) writeFileSync(join(dir, p), c);
  const app = Fastify();
  installErrorHandling(app);
  const r = apiDocsRoutes(dir);
  await app.register(r.api, { prefix: '/api/v1' });
  await app.register(r.root);
  return app;
}

test('openapi.json and the reference page are served; nothing else in the folder is reachable by a crafted name', async () => {
  const doc = JSON.stringify({ openapi: '3.1.0', paths: { '/x': { get: { operationId: 'x' } } }, pad: 'p'.repeat(4000) });
  const app = await appWith({ 'openapi.json': doc, 'index.html': '<!doctype html><script src="swagger-ui-bundle.js"></script>', 'swagger-ui-bundle.js': 'x'.repeat(5000) });
  const j = await app.inject({ url: '/api/v1/openapi.json', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(j.statusCode, 200);
  assert.match(j.headers['content-type'] as string, /application\/json/);
  assert.equal(j.headers['content-encoding'], 'gzip');
  const again = await app.inject({ url: '/api/v1/openapi.json', headers: { 'if-none-match': j.headers.etag as string } });
  assert.equal(again.statusCode, 304);
  const redirect = await app.inject('/api/docs');
  assert.equal(redirect.statusCode, 301);
  assert.equal(redirect.headers.location, '/api/docs/');
  const page = await app.inject('/api/docs/');
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['content-security-policy'], DOCS_CSP);
  assert.doesNotMatch(DOCS_CSP, /unsafe-inline|unsafe-eval/);
  assert.equal((await app.inject('/api/docs/swagger-ui-bundle.js')).statusCode, 200);
  for (const bad of ['/api/docs/..%2Fetc%2Fpasswd', '/api/docs/openapi.json', '/api/docs/nope.js']) assert.equal((await app.inject(bad)).statusCode, 404, bad);
});

test('without a built document the API answers a clear 404 problem', async () => {
  const app = await appWith({});
  const r = await app.inject('/api/v1/openapi.json');
  assert.equal(r.statusCode, 404);
  assert.match(r.json().detail, /not built into this artefact/);
});
