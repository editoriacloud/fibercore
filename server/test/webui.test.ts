// The web UI is served same-origin with SPA fallback, caching and CSP (FC-P9-001 §3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { installErrorHandling } from '../src/platform/errors.ts';
import { installWebUi, uiCsp, UI_CSP, UI_PERMISSIONS } from '../src/platform/webui.ts';
import { loadConfig } from '../src/platform/config.ts';

function appWith(files: Record<string, string> | null, imgOrigins: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'fc-ui-'));
  if (files) for (const [p, c] of Object.entries(files)) { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), c); }
  const app = Fastify();
  installErrorHandling(app);
  app.get('/api/v1/version', async () => ({ ok: true }));
  const info = installWebUi(app, dir, { imgOrigins });
  return { app, info };
}

const big = 'console.log("x");\n'.repeat(200);

test('index.html, hashed assets, gzip, SPA fallback, 404s', async () => {
  const { app, info } = appWith({ 'index.html': '<!doctype html><div id="root"></div>', 'assets/index-abc123.js': big, 'favicon.svg': '<svg/>' });
  assert.deepEqual(info, { files: 3, built: true });
  const home = await app.inject('/');
  assert.equal(home.statusCode, 200);
  assert.match(home.headers['content-type'] as string, /text\/html/);
  assert.equal(home.headers['content-security-policy'], UI_CSP);
  assert.doesNotMatch(UI_CSP, /unsafe-inline|unsafe-eval/);
  assert.equal(home.headers['permissions-policy'], UI_PERMISSIONS);
  assert.equal(home.headers['cache-control'], 'no-cache');
  const deep = await app.inject('/onus/0192?tab=events');
  assert.equal(deep.statusCode, 200, 'client routes get index.html');
  assert.equal(deep.body, home.body);
  const js = await app.inject({ url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'gzip, br' } });
  assert.equal(js.statusCode, 200);
  assert.equal(js.headers['content-encoding'], 'gzip');
  assert.equal(js.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.match(js.headers['content-type'] as string, /javascript/);
  const plain = await app.inject('/assets/index-abc123.js');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body, big);
  const again = await app.inject({ url: '/assets/index-abc123.js', headers: { 'if-none-match': js.headers.etag as string } });
  assert.equal(again.statusCode, 304);
  assert.equal((await app.inject('/assets/index-old999.js')).statusCode, 404, 'a missing hashed asset is never index.html');
  assert.equal((await app.inject('/robots.txt')).statusCode, 404);
  const api = await app.inject('/api/v1/nope');
  assert.equal(api.statusCode, 404);
  assert.match(api.headers['content-type'] as string, /problem\+json/);
  assert.equal((await app.inject('/api/v1/version')).json().ok, true);
  assert.ok((await app.inject('/%E0%A4%A')).statusCode < 500, 'a malformed path is a client error, not a crash');
  assert.equal((await app.inject('/../../etc/passwd')).statusCode, 200, 'traversal only ever yields index.html');
  assert.equal((await app.inject('/../../etc/passwd')).body, home.body);
});

test('without a built UI the server still answers with a notice', async () => {
  const { app, info } = appWith(null);
  assert.equal(info.built, false);
  const r = await app.inject('/');
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /npm run build/);
});

test('the map tile server: config check and the CSP image source (FC-P9-004)', async () => {
  const env = { DATABASE_URL: 'postgres://x@localhost/x', FC_MASTER_KEY: Buffer.alloc(32, 1).toString('base64'), NODE_ENV: 'test' };
  const load = (extra: Record<string, string>) => loadConfig({ env: { ...env, ...extra }, appDir: '/nonexistent', fileExists: () => false });
  assert.deepEqual(load({}).map, { tileUrl: null, attribution: null });
  assert.equal(load({ FC_MAP_TILE_URL: 'https://tiles.example.net/{z}/{x}/{y}.png', FC_MAP_ATTRIBUTION: '© OpenStreetMap contributors' }).map.attribution, '© OpenStreetMap contributors');
  assert.throws(() => load({ FC_MAP_TILE_URL: 'http://tiles.example.net/{z}/{x}/{y}.png' }), /FC_MAP_TILE_URL/);
  assert.throws(() => load({ FC_MAP_TILE_URL: 'https://tiles.example.net/tile.png' }), /FC_MAP_TILE_URL/);
  assert.equal(uiCsp(), UI_CSP);
  assert.match(uiCsp(['https://tiles.example.net']), /img-src 'self' data: blob: https:\/\/tiles\.example\.net;/);
  const { app } = appWith({ 'index.html': '<!doctype html>' }, ['https://tiles.example.net']);
  assert.match((await app.inject('/')).headers['content-security-policy'] as string, /img-src [^;]*https:\/\/tiles\.example\.net/);
});
