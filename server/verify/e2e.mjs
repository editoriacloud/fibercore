/**
 * End-to-end checks of the BUILT artefact (FC-P7-001 §12).
 * Usage: node verify/e2e.mjs <dir containing server.js> <postgres url of an empty db>
 * Runs the bundle exactly as an operator would: `node server.js` from a copy
 * of dist/ with no node_modules anywhere above it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { io as ioClient } from 'socket.io-client';
import { startIdp } from '../test/helpers/oidc-idp.mjs';
import assert from 'node:assert/strict';

const [APP, DB] = process.argv.slice(2);
if (!APP || !DB) { console.error('usage: e2e.mjs <appdir> <database url>'); process.exit(2); }
const KEY = randomBytes(32).toString('base64');
const NMIG = readdirSync(join(APP, 'migrations')).filter((f) => f.endsWith('.sql')).length;
const BASE_ENV = { PATH: process.env.PATH, DATABASE_URL: DB, FC_MASTER_KEY: KEY, NODE_ENV: 'development', FC_TEST_ROUTES: 'true', FC_LEADER_RETRY_MS: '300', LOG_LEVEL: 'info', HOST: '127.0.0.1' };
const results = [];
const children = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startApp(port, extra = {}, cwd = APP, args = ['server.js']) {
  const p = spawn(process.execPath, args, { cwd, env: { ...BASE_ENV, PORT: String(port), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.logs = [];
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { p.logs.push(JSON.parse(l)); } catch { p.logs.push({ msg: l }); } } });
  p.stderr.on('data', (d) => p.logs.push({ msg: String(d) }));
  p.exited = new Promise((r) => p.on('exit', (code, sig) => { children.delete(p); r({ code, sig }); }));
  children.add(p);
  return p;
}
async function get(port, path, opts = {}) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(opts.timeout ?? 5000) });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}
async function waitReady(port, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const r = await get(port, '/health/ready', { timeout: 1000 }); if (r.status === 200) return r.body; } catch {} await sleep(150); }
  throw new Error(`port ${port} not ready in ${ms} ms`);
}
async function waitFor(fn, ms = 10_000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }
async function check(name, fn, limitMs = 60_000) {
  const t0 = Date.now();
  try { let tt; const note = await Promise.race([fn(), new Promise((_, rej) => { tt = setTimeout(() => rej(new Error(`check timed out after ${limitMs / 1000} s`)), limitMs); })]).finally(() => clearTimeout(tt)); results.push({ name, ok: true, note: note ?? '', ms: Date.now() - t0 }); console.log(`PASS ${name}${note ? ` — ${note}` : ''}`); }
  catch (e) { results.push({ name, ok: false, note: e.message }); console.log(`FAIL ${name} — ${e.stack}`); }
}
const applied = (p) => p.logs.filter((l) => l.msg === 'applied migration').length;

try {
  // 1. Two instances race on an empty database.
  const A = 3711, B = 3712;
  let a, b;
  await check('two instances start together; exactly one applies all migrations', async () => {
    a = startApp(A); b = startApp(B);
    const [ra, rb] = await Promise.all([waitReady(A), waitReady(B)]);
    assert.deepEqual([applied(a), applied(b)].sort((x, y) => x - y), [0, NMIG]);
    const waited = [a, b].some((p) => p.logs.some((l) => l.msg === 'another instance is migrating; waiting'));
    return `${NMIG} migrations applied by pid ${applied(a) ? ra.pid : rb.pid}; other ${waited ? 'waited on the advisory lock' : 'found them applied'}`;
  });

  // 2. Scheduler leadership.
  await check('exactly one scheduler leader; it fails over on SIGTERM', async () => {
    await waitFor(async () => { const s = [(await get(A, '/health/ready')).body.checks.scheduler, (await get(B, '/health/ready')).body.checks.scheduler]; return s.includes('leader'); });
    const sa = (await get(A, '/health/ready')).body.checks.scheduler, sb = (await get(B, '/health/ready')).body.checks.scheduler;
    assert.deepEqual([sa, sb].sort(), ['leader', 'standby']);
    const [leader, other, otherPort] = sa === 'leader' ? [a, b, B] : [b, a, A];
    const t0 = Date.now();
    leader.kill('SIGTERM');
    assert.equal((await leader.exited).code, 0);
    assert.ok(await waitFor(async () => (await get(otherPort, '/health/ready')).body.checks.scheduler === 'leader', 5000), 'standby never took over');
    const m = (await get(otherPort, '/metrics')).body;
    assert.match(m, /fc_scheduler_leader 1/);
    if (leader === a) a = null; else b = null;
    return `standby took over in ${Date.now() - t0} ms`;
  });

  const live = a ? A : B;
  // 3. Realtime transports.
  await check('Socket.IO works with long-polling only and with WebSocket', async () => {
    const out = [];
    for (const transports of [['polling'], ['websocket']]) {
      const s = ioClient(`http://127.0.0.1:${live}`, { path: '/api/v1/realtime', transports, reconnection: false, timeout: 5000 });
      const ev = await new Promise((res, rej) => { s.on('cloudevent', res); s.on('connect_error', rej); setTimeout(() => rej(new Error('no event')), 5000); });
      assert.equal(ev.specversion, '1.0');
      out.push(`${transports[0]}: ${s.io.engine.transport.name}`);
      s.close();
    }
    return out.join(', ');
  });

  await check('the web UI is served from the artefact: SPA fallback, hashed assets, CSP', async () => {
    const home = await fetch(`http://127.0.0.1:${live}/onus/abc?tab=events`);
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(html, /<div id="root"><\/div>/, 'built UI missing from dist/public (run npm run build at the repository root)');
    assert.match(home.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    const js = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
    const a = await fetch(`http://127.0.0.1:${live}${js}`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(a.status, 200);
    assert.match(a.headers.get('cache-control') ?? '', /immutable/);
    return `${js}, ${Math.round(Number(a.headers.get('content-length') ?? 0) / 1024)} KiB gzipped`;
  });

  await check('the API document and Swagger UI are served from the artefact, public, without planned operations', async () => {
    const r = await fetch(`http://127.0.0.1:${live}/api/v1/openapi.json`);
    assert.equal(r.status, 200);
    const spec = await r.json();
    assert.match(String(spec.openapi), /^3\.1/);
    const ops = Object.values(spec.paths).flatMap((i) => Object.values(i)).filter((o) => o && typeof o === 'object' && 'operationId' in o);
    assert.ok(ops.length > 140, `only ${ops.length} operations`);
    assert.ok(!ops.some((o) => o['x-release']), 'a planned operation was served');
    const page = await fetch(`http://127.0.0.1:${live}/api/docs/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /swagger-ui-bundle\.js/);
    assert.doesNotMatch(page.headers.get('content-security-policy') ?? 'missing', /unsafe-inline|unsafe-eval|missing/);
    const bundle = await fetch(`http://127.0.0.1:${live}/api/docs/swagger-ui-bundle.js`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(bundle.status, 200);
    return `${ops.length} operations, ${Object.keys(spec.paths).length} paths; Swagger UI ${Math.round(Number(bundle.headers.get('content-length') ?? 0) / 1024)} KiB gzipped`;
  });

  // 4. Graceful shutdown with a request in flight.
  await check('SIGTERM drains an in-flight request, then exits 0', async () => {
    const p = a ?? b;
    const slow = get(live, '/__test/slow?ms=1500');
    await sleep(300);
    p.kill('SIGTERM');
    await sleep(100);
    const refused = await get(live, '/health/live', { timeout: 1000 }).then((r) => r.status, () => 'refused');
    const r = await slow;
    assert.equal(r.status, 200);
    assert.equal(r.body.slept, 1500);
    const ex = await p.exited;
    assert.equal(ex.code, 0, JSON.stringify(p.logs.slice(-6)));
    return `in-flight request completed; new request during drain: ${refused}`;
  });

  // 5. Restart against an up-to-date database: no migrations, quick ready.
  await check('restart is a migration no-op; idle memory', async () => {
    const t0 = Date.now();
    const p = startApp(3713);
    await waitReady(3713);
    const startMs = Date.now() - t0;
    assert.equal(applied(p), 0);
    await sleep(1500);
    const rss = Number(/process_resident_memory_bytes (\d+)/.exec((await get(3713, '/metrics')).body)[1]);
    p.kill('SIGTERM'); await p.exited;
    return `ready in ${startMs} ms; idle RSS ${(rss / 1048576).toFixed(0)} MiB`;
  });

  // 5c. Several API processes on one port (FC-P10-008): connections spread
  //     over the processes, long-polling sessions reach the process that
  //     holds them, the login limit counts for the whole set, /metrics
  //     covers every process, and SIGTERM stops them all.
  await check('FC_API_PROCESSES=3: one port, long-polling across processes, shared login limit, merged metrics', async () => {
    const PORT = 3720;
    const p = startApp(PORT, { FC_API_PROCESSES: '3', FC_LOGIN_RATE_PER_MINUTE: '5' });
    await waitReady(PORT);
    // A new connection per request, so the cluster hands each to the next process.
    const fresh = (method, path, body) => new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: PORT, method, path, agent: false, headers: { 'content-type': 'application/json' } }, (res) => {
        let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }));
      });
      r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined);
    });
    const pids = new Set();
    assert.ok(await waitFor(async () => { pids.add((await fresh('GET', '/health/ready')).body.pid); return pids.size === 3; }, 15_000), `only ${pids.size} API processes answered`);
    const tenant = (await fresh('POST', '/api/v1/__test/tenants', { slug: `cl-${Date.now()}` })).body.id;
    const clients = await Promise.all(Array.from({ length: 6 }, async () => {
      const c = ioClient(`http://127.0.0.1:${PORT}`, { path: '/api/v1/realtime', transports: ['polling'], reconnection: false, agent: false, auth: { test_tenant: tenant } });
      c.events = []; c.on('cloudevent', (e) => c.events.push(e.type));
      await new Promise((res, rej) => { c.on('connect', res); c.on('connect_error', rej); });
      await new Promise((res) => c.emit('subscribe', { topics: ['job.*'] }, res));
      return c;
    }));
    const owners = new Set(clients.map((c) => c.io.engine.id.split('.')[0]));
    const job = await fresh('POST', '/api/v1/__test/jobs', { tenant_id: tenant, ms: 20 });
    assert.equal(job.status, 202);
    assert.ok(await waitFor(() => clients.every((c) => c.events.includes('job.succeeded')), 10_000), 'every long-polling client gets the event');
    for (const c of clients) c.close();
    assert.ok(owners.size >= 2, 'sessions are held by more than one process');
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await fresh('POST', '/api/v1/auth/login', { email: 'nobody@example.net', password: 'x' })).status);
    assert.deepEqual(codes.slice(0, 5), [401, 401, 401, 401, 401]);
    assert.deepEqual(codes.slice(5), [429, 429], 'the 6th attempt is refused whichever process takes it');
    const m = (await get(PORT, '/metrics')).body;
    for (const proc of ['supervisor', 'api:0', 'api:1', 'api:2', 'jobs']) assert.match(m, new RegExp(`process="${proc}"`));
    assert.equal(m.match(/^# TYPE fc_http_requests_total /gm).length, 1, 'one TYPE line per metric');
    assert.match(m, /fc_jobs_total\{process="jobs",outcome="succeeded"\} 1/);
    p.kill('SIGTERM');
    assert.equal((await p.exited).code, 0, `exit code after SIGTERM; last logs: ${JSON.stringify(p.logs.slice(-12))}`);
    // SIGTERM the moment the port answers, while children are still starting: a graceful stop every time
    // (no default kill of a child, no supervisor crash on a message to an exiting child).
    const quick = [];
    for (let i = 0; i < 5; i++) {
      const q = startApp(PORT, { FC_API_PROCESSES: '3' });
      await waitReady(PORT);
      const t0 = Date.now(); q.kill('SIGTERM');
      const e = await q.exited;
      assert.equal(e.code, 0, `stop ${i + 1} right after ready: exit ${e.code} ${e.sig ?? ''}; last logs: ${JSON.stringify(q.logs.slice(-12))}`);
      quick.push(Date.now() - t0);
    }
    return `3 API processes (pids ${[...pids].join(', ')}) and a jobs process; 6 long-polling sessions held by ${owners.size} processes all got the event; login refused from the 6th attempt; 5 stops right after ready exited 0 (longest ${Math.max(...quick)} ms)`;
  });

  // 5b. Split roles: a job enqueued through an api-only process runs in a
  //     worker-only process; its event reaches the api process's realtime
  //     client through the outbox and LISTEN/NOTIFY.
  await check('split roles: api enqueues, worker runs, event reaches the realtime client', async () => {
    const api = startApp(3715, { FC_ROLE: 'api' });
    const worker = startApp(3716, { FC_ROLE: 'worker' });
    await Promise.all([waitReady(3715), waitReady(3716)]);
    const post = async (path, body) => { const r = await fetch(`http://127.0.0.1:3715${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    const tenant = (await post('/api/v1/__test/tenants', { slug: `e2e-${Date.now()}` })).body.id;
    const s = ioClient('http://127.0.0.1:3715', { path: '/api/v1/realtime', transports: ['websocket'], reconnection: false, auth: { test_tenant: tenant } });
    await new Promise((res, rej) => { s.on('connect', res); s.on('connect_error', rej); });
    await new Promise((res) => s.emit('subscribe', { topics: ['job.*'] }, res));
    const got = new Promise((res, rej) => { s.on('cloudevent', (e) => { if (e.type === 'job.succeeded') res(e); }); setTimeout(() => rej(new Error('no job.succeeded event within 10 s')), 10_000); });
    const t0 = Date.now();
    const job = await post('/api/v1/__test/jobs', { tenant_id: tenant, ms: 50 });
    assert.equal(job.status, 202);
    const ev = await got;
    const ms = Date.now() - t0;
    s.close();
    assert.equal(ev.subject, `jobs/${job.body.id}`);
    assert.equal(ev.tenantid, tenant);
    assert.equal(ev.data.job.result.pid, worker.pid, 'job should run in the worker-only process');
    const metrics = (await get(3716, '/metrics')).body;
    assert.match(metrics, /fc_jobs_total\{outcome="succeeded"\} 1/);
    api.kill('SIGTERM'); worker.kill('SIGTERM');
    assert.equal((await api.exited).code, 0); assert.equal((await worker.exited).code, 0);
    return `job ran in worker pid ${worker.pid}; event delivered over WebSocket ${ms} ms after enqueue`;
  });

  await check('realtime is fail-closed: no events without authorization or for other tenants', async () => {
    const p = startApp(3717);
    await waitReady(3717);
    const post = async (path, body) => (await (await fetch(`http://127.0.0.1:3717${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json());
    const t1 = (await post('/api/v1/__test/tenants', { slug: `iso1-${Date.now()}` })).id;
    const t2 = (await post('/api/v1/__test/tenants', { slug: `iso2-${Date.now()}` })).id;
    const connect = async (auth) => { const c = ioClient('http://127.0.0.1:3717', { path: '/api/v1/realtime', transports: ['websocket'], reconnection: false, auth }); c.events = []; c.on('cloudevent', (e) => c.events.push(e.type)); await new Promise((r) => c.on('connect', r)); c.ack = await new Promise((r) => c.emit('subscribe', { topics: ['*'] }, r)); return c; };
    const anon = await connect({}); const other = await connect({ test_tenant: t2 }); const owner = await connect({ test_tenant: t1 });
    await sleep(200);
    await post('/api/v1/__test/jobs', { tenant_id: t1, ms: 10 });
    const end = Date.now() + 10_000; while (Date.now() < end && !owner.events.includes('job.succeeded')) await sleep(50);
    await sleep(300);
    for (const c of [anon, other, owner]) c.close();
    p.kill('SIGTERM'); await p.exited;
    assert.ok(owner.events.includes('job.succeeded'), 'owner got nothing');
    assert.deepEqual(anon.ack, { ok: false, code: 'unauthenticated' });
    assert.deepEqual(anon.events.filter((t) => t !== 'fibercore.ping'), []);
    assert.deepEqual(other.events.filter((t) => t !== 'fibercore.ping'), []);
    return 'owner received job.succeeded; anonymous and other-tenant clients received only the ping';
  });

  // 6. Configuration errors.
  await check('bad configuration exits 78 with every problem listed', async () => {
    const r = spawnSync(process.execPath, ['server.js'], { cwd: APP, env: { PATH: process.env.PATH, PORT: 'x', FC_MASTER_KEY: 'short' }, encoding: 'utf8' });
    assert.equal(r.status, 78);
    for (const s of ['PORT', 'DATABASE_URL', 'FC_MASTER_KEY must be exactly 32 bytes']) assert.ok(r.stderr.includes(s), `missing "${s}" in: ${r.stderr}`);
    return 'exit 78 (EX_CONFIG): systemd RestartPreventExitStatus stops a restart loop';
  });
  await check('*_FILE secrets work; setting both is refused', async () => {
    const d = mkdtempSync(join(APP, '..', 'sec-'));
    writeFileSync(join(d, 'db'), DB + '\n'); writeFileSync(join(d, 'key'), KEY + '\n');
    const ok = spawnSync(process.execPath, ['server.js', 'config'], { cwd: APP, env: { PATH: process.env.PATH, DATABASE_URL_FILE: join(d, 'db'), FC_MASTER_KEY_FILE: join(d, 'key') }, encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    const cfg = JSON.parse(ok.stdout);
    assert.equal(cfg.masterKey, '***'); assert.ok(!ok.stdout.includes(KEY));
    const both = spawnSync(process.execPath, ['server.js', 'config'], { cwd: APP, env: { PATH: process.env.PATH, DATABASE_URL: DB, DATABASE_URL_FILE: join(d, 'db'), FC_MASTER_KEY: KEY }, encoding: 'utf8' });
    assert.equal(both.status, 78); assert.match(both.stderr, /both set/);
    rmSync(d, { recursive: true });
    return 'config output redacts secrets';
  });

  // 7. cPanel / Passenger: the loader require()s server.js from another cwd,
  //    with its own argv, and replaces listen(). Config comes from .env.
  await check('Passenger-style load: required from another cwd, listen() intercepted, .env config', async () => {
    const app2 = mkdtempSync(join(APP, '..', 'cpanel-'));
    cpSync(APP, app2, { recursive: true });
    writeFileSync(join(app2, '.env'), `DATABASE_URL=${DB}\nFC_MASTER_KEY="${KEY}"\nNODE_ENV=development\nFC_LEADER_RETRY_MS=300\n`);
    const harness = join(app2, '..', `passenger-harness-${process.pid}.cjs`);
    writeFileSync(harness, `
      // Mimics Passenger's Node loader: defines PhusionPassenger, rewrites listen(), requires the startup file.
      const http = require('http');
      globalThis.PhusionPassenger = { configure() {}, on() {} };
      const orig = http.Server.prototype.listen;
      http.Server.prototype.listen = function (...args) { process.stdout.write(JSON.stringify({ msg: 'passenger intercepted listen', args: String(args[0] && JSON.stringify(args[0])) }) + '\\n'); return orig.call(this, 3714, '127.0.0.1', typeof args.at(-1) === 'function' ? args.at(-1) : undefined); };
      process.argv = [process.argv[0], '/usr/share/passenger/helper-scripts/node-loader.js'];
      require(${JSON.stringify(join(app2, 'server.js'))});
    `);
    const p = spawn(process.execPath, [harness], { cwd: '/', env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    const exited = new Promise((r) => p.on('exit', (code) => r(code)));
    children.add(p);
    const body = await waitReady(3714, 20_000).catch((e) => { throw new Error(`${e.message}\n${out.slice(-2000)}`); });
    assert.ok(out.includes('passenger intercepted listen'));
    assert.equal(body.checks.database, 'ok');
    p.kill('SIGTERM'); assert.equal(await exited, 0); children.delete(p);
    rmSync(app2, { recursive: true }); rmSync(harness);
    return 'started via require() with foreign argv and cwd=/; data dir resolved next to server.js';
  });

  // 8. Selftest needs no configuration.
  await check('IAM + audit + inventory + drivers + a remote collector + single sign-on: setup token from the CLI, first admin, signed-in API call, JWKS, sync direct and through a collector process with a pinned key, an OIDC sign-in and sso-disable, sealed and verified audit chain', async () => {
    const tok = spawnSync(process.execPath, ['server.js', 'setup-token'], { cwd: APP, env: BASE_ENV, encoding: 'utf8' });
    assert.equal(tok.status, 0, tok.stderr);
    const setupToken = tok.stdout.trim();
    const p = startApp(3714, { FC_DEVICE_HOST_ALLOW: '127.0.0.1', FC_PUBLIC_URL: 'http://127.0.0.1:3714' });
    await waitReady(3714);
    assert.ok(p.logs.some((l) => l.setup_token === setupToken), 'setup token logged at start');
    const post = (path, body, token) => fetch(`http://127.0.0.1:3714/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const s = await post('/setup', { setup_token: setupToken, tenant: { slug: 'e2e', name: 'E2E' }, admin: { email: 'admin@e2e.test', display_name: 'Admin', password: 'end to end passphrase 1' } });
    assert.equal(s.status, 201, await s.clone().text());
    const { access_token } = await s.json();
    const u = await fetch('http://127.0.0.1:3714/api/v1/users', { headers: { authorization: `Bearer ${access_token}` } });
    assert.equal(u.status, 200);
    assert.equal((await fetch('http://127.0.0.1:3714/api/v1/users')).status, 401);
    const j = await (await fetch('http://127.0.0.1:3714/.well-known/jwks.json')).json();
    assert.equal(j.keys[0].crv, 'Ed25519');
    // Inventory: a site, a sealed credential set and an OLT through the built artefact.
    const site = await post('/sites', { code: 'CO-1', name: 'Central Office' }, access_token);
    assert.equal(site.status, 201, await site.clone().text());
    const cred = await post('/credential-sets', { name: 'ssh', kind: 'ssh', params: { username: 'nms' }, secret: { password: 'olt-secret-123' } }, access_token);
    assert.equal(cred.status, 201);
    const credBody = await cred.text();
    assert.ok(!credBody.includes('olt-secret-123'), 'credential secret never returned');
    const olt = await post('/olts', { name: 'OLT-1', mgmt_host: '10.0.0.2', site_id: (await site.json()).id, cli_credential_id: JSON.parse(credBody).id }, access_token);
    assert.equal(olt.status, 201, await olt.clone().text());
    const models = await (await fetch('http://127.0.0.1:3714/api/v1/onu-models', { headers: { authorization: `Bearer ${access_token}` } })).json();
    assert.ok(models.data.length >= 18, 'built-in ONU models synced');
    // Drivers: the bundled OLT simulator over SSH, a connection test and a full inventory sync as jobs.
    const sim = startApp(0, {}, APP, ['server.js', 'simulate-olt', '--ssh-port', '3722']);
    assert.ok(await waitFor(() => sim.logs.some((l) => /simulated OLT ready/.test(l.msg ?? '')), 10_000), 'simulator started');
    const tc = await (await post('/olts/test-connection?wait=30', { mgmt_host: '127.0.0.1', transports: ['ssh'], ssh_port: 3722, cli_credentials: { kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } } }, access_token)).json();
    assert.equal(tc.result?.driver?.id, '@fibercore/driver-huawei', JSON.stringify(tc));
    const simCred = await (await post('/credential-sets', { name: 'sim', kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } }, access_token)).json();
    const simOlt = await (await post('/olts', { name: 'SIM-OLT', mgmt_host: '127.0.0.1', ssh_port: 3722, transports: ['ssh'], cli_credential_id: simCred.id, lifecycle: 'active' }, access_token)).json();
    const sync = await (await post(`/olts/${simOlt.id}/sync?wait=30`, {}, access_token)).json();
    assert.equal(sync.status, 'succeeded', JSON.stringify(sync));
    assert.equal(sync.result.inventory.boards, 7);
    // A remote collector process (FC-P10-009): it connects out, enrolls its key (FC-P10-012), and the next sync runs through it.
    // Its key comes from collector-keygen through FC_COLLECTOR_KEY_FILE, as a Kubernetes Secret would give it.
    const coll = await (await post('/collectors', { name: 'edge' }, access_token)).json();
    const collDir = mkdtempSync(join(tmpdir(), 'fc-e2e-collector-'));
    const keygen = spawnSync(process.execPath, ['server.js', 'collector-keygen'], { cwd: APP, env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(keygen.status, 0, keygen.stderr);
    const collKey = JSON.parse(keygen.stdout);
    assert.deepEqual(Object.keys(collKey).sort(), ['privateKey', 'publicKey', 'signPrivateKey', 'signPublicKey']);
    const keyPrint = /fingerprint: (SHA256:\S+)/.exec(keygen.stderr)?.[1];
    writeFileSync(join(collDir, 'key.json'), keygen.stdout, { mode: 0o600 });
    const cp = startApp(3716, { FC_ROLE: 'collector', FC_COLLECTOR_CORE_URL: 'http://127.0.0.1:3714', FC_COLLECTOR_TOKEN: coll.token, FC_COLLECTOR_KEY_FILE: join(collDir, 'key.json'), FC_SNMP_TRAP_PORT: '3717', FC_SNMP_TRAP_HOST: '127.0.0.1', FC_DATA_DIR: join(collDir, 'data'), FC_DEVICE_HOST_ALLOW: '127.0.0.1', DATABASE_URL: '', FC_MASTER_KEY: '' });
    try {
      const auth = { authorization: `Bearer ${access_token}` };
      const listed = async () => (await (await fetch('http://127.0.0.1:3714/api/v1/collectors', { headers: auth })).json()).data.find((c) => c.id === coll.id);
      assert.ok(await waitFor(async () => (await listed())?.capabilities?.polling === true, 15_000), 'collector connected with polling');
      assert.equal((await listed()).key_fingerprint, keyPrint, 'the core pinned the key collector-keygen made');
      assert.ok(!existsSync(join(collDir, 'data', 'collector-key.json')), 'a configured key is not written to disk');
      const stolen = await fetch('http://127.0.0.1:3714/api/v1/collector/heartbeat', { method: 'POST', headers: { authorization: `Bearer ${coll.token}`, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(stolen.status, 401, 'the token alone is refused');
      const cur = await fetch(`http://127.0.0.1:3714/api/v1/olts/${simOlt.id}`, { headers: auth });
      const patch = await fetch(`http://127.0.0.1:3714/api/v1/olts/${simOlt.id}`, { method: 'PATCH', headers: { ...auth, 'content-type': 'application/json', 'if-match': cur.headers.get('etag') }, body: JSON.stringify({ collector_id: coll.id }) });
      assert.equal(patch.status, 200, await patch.clone().text());
      const viaSync = await (await post(`/olts/${simOlt.id}/sync?wait=30`, {}, access_token)).json();
      assert.equal(viaSync.status, 'succeeded', JSON.stringify(viaSync));
      assert.equal(viaSync.result.inventory.boards, 7);
      const m = await (await fetch('http://127.0.0.1:3714/metrics')).text();
      assert.match(m, /^fc_collector_relay_calls_total [1-9]/m, 'calls went through the relay');
      assert.match(m, /^fc_collector_auth_failures_total [1-9]/m, 'the refused token-only request is counted');
    } finally { cp.kill('SIGTERM'); await cp.exited; rmSync(collDir, { recursive: true, force: true }); }
    sim.kill('SIGTERM'); await sim.exited;
    // Single sign-on (FC-P10-011): a test OpenID Connect provider, a browser-like round trip, then the break-glass CLI.
    const idp = await startIdp({ clientId: 'fc-e2e', clientSecret: 'e2e-client-secret' });
    try {
      const prov = await post('/identity-providers', { key: 'e2e-sso', name: 'E2E SSO', issuer: idp.issuer, client_id: 'fc-e2e', client_secret: 'e2e-client-secret', auto_create: true, role_mappings: [{ group: 'noc', role_key: 'noc_operator' }] }, access_token);
      assert.equal(prov.status, 201, await prov.clone().text());
      idp.next({ sub: 'e2e-sso-1', email: 'sso@e2e.test', email_verified: true, name: 'SSO User', groups: ['noc'] });
      const start = await fetch('http://127.0.0.1:3714/api/v1/auth/sso/e2e-sso/start?return_to=/alarms', { redirect: 'manual' });
      assert.equal(start.status, 302);
      const bind = /fc_sso=([^;]+)/.exec(start.headers.get('set-cookie') ?? '')?.[1];
      const back = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const cb = await fetch(back.headers.get('location'), { redirect: 'manual', headers: { cookie: `fc_sso=${bind}` } });
      assert.equal(cb.headers.get('location'), '/alarms', `callback went to ${cb.headers.get('location')}`);
      const refresh = /fc_refresh=([^;]+)/.exec(cb.headers.getSetCookie().join('\n'))?.[1];
      const rt = await (await fetch('http://127.0.0.1:3714/api/v1/auth/refresh', { method: 'POST', headers: { cookie: `fc_refresh=${refresh}`, 'x-requested-with': 'fibercore' } })).json();
      const me = await (await fetch('http://127.0.0.1:3714/api/v1/auth/me', { headers: { authorization: `Bearer ${rt.access_token}` } })).json();
      assert.equal(me.email, 'sso@e2e.test', JSON.stringify(me));
      assert.ok(me.permissions.some((x) => x.permission === 'alarm:ack'), 'role from the group');
      const off = spawnSync(process.execPath, ['server.js', 'sso-disable', 'e2e-sso'], { cwd: APP, env: BASE_ENV, encoding: 'utf8' });
      assert.equal(off.status, 0, off.stderr);
      assert.deepEqual((await (await fetch('http://127.0.0.1:3714/api/v1/auth/sso/providers')).json()).data, [], 'disabled by the CLI');
    } finally { await idp.stop(); }
    // Audit: the leader seals the chain in the background; the CLI verifies it.
    const nu = await post('/users', { email: 'noc@e2e.test', display_name: 'NOC', password: 'end to end passphrase 2' }, access_token);
    assert.equal(nu.status, 201, await nu.clone().text());
    const auditOk = await waitFor(async () => { const r = await (await fetch('http://127.0.0.1:3714/api/v1/audit-entries/verify', { headers: { authorization: `Bearer ${access_token}` } })).json(); return r.ok && r.checked >= 2 && r.unsealed === 0; }, 20_000);
    assert.ok(auditOk, 'audit chain sealed and verified by the running server');
    const av = spawnSync(process.execPath, ['server.js', 'audit-verify'], { cwd: APP, env: BASE_ENV, encoding: 'utf8' });
    assert.equal(av.status, 0, av.stdout + av.stderr);
    assert.match(av.stdout, /^ok\s+e2e: \d+ entries/m);
    const rp = spawnSync(process.execPath, ['server.js', 'reset-password', 'admin@e2e.test'], { cwd: APP, env: BASE_ENV, encoding: 'utf8' });
    assert.equal(rp.status, 0, rp.stderr);
    // Another process changed the database: the server's 30 s session cache bounds the delay.
    const t0 = Date.now();
    assert.ok(await waitFor(async () => (await fetch('http://127.0.0.1:3714/api/v1/auth/me', { headers: { authorization: `Bearer ${access_token}` } })).status === 401, 40_000), 'CLI reset ends sessions');
    p.kill('SIGTERM'); await p.exited;
    return `CLI reset took effect in the running server after ${((Date.now() - t0) / 1000).toFixed(0)} s`;
  }, 120_000);

  // External key stores (FC-P10-014), against a real Vault and an AWS KMS emulator when they are installed.
  const onPath = (bin) => (process.env.PATH ?? '').split(':').some((d) => d && existsSync(join(d, bin)));
  const cli = (args, env, input) => spawnSync(process.execPath, ['server.js', ...args], { cwd: APP, env: { ...BASE_ENV, ...env }, encoding: 'utf8', input });
  /** The wrapped key starts the server; key-status proves it is the same key; then the key store refuses and is gone. */
  async function kmsCheck(env, refuse, stop, afterWrap = () => {}) {
    const w = cli(['kms-wrap'], env, KEY);
    assert.equal(w.status, 0, w.stderr);
    const wrapped = w.stdout.trim();
    assert.match(wrapped, /^kms:/);
    assert.equal(wrapped.includes(KEY), false);
    afterWrap();
    const run = { ...env, FC_MASTER_KEY: wrapped };
    const st = cli(['key-status', '--check'], run);
    assert.equal(st.status, 0, `the unwrapped key opens every stored value: ${st.stdout}${st.stderr}`);
    const p = startApp(3719, run);
    await waitReady(3719);
    const line = p.logs.find((l) => l.msg === 'master key unwrapped');
    assert.ok(line && line.kms === env.FC_KMS, 'start-up logs the unwrap');
    p.kill('SIGTERM'); await p.exited;
    const cfg = cli(['config'], run);
    assert.equal(cfg.status, 0, cfg.stderr);
    assert.equal(cfg.stdout.includes(KEY), false, 'config never prints the key');
    const denied = cli(['config'], { ...run, ...refuse });
    assert.equal(denied.status, 78, `a refusal is a configuration error: ${denied.stderr}`);
    assert.match(denied.stderr, /could not be unwrapped/);
    const mig = cli(['migrate'], { ...run, ...refuse });
    assert.equal(mig.status, 0, `migrate never asks the key store: ${mig.stderr}`);
    await stop();
    const t0 = Date.now();
    const gone = cli(['config'], run);
    assert.equal(gone.status, 69, `an unreachable key store is EX_UNAVAILABLE: ${gone.stderr}`);
    return { ms: line.ms, retriedFor: Date.now() - t0 };
  }
  if (onPath('vault')) {
    await check('external key store: HashiCorp Vault Transit with AppRole (real Vault dev server)', async () => {
      const vaultEnv = { PATH: process.env.PATH, VAULT_ADDR: 'http://127.0.0.1:8209', VAULT_TOKEN: 'e2e-root' };
      const v = spawn('vault', ['server', '-dev', '-dev-root-token-id=e2e-root', '-dev-listen-address=127.0.0.1:8209'], { stdio: 'ignore', env: vaultEnv });
      children.add(v);
      const vault = (...a) => { const r = spawnSync('vault', a, { env: vaultEnv, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
      assert.ok(await waitFor(() => spawnSync('vault', ['status'], { env: vaultEnv }).status === 0, 15_000), 'vault dev server up');
      vault('secrets', 'enable', 'transit'); vault('write', '-f', 'transit/keys/fibercore');
      const dir = mkdtempSync(join(tmpdir(), 'fc-e2e-vault-'));
      writeFileSync(join(dir, 'policy.hcl'), 'path "transit/encrypt/fibercore" { capabilities = ["update"] }\npath "transit/decrypt/fibercore" { capabilities = ["update"] }\n');
      vault('policy', 'write', 'fibercore', join(dir, 'policy.hcl'));
      vault('auth', 'enable', 'approle'); vault('write', 'auth/approle/role/fibercore', 'token_policies=fibercore', 'token_ttl=5m');
      const roleId = vault('read', '-field=role_id', 'auth/approle/role/fibercore/role-id');
      writeFileSync(join(dir, 'secret-id'), vault('write', '-f', '-field=secret_id', 'auth/approle/role/fibercore/secret-id'), { mode: 0o600 });
      const env = { FC_KMS: 'vault-transit', FC_KMS_KEY: 'transit/fibercore', VAULT_ADDR: 'http://127.0.0.1:8209', FC_VAULT_ROLE_ID: roleId, FC_VAULT_SECRET_ID_FILE: join(dir, 'secret-id') };
      // The Transit key is rotated after wrapping: a value wrapped with v1 still unwraps.
      const r = await kmsCheck(env, { FC_VAULT_ROLE_ID: 'not-a-role' }, async () => { v.kill('SIGTERM'); await new Promise((x) => v.on('exit', x)); }, () => vault('write', '-f', 'transit/keys/fibercore/rotate'));
      rmSync(dir, { recursive: true, force: true });
      return `unwrapped at start in ${r.ms} ms after a Transit key rotation; a wrong AppRole exits 78 (migrate still runs); Vault stopped exits 69 after ${(r.retriedFor / 1000).toFixed(0)} s of retries`;
    }, 120_000);
  } else console.log('SKIP external key store: Vault (no vault binary on PATH)');
  if (onPath('moto_server')) {
    await check('external key store: AWS KMS through the moto emulator', async () => {
      const m = spawn('moto_server', ['-p', '5011'], { stdio: 'ignore' });
      children.add(m);
      assert.ok(await waitFor(async () => { try { await fetch('http://127.0.0.1:5011/'); return true; } catch { return false; } }, 15_000), 'moto up');
      const aws = { AWS_REGION: 'eu-west-1', AWS_ENDPOINT_URL_KMS: 'http://127.0.0.1:5011', AWS_ACCESS_KEY_ID: 'AKIDE2E', AWS_SECRET_ACCESS_KEY: 'e2e' };
      // Create the key with FiberCore's own signer (moto accepts any credentials).
      const { signV4 } = await import('../src/platform/kms/aws.ts');
      const body = JSON.stringify({ Description: 'fibercore e2e' });
      const h = signV4({ method: 'POST', url: 'http://127.0.0.1:5011/', headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'TrentService.CreateKey' }, body, region: 'eu-west-1', service: 'kms', creds: { accessKeyId: 'AKIDE2E', secretAccessKey: 'e2e' } });
      const arn = (await (await fetch('http://127.0.0.1:5011/', { method: 'POST', headers: h, body })).json()).KeyMetadata.Arn;
      const r = await kmsCheck({ FC_KMS: 'aws-kms', FC_KMS_KEY: arn, ...aws }, { FC_KMS_KEY: arn.replace(/key\/.*/, 'key/00000000-0000-0000-0000-000000000000') }, async () => { m.kill('SIGTERM'); await new Promise((x) => m.on('exit', x)); });
      return `unwrapped at start in ${r.ms} ms; another key exits 78 (migrate still runs); the endpoint gone exits 69`;
    }, 120_000);
  } else console.log('SKIP external key store: AWS KMS (no moto_server on PATH)');

  await check('field recording: driver-record reads a ZTE OLT over SSH, hides customer data, and driver-replay matches', async () => {
    const sim = startApp(0, {}, APP, ['server.js', 'simulate-olt', '--vendor', 'zte', '--ssh-port', '3724', '--onus', '10']);
    assert.ok(await waitFor(() => sim.logs.some((l) => /simulated OLT ready/.test(l.msg ?? '')), 10_000), 'simulator started');
    const dir = mkdtempSync(join(tmpdir(), 'fc-e2e-rec-'));
    const file = join(dir, 'c320.json');
    const env = { DATABASE_URL: '', FC_MASTER_KEY: '', FC_DEVICE_HOST_ALLOW: '127.0.0.1', FC_RECORD_PASSWORD: 'admin' };
    const r = cli(['driver-record', '--host', '127.0.0.1', '--ssh-port', '3724', '--user', 'admin', '--simulator', '--out', file], env);
    sim.kill('SIGTERM'); await sim.exited;
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /15\/15 operations worked/);
    const text = readFileSync(file, 'utf8');
    for (const s of ['C0FFEE', 'Cust 2001', 'Shop 12']) assert.equal(text.includes(s), false, `${s} is not in the recording`);
    const rec = JSON.parse(text);
    assert.equal(rec.source.driver.id, '@fibercore/driver-zte');
    assert.ok(rec.cli.every((c) => /^(show|display) /.test(c.command)), 'only read commands were sent');
    const same = cli(['driver-replay', file], {});
    assert.equal(same.status, 0, same.stdout + same.stderr);
    rec.expected.find((e) => e.op === 'inventory.readOnus').result[0].admin_up = !rec.expected.find((e) => e.op === 'inventory.readOnus').result[0].admin_up;
    writeFileSync(file, JSON.stringify(rec));
    const diff = cli(['driver-replay', file], {});
    assert.equal(diff.status, 1);
    assert.match(diff.stdout, /differs: inventory.readOnus: result differs at \[0\]\.admin_up/);
    rmSync(dir, { recursive: true, force: true });
    return `${rec.cli.length} commands, ${Object.values(rec.anonymised).reduce((x, y) => x + y, 0)} values replaced, no customer data left; replay identical, a changed result reported`;
  });

  await check('master-key rotation: rotate-key re-wraps everything, then the old key can go', async () => {
    const NEW = randomBytes(32).toString('base64');
    const run = (args, env) => spawnSync(process.execPath, ['server.js', ...args], { cwd: APP, env: { ...BASE_ENV, ...env }, encoding: 'utf8' });
    const dataDir = mkdtempSync(join(tmpdir(), 'fc-e2e-rotate-'));
    const withDump = spawnSync('pg_dump', ['--version']).status === 0;
    if (withDump) { const b = run(['backup', '--without-telemetry'], { FC_DATA_DIR: dataDir }); assert.equal(b.status, 0, b.stderr); }
    const st0 = run(['key-status', '--check']);
    assert.equal(st0.status, 0, st0.stdout + st0.stderr);
    const only = run(['key-status', '--check'], { FC_MASTER_KEY: NEW });
    assert.equal(only.status, 1, 'a new key alone: values remain under the old one');
    assert.match(only.stdout, /does not hold/);
    const rot = run(['rotate-key'], { FC_MASTER_KEY: NEW, FC_MASTER_KEY_PREVIOUS: KEY, FC_DATA_DIR: dataDir });
    assert.equal(rot.status, 0, rot.stdout + rot.stderr);
    const n = Number(/re-wrapping (\d+) value/.exec(rot.stdout)?.[1]);
    assert.ok(n >= 3, rot.stdout);
    const st = run(['key-status', '--check', '--json'], { FC_MASTER_KEY: NEW, FC_DATA_DIR: dataDir });
    assert.equal(st.status, 0, st.stdout + st.stderr);
    assert.equal(JSON.parse(st.stdout).remaining, 0);
    if (withDump) {
      const file = readdirSync(join(dataDir, 'backups'))[0];
      const dec = spawnSync(process.execPath, ['server.js', 'backup-decrypt', join(dataDir, 'backups', file), join(dataDir, 'plain.dump')], { cwd: APP, env: { PATH: process.env.PATH, FC_MASTER_KEY: NEW }, encoding: 'utf8' });
      assert.equal(dec.status, 0, dec.stderr);
    }
    // The server runs on the new key alone.
    const p = startApp(3718, { FC_MASTER_KEY: NEW });
    await waitReady(3718);
    p.kill('SIGTERM'); await p.exited;
    rmSync(dataDir, { recursive: true, force: true });
    return `${n} values re-wrapped${withDump ? ', backup header included' : ''}; served on the new key alone`;
  }, 120_000);

  await check('selftest runs with an empty environment', async () => {
    const r = spawnSync(process.execPath, ['server.js', 'selftest'], { cwd: APP, env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout.trim().split('\n').map((l) => l.replace(/\s+/, ': ')).join('; ');
  });
} finally {
  for (const c of children) c.kill('SIGKILL');
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} end-to-end checks passed`);
writeFileSync(join(APP, '..', 'e2e-results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
