/**
 * End-to-end checks of the BUILT artefact (FC-P7-001 §12).
 * Usage: node verify/e2e.mjs <dir containing server.js> <postgres url of an empty db>
 * Runs the bundle exactly as an operator would: `node server.js` from a copy
 * of dist/ with no node_modules anywhere above it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { io as ioClient } from 'socket.io-client';
import assert from 'node:assert/strict';

const [APP, DB] = process.argv.slice(2);
if (!APP || !DB) { console.error('usage: e2e.mjs <appdir> <database url>'); process.exit(2); }
const KEY = randomBytes(32).toString('base64');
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
async function check(name, fn) {
  const t0 = Date.now();
  try { const note = await fn(); results.push({ name, ok: true, note: note ?? '', ms: Date.now() - t0 }); console.log(`PASS ${name}${note ? ` — ${note}` : ''}`); }
  catch (e) { results.push({ name, ok: false, note: e.message }); console.log(`FAIL ${name} — ${e.stack}`); }
}
const applied = (p) => p.logs.filter((l) => l.msg === 'applied migration').length;

try {
  // 1. Two instances race on an empty database.
  const A = 3711, B = 3712;
  let a, b;
  await check('two instances start together; exactly one applies the 13 migrations', async () => {
    a = startApp(A); b = startApp(B);
    const [ra, rb] = await Promise.all([waitReady(A), waitReady(B)]);
    assert.deepEqual([applied(a), applied(b)].sort(), [0, 13]);
    const waited = [a, b].some((p) => p.logs.some((l) => l.msg === 'another instance is migrating; waiting'));
    return `applied by pid ${applied(a) ? ra.pid : rb.pid}; other ${waited ? 'waited on the advisory lock' : 'found them applied'}`;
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
