#!/usr/bin/env node
/**
 * FiberCore fleet load test (FC-P10-006). Measures a running server against the
 * SRS scale and performance targets (G6, NFR-SCAL-001, NFR-PERF-001/002/004/006)
 * with simulated OLTs:
 *
 *   1. starts simulated OLT fleets (`simulate-olt --olts N`), Huawei and ZTE;
 *   2. onboards every OLT through the API (create, sync, import its ONUs);
 *   3. soaks: the server's own scheduler polls status and optical levels while
 *      readers call the API at a fixed concurrency (latency per endpoint);
 *   4. bursts: a short high-concurrency read phase (throughput);
 *   5. reads the job, telemetry and size figures from the database and writes
 *      report.json and report.md.
 *
 * The server must already run (any deployment shape: one process, or split
 * api/worker roles) with FC_DEVICE_HOST_ALLOW covering the simulator host, and
 * be set up (first admin). Plain Node 22, no dependencies beyond the server's
 * own `pg`. Usage: node load/run.mjs --help
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', 'package.json'));
const pg = require('pg');

const HELP = `node load/run.mjs [options]
  --url URL               server base URL (default http://127.0.0.1:3000)
  --email E --password P  an administrator's sign-in (or FC_LOAD_EMAIL / FC_LOAD_PASSWORD)
  --database-url URL      database the server uses, for the measurements (or DATABASE_URL)
  --huawei N --zte N      simulated OLTs of each vendor (default 400 and 100)
  --onus N                ONUs per OLT (default 200)
  --base-port P           first simulator SSH port (default 20000; keep the fleet below 32768, where Linux
                          starts giving out ports for outgoing connections)
  --server JS             server.js that runs the simulators (default ../dist/server.js)
  --key-dir DIR           simulator SSH host keys; reuse the same folder for later runs against the same OLTs,
                          or FiberCore refuses the changed keys (default OUT/simulator-keys)
  --chaos                 each simulated OLT changes one ONU's state every 15 s
  --soak-minutes M        polling and API reads (default 15)
  --readers N             concurrent API readers during the soak (default 8; 0 measures polling alone)
  --burst-seconds S       high-concurrency read phase (default 30; 0 skips it)
  --burst-readers N       concurrent readers in the burst (default 64)
  --status-interval S     status poll interval set on every OLT (default 120, the product default)
  --optical-interval S    optical poll interval set on every OLT (default 900)
  --skip-onboard          reuse OLTs named LOAD-* that already exist
  --server-pids P,P       server process ids, for CPU accounting (each role's process when split)
  --metrics-urls U,U      /metrics of each server process (default URL/metrics)
  --warmup-max-minutes M  after onboarding, wait at most M minutes for every OLT's first status poll and an
                          empty poll queue before the soak starts (default 20); the time it took is reported
  --out DIR               where report.json and report.md go (default ./load-report)`;

const argv = process.argv.slice(2);
if (argv.includes('--help')) { console.log(HELP); process.exit(0); }
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const num = (n, d) => Number(arg(n, d));
const o = {
  url: arg('url', 'http://127.0.0.1:3000').replace(/\/$/, ''),
  email: arg('email', process.env.FC_LOAD_EMAIL), password: arg('password', process.env.FC_LOAD_PASSWORD),
  databaseUrl: arg('database-url', process.env.DATABASE_URL),
  huawei: num('huawei', 400), zte: num('zte', 100), onus: num('onus', 200), basePort: num('base-port', 20000),
  server: resolve(arg('server', join(here, '..', 'dist', 'server.js'))), chaos: argv.includes('--chaos'),
  soakMin: num('soak-minutes', 15), readers: num('readers', 8), burstS: num('burst-seconds', 30), burstReaders: num('burst-readers', 64),
  statusS: num('status-interval', 120), opticalS: num('optical-interval', 900), skipOnboard: argv.includes('--skip-onboard'),
  out: resolve(arg('out', 'load-report')),
  serverPids: (arg('server-pids', '') ?? '').split(',').filter(Boolean).map(Number),
  metricsUrls: (arg('metrics-urls', '') ?? '').split(',').filter(Boolean),
  warmupMax: num('warmup-max-minutes', 20),
  keyDir: arg('key-dir'),
};
if (!o.metricsUrls.length) o.metricsUrls.push(`${o.url}/metrics`);
if (o.basePort + o.huawei + o.zte > 32768) { console.error('the simulator ports must stay below 32768 (outgoing connections use the ports above): lower --base-port'); process.exit(64); }
if (!o.email || !o.password || !o.databaseUrl) { console.error('--email, --password and --database-url are required (see --help)'); process.exit(64); }

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const round = (x, d = 0) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);

// ---------------------------------------------------------------------------
// API client: signs in, signs in again when the access token expires
// ---------------------------------------------------------------------------
let token = null;
async function signIn() {
  const r = await fetch(`${o.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: o.email, password: o.password }) });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  token = (await r.json()).access_token;
}
async function api(method, path, body, retry = true) {
  const r = await fetch(`${o.url}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401 && retry) { await signIn(); return api(method, path, body, false); }
  const text = await r.text();
  const json = text ? JSON.parse(text) : null;
  if (!r.ok) throw Object.assign(new Error(`${method} ${path}: ${r.status} ${json?.detail ?? text}`), { status: r.status });
  return json;
}
/** Runs `fn` over items with at most `n` at a time. */
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// ---------------------------------------------------------------------------
// Simulators
// ---------------------------------------------------------------------------
const children = [];
function startFleet(vendor, count, port) {
  if (!count) return Promise.resolve();
  return new Promise((ok, fail) => {
    const keyDir = o.keyDir ? resolve(o.keyDir) : join(o.out, 'simulator-keys');
    const c = spawn(process.execPath, [o.server, 'simulate-olt', '--vendor', vendor, '--olts', String(count), '--onus', String(o.onus), '--ssh-port', String(port), '--key-dir', keyDir, ...(o.chaos ? ['--chaos'] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(c);
    c.stdout.on('data', (d) => { if (/simulated OLT ready/.test(String(d))) { log(String(d).trim()); ok(); } });
    c.once('exit', (code) => { stopAll(); fail(new Error(`${vendor} simulator exited with ${code}`)); });
  });
}
function stopAll() { for (const c of children) if (c.exitCode === null) c.kill('SIGTERM'); }
process.once('SIGINT', () => { stopAll(); process.exit(130); });

// ---------------------------------------------------------------------------
// Database measurements (system context: the measurements span the tenant)
// ---------------------------------------------------------------------------
const db = new pg.Pool({ connectionString: o.databaseUrl, max: 2, application_name: 'fibercore-load' });
async function q(text, params = []) {
  const c = await db.connect();
  try { await c.query('BEGIN'); await c.query("SET LOCAL fc.system = 'on'"); const r = await c.query(text, params); await c.query('COMMIT'); return r.rows; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

// ---------------------------------------------------------------------------
// Server metrics sampled during the run
// ---------------------------------------------------------------------------
const samples = [];
async function sampleMetrics() {
  for (const url of o.metricsUrls) {
    try {
      const t = await (await fetch(url)).text();
      const v = (re) => { const m = t.match(re); return m ? Number(m[1]) : null; };
      samples.push({ url, at: Date.now(), rss: v(/^process_resident_memory_bytes (\S+)/m), poolWaiting: v(/^fc_db_pool_connections\{state="waiting"\} (\S+)/m), poolTotal: v(/^fc_db_pool_connections\{state="total"\} (\S+)/m) });
    } catch { /* the endpoint may be protected; the report says so */ }
  }
}

// ---------------------------------------------------------------------------
// CPU accounting (Linux /proc): cores used per component over a window
// ---------------------------------------------------------------------------
const TICK = 100; // USER_HZ on Linux
const procTicks = (pid) => { try { const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); const r = f.slice(f.lastIndexOf(')') + 2).split(' '); return Number(r[11]) + Number(r[12]); } catch { return 0; } };
function cpuSnapshot() {
  const host = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  return {
    at: Date.now(), hostBusy: host.reduce((a, b) => a + b, 0) - host[3] - host[4], // all but idle and iowait
    server: o.serverPids.reduce((n, p) => n + procTicks(p), 0),
    simulators: children.reduce((n, c) => n + procTicks(c.pid), 0),
    harness: procTicks(process.pid),
  };
}
function cpuUse(a, b) {
  const s = (b.at - a.at) / 1000;
  const cores = (k) => round((b[k] - a[k]) / TICK / s, 2);
  // PostgreSQL backends come and go with pooled connections, and an exited process's CPU time is gone from /proc,
  // so PostgreSQL's share is what the host spent beyond the processes measured here (other host activity included).
  const known = (b.server - a.server) + (b.simulators - a.simulators) + (b.harness - a.harness);
  return { seconds: round(s), host_cores_busy: cores('hostBusy'), server_cores: o.serverPids.length ? cores('server') : null, postgres_and_other_cores: o.serverPids.length ? round((b.hostBusy - a.hostBusy - known) / TICK / s, 2) : null, simulator_cores: cores('simulators'), harness_cores: cores('harness') };
}

// ---------------------------------------------------------------------------
// 1–2. Fleet and onboarding
// ---------------------------------------------------------------------------
const report = { started_at: new Date().toISOString(), options: { ...o, password: undefined, databaseUrl: undefined }, host: {}, phases: {} };
mkdirSync(o.out, { recursive: true });
await signIn();
const version = await (await fetch(`${o.url}/api/v1/version`)).json();
report.host = { server_version: version.version, node: version.node, roles: version.roles, cpus: (await import('node:os')).cpus().length, memory_gib: round((await import('node:os')).totalmem() / 2 ** 30, 1) };

log(`starting ${o.huawei} Huawei and ${o.zte} ZTE simulated OLTs with ${o.onus} ONUs each`);
await startFleet('huawei', o.huawei, o.basePort);
await startFleet('zte', o.zte, o.basePort + o.huawei);
const fleet = [
  ...Array.from({ length: o.huawei }, (_, k) => ({ name: `LOAD-H-${String(k + 1).padStart(4, '0')}`, port: o.basePort + k })),
  ...Array.from({ length: o.zte }, (_, k) => ({ name: `LOAD-Z-${String(k + 1).padStart(4, '0')}`, port: o.basePort + o.huawei + k })),
];
const metricTimer = setInterval(() => void sampleMetrics(), 10_000);

const settings = { status_interval_s: o.statusS, optical_interval_s: o.opticalS };
let olts;
if (!o.skipOnboard) {
  const t0 = Date.now();
  const cred = await api('POST', '/credential-sets', { name: `load-${Date.now()}`, kind: 'ssh', params: { username: 'admin' }, secret: { password: 'admin' } });
  const jobs = [];
  const failures = [];
  await pool(fleet, 8, async (f) => {
    try {
      const olt = await api('POST', '/olts', { name: f.name, mgmt_host: '127.0.0.1', ssh_port: f.port, transports: ['ssh'], cli_credential_id: cred.id, lifecycle: 'active', driver_settings: f.name.startsWith('LOAD-Z') ? { ...settings, default_onu_type: 'ZTE-F660' } : settings });
      jobs.push((await api('POST', `/olts/${olt.id}/sync`, { import_onus: true })).id);
    } catch (e) { failures.push(`${f.name}: ${e.message}`); }
  });
  log(`${jobs.length} OLTs created in ${round((Date.now() - t0) / 1000)} s; waiting for their syncs`);
  let open = new Set(jobs);
  while (open.size) {
    await sleep(5000);
    const rows = await q('SELECT id::text, status FROM ops.job WHERE id = ANY($1::uuid[])', [[...open]]);
    for (const r of rows) if (!['queued', 'running'].includes(r.status)) open.delete(r.id);
    log(`syncs open: ${open.size}`);
  }
  const sync = (await q(`SELECT count(*) FILTER (WHERE status LIKE 'succeeded%')::int AS ok, count(*) FILTER (WHERE status NOT LIKE 'succeeded%')::int AS failed,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at)) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at)) AS p95,
      max(extract(epoch FROM finished_at - started_at)) AS max FROM ops.job WHERE id = ANY($1::uuid[])`, [jobs]))[0];
  const onus = (await q("SELECT count(*)::int AS n FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id WHERE o.name LIKE 'LOAD-%' AND u.deleted_at IS NULL AND o.deleted_at IS NULL"))[0].n;
  const seconds = (Date.now() - t0) / 1000;
  report.phases.onboarding = { olts_created: jobs.length, create_failures: failures.slice(0, 20), syncs_succeeded: sync.ok, syncs_failed: sync.failed, sync_seconds_p50: round(sync.p50, 1), sync_seconds_p95: round(sync.p95, 1), sync_seconds_max: round(sync.max, 1), onus_imported: onus, seconds: round(seconds), onus_per_second: round(onus / seconds) };
  log('onboarding', report.phases.onboarding);
}
olts = await q("SELECT id::text, name FROM inv.olt WHERE name LIKE 'LOAD-%' AND deleted_at IS NULL");
const fleetOnus = (await q("SELECT count(*)::int AS n FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id WHERE o.name LIKE 'LOAD-%' AND u.deleted_at IS NULL AND o.deleted_at IS NULL"))[0].n;
const allOnus = (await q('SELECT count(*)::int AS n FROM inv.onu WHERE deleted_at IS NULL'))[0].n;
const allOlts = (await q('SELECT count(*)::int AS n FROM inv.olt WHERE deleted_at IS NULL'))[0].n;
report.fleet = { load_olts: olts.length, load_onus: fleetOnus, installation_olts: allOlts, installation_onus: allOnus };
log('fleet', report.fleet);
// Warm-up: the first status poll of a newly imported OLT changes every ONU from unknown (a storm by design).
// Wait until every OLT has been polled successfully since this run began and the queue is empty, so the soak
// measures the steady state (and a fleet that cannot be polled stops here instead of being measured).
{
  const t0 = Date.now();
  const cpu0 = cpuSnapshot();
  for (;;) {
    const r = (await q(`SELECT (SELECT count(DISTINCT j.olt_id) FROM ops.job j JOIN inv.olt o ON o.id = j.olt_id WHERE o.name LIKE 'LOAD-%' AND j.kind = 'olt.poll_status' AND j.status LIKE 'succeeded%' AND j.finished_at > $1)::int AS polled,
        (SELECT count(*) FROM ops.job j JOIN inv.olt o ON o.id = j.olt_id WHERE o.name LIKE 'LOAD-%' AND j.status = 'queued' AND j.run_after <= now() - interval '15 seconds')::int AS backlog`, [new Date(t0)]))[0];
    if (r.polled >= olts.length && r.backlog === 0) { report.phases.warmup = { seconds: round((Date.now() - t0) / 1000), olts_polled: r.polled, cpu: cpuUse(cpu0, cpuSnapshot()) }; break; }
    if (Date.now() - t0 > o.warmupMax * 60_000) { report.phases.warmup = { seconds: round((Date.now() - t0) / 1000), olts_polled: r.polled, backlog: r.backlog, gave_up: true, cpu: cpuUse(cpu0, cpuSnapshot()) }; break; }
    log(`warm-up: ${r.polled}/${olts.length} OLTs polled once, ${r.backlog} jobs waiting over 15 s`);
    await sleep(10_000);
  }
  log('warm-up', report.phases.warmup);
}
const someOnus = (await q("SELECT u.id::text, u.serial_number, u.olt_id::text FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id WHERE o.name LIKE 'LOAD-%' AND u.deleted_at IS NULL ORDER BY random() LIMIT 500"));

// ---------------------------------------------------------------------------
// 3–4. Soak and burst: API latency while the scheduler polls
// ---------------------------------------------------------------------------
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
/** Read endpoints; `perf001` marks NFR-PERF-001's class (one resource, or a filtered list of at most 100). */
const ENDPOINTS = [
  { name: 'GET /onus/{id}', perf001: true, path: () => `/onus/${pick(someOnus).id}` },
  { name: 'GET /onus?olt_id&limit=100', perf001: true, path: () => `/onus?olt_id=${pick(olts).id}&limit=100` },
  { name: 'GET /onus?oper_state=los&limit=50', perf001: true, path: () => '/onus?oper_state=los&limit=50' },
  { name: 'GET /onus?limit=50', perf001: true, path: () => '/onus?limit=50' },
  { name: 'GET /olts/{id}', perf001: true, path: () => `/olts/${pick(olts).id}` },
  { name: 'GET /olts?limit=100', perf001: true, path: () => '/olts?limit=100' },
  { name: 'GET /alarms?limit=50', perf001: true, path: () => '/alarms?limit=50' },
  { name: 'GET /onus/{id}/metrics', perf001: false, path: () => `/onus/${pick(someOnus).id}/metrics?family=optical` },
  { name: 'GET /search?q=serial', perf001: false, path: () => `/search?q=${encodeURIComponent(pick(someOnus).serial_number.slice(0, 10))}` },
  { name: 'GET /alarms/summary', perf001: false, path: () => '/alarms/summary' },
  { name: 'GET /reports/onu-status', perf001: false, path: () => '/reports/onu-status' },
];
async function readLoad(seconds, readers, endpoints) {
  const lat = new Map(endpoints.map((e) => [e.name, []]));
  const errors = new Map();
  let n = 0;
  const end = Date.now() + seconds * 1000;
  if (!readers) await sleep(seconds * 1000); // polling only: the CPU then is the cost of polling the fleet
  await Promise.all(Array.from({ length: readers }, async () => {
    while (Date.now() < end) {
      const e = pick(endpoints);
      const t = performance.now();
      try { await api('GET', e.path()); lat.get(e.name).push(performance.now() - t); n++; }
      catch (x) { errors.set(e.name, (errors.get(e.name) ?? 0) + 1); if (x.status === 429) await sleep(1000); }
    }
  }));
  const per = endpoints.map((e) => { const xs = lat.get(e.name); return { endpoint: e.name, perf001: e.perf001, requests: xs.length, errors: errors.get(e.name) ?? 0, p50_ms: round(pct(xs, 50)), p95_ms: round(pct(xs, 95)), p99_ms: round(pct(xs, 99)) }; });
  const all = endpoints.filter((e) => e.perf001).flatMap((e) => lat.get(e.name));
  return { seconds, readers, requests: n, requests_per_second: round(n / seconds), perf001_p95_ms: round(pct(all, 95)), perf001_p99_ms: round(pct(all, 99)), endpoints: per };
}

const soakStart = new Date();
log(`soak: ${o.soakMin} min, ${o.readers} readers, scheduler polling every ${o.statusS} s (status) and ${o.opticalS} s (optical)`);
const cpuA = cpuSnapshot();
report.phases.soak = await readLoad(o.soakMin * 60, o.readers, ENDPOINTS);
report.phases.soak.cpu = cpuUse(cpuA, cpuSnapshot());
const soakEnd = new Date();
log('soak reads', { rps: report.phases.soak.requests_per_second, p95: report.phases.soak.perf001_p95_ms, p99: report.phases.soak.perf001_p99_ms });
if (o.burstS > 0) {
  log(`burst: ${o.burstS} s, ${o.burstReaders} readers`);
  const cpuB = cpuSnapshot();
  report.phases.burst = await readLoad(o.burstS, o.burstReaders, ENDPOINTS.filter((e) => e.perf001));
  report.phases.burst.cpu = cpuUse(cpuB, cpuSnapshot());
  log('burst reads', { rps: report.phases.burst.requests_per_second, p95: report.phases.burst.perf001_p95_ms, p99: report.phases.burst.perf001_p99_ms });
}
clearInterval(metricTimer);

// ---------------------------------------------------------------------------
// 5. Polling, ingestion and size, from the database (soak window only)
// ---------------------------------------------------------------------------
const w = [soakStart, soakEnd];
report.phases.polling = await q(`SELECT kind, count(*)::int AS jobs, count(*) FILTER (WHERE status LIKE 'succeeded%')::int AS succeeded, count(*) FILTER (WHERE status = 'failed')::int AS failed,
    count(*) FILTER (WHERE status IN ('queued', 'running'))::int AS unfinished,
    round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at))::numeric, 2) AS run_s_p50,
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at))::numeric, 2) AS run_s_p95,
    round(max(extract(epoch FROM finished_at - started_at))::numeric, 2) AS run_s_max,
    round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM started_at - queued_at))::numeric, 2) AS wait_s_p50,
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM started_at - queued_at))::numeric, 2) AS wait_s_p95,
    round(max(extract(epoch FROM started_at - queued_at))::numeric, 2) AS wait_s_max
  FROM ops.job j JOIN inv.olt o ON o.id = j.olt_id
  WHERE o.name LIKE 'LOAD-%' AND j.kind IN ('olt.poll_status', 'olt.poll_optical', 'olt.sync', 'olt.discover') AND j.queued_at BETWEEN $1 AND $2 GROUP BY kind ORDER BY kind`, w);
report.phases.polling_errors = await q(`SELECT kind, error->>'code' AS code, count(*)::int AS jobs, min(error->>'detail') AS example FROM ops.job j JOIN inv.olt o ON o.id = j.olt_id
  WHERE o.name LIKE 'LOAD-%' AND status = 'failed' AND j.queued_at BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 10`, w);
// NFR-PERF-004: a poll-only change is detected within one interval + 30 s, so the gap between two finished status polls of an OLT must stay under that.
const gaps = (await q(`WITH p AS (SELECT j.olt_id, j.finished_at, lag(j.finished_at) OVER (PARTITION BY j.olt_id ORDER BY j.finished_at) AS prev
      FROM ops.job j JOIN inv.olt o ON o.id = j.olt_id WHERE o.name LIKE 'LOAD-%' AND j.kind = 'olt.poll_status' AND j.status LIKE 'succeeded%' AND j.finished_at BETWEEN $1 AND $2)
    SELECT count(DISTINCT olt_id)::int AS olts_polled, round(max(extract(epoch FROM finished_at - prev))::numeric, 1) AS gap_s_max,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - prev))::numeric, 1) AS gap_s_p95,
      count(DISTINCT olt_id) FILTER (WHERE extract(epoch FROM finished_at - prev) > $3)::int AS olts_over_target FROM p WHERE prev IS NOT NULL`, [...w, o.statusS + 30]))[0];
const soakS = (soakEnd - soakStart) / 1000;
const statusSamples = (await q(`SELECT coalesce(sum((result->>'onus_seen')::int), 0)::bigint AS n FROM ops.job j JOIN inv.olt o ON o.id = j.olt_id
  WHERE o.name LIKE 'LOAD-%' AND kind = 'olt.poll_status' AND status LIKE 'succeeded%' AND finished_at BETWEEN $1 AND $2`, w))[0].n;
const optical = (await q('SELECT count(*)::bigint AS n FROM tel.onu_optical WHERE ts BETWEEN $1 AND $2', w))[0].n;
const changes = (await q('SELECT count(*)::int AS n FROM inv.onu_state_history WHERE changed_at BETWEEN $1 AND $2', w).catch(() => [{ n: null }]))[0].n;
report.phases.detection = { status_interval_s: o.statusS, target_gap_s: o.statusS + 30, ...gaps, olts_in_fleet: olts.length };
report.phases.ingestion = { soak_seconds: round(soakS), status_samples: Number(statusSamples), optical_rows: Number(optical), samples_per_second: round((Number(statusSamples) + Number(optical)) / soakS, 1), onu_state_changes: changes };
report.size = (await q(`SELECT pg_size_pretty(pg_database_size(current_database())) AS database,
    (SELECT pg_size_pretty(coalesce(sum(pg_total_relation_size(c.oid)), 0)) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'tel' AND c.relname LIKE 'onu_optical_p%') AS optical_partitions,
    (SELECT pg_size_pretty(pg_total_relation_size('inv.onu'))) AS onu_table`))[0];
report.server = o.metricsUrls.map((url) => {
  const mine = samples.filter((s) => s.url === url); const rss = mine.map((s) => s.rss).filter((x) => x !== null);
  return { metrics: url, samples: mine.length, rss_mib_max: rss.length ? round(Math.max(...rss) / 2 ** 20) : null, rss_mib_last: rss.length ? round(rss.at(-1) / 2 ** 20) : null, db_pool_waiting_max: mine.length ? Math.max(...mine.map((s) => s.poolWaiting ?? 0)) : null };
});
report.finished_at = new Date().toISOString();

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const ok = (b) => (b === null || b === undefined ? 'not measured' : b ? '**met**' : '**not met**');
const soak = report.phases.soak; const burst = report.phases.burst;
const status = report.phases.polling.find((p) => p.kind === 'olt.poll_status');
const verdicts = [
  ['NFR-SCAL-001 / G6', '≥ 500 OLTs and ≥ 100,000 ONUs in one installation', `${report.fleet.installation_olts} OLTs, ${report.fleet.installation_onus} ONUs; ${gaps.olts_polled ?? 0} of ${olts.length} fleet OLTs polled in the soak`, ok(report.fleet.installation_olts >= 500 && report.fleet.installation_onus >= 100000 && gaps.olts_polled === olts.length)],
  ['NFR-PERF-001', 'p95 ≤ 200 ms, p99 ≤ 500 ms (reads, nominal load)', soak.requests ? `p95 ${soak.perf001_p95_ms} ms, p99 ${soak.perf001_p99_ms} ms at ${soak.readers} readers during polling` : 'no readers in this run', soak.requests ? ok(soak.perf001_p95_ms <= 200 && soak.perf001_p99_ms <= 500) : 'not measured'],
  ['NFR-PERF-002', '≥ 1,000 req/s mixed reads per api instance (4 vCPU, separate PostgreSQL)', burst ? `${burst.requests_per_second} req/s at ${burst.readers} readers, PostgreSQL and the simulators on the same host` : 'skipped', burst ? ok(burst.requests_per_second >= 1000) : 'not measured'],
  ['NFR-PERF-004', 'poll-only change detected within 1 interval + 30 s', `longest gap between status polls of one OLT: ${gaps.gap_s_max ?? '–'} s (target ${o.statusS + 30} s); ${gaps.olts_over_target ?? '–'} OLTs over`, gaps.gap_s_max === null ? 'not measured' : ok(Number(gaps.gap_s_max) <= o.statusS + 30)],
  ['NFR-PERF-006', '≥ 20,000 samples/s sustained ingestion capacity', `${report.phases.ingestion.samples_per_second} samples/s were offered by this fleet's schedule; see the step write-up for capacity`, 'see write-up'],
];
const table = (rows, head) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const md = `# FiberCore load test report

Run ${report.started_at} → ${report.finished_at}. Server ${report.host.server_version} (roles ${report.host.roles?.join(', ')}), Node ${report.host.node}, host ${report.host.cpus} vCPU / ${report.host.memory_gib} GiB.

## Targets

${table(verdicts, ['Requirement', 'Target', 'Measured', 'Verdict'])}

## Fleet

${table(Object.entries(report.fleet).map(([k, v]) => [k, v]), ['', ''])}

${report.phases.warmup ? `## Warm-up (first status poll of every OLT)\n\n${JSON.stringify(report.phases.warmup)}\n` : ''}
${report.phases.onboarding ? `## Onboarding\n\n${table(Object.entries(report.phases.onboarding).filter(([k]) => k !== 'create_failures').map(([k, v]) => [k, v]), ['', ''])}\n` : ''}
## Polling during the soak (${round(soakS / 60, 1)} min)

${table(report.phases.polling.map((p) => [p.kind, p.jobs, p.succeeded, p.failed, p.unfinished, p.run_s_p50, p.run_s_p95, p.run_s_max, p.wait_s_p50, p.wait_s_p95, p.wait_s_max]), ['Job', 'Jobs', 'OK', 'Failed', 'Unfinished', 'Run p50 s', 'Run p95 s', 'Run max s', 'Wait p50 s', 'Wait p95 s', 'Wait max s'])}

${report.phases.polling_errors.length ? table(report.phases.polling_errors.map((e) => [e.kind, e.code, e.jobs, String(e.example ?? '').slice(0, 120)]), ['Job', 'Error', 'Jobs', 'Example']) : 'No failed polls.'}

Detection: ${JSON.stringify(report.phases.detection)}

Ingestion: ${JSON.stringify(report.phases.ingestion)}

## API reads

Soak: ${soak.requests} requests, ${soak.requests_per_second} req/s at ${soak.readers} readers. CPU (cores): ${JSON.stringify(soak.cpu)}.

${table(soak.endpoints.map((e) => [e.endpoint, e.perf001 ? 'yes' : '', e.requests, e.errors, e.p50_ms, e.p95_ms, e.p99_ms]), ['Endpoint', 'PERF-001 class', 'Requests', 'Errors', 'p50 ms', 'p95 ms', 'p99 ms'])}

${burst ? `Burst: ${burst.requests} requests, **${burst.requests_per_second} req/s** at ${burst.readers} readers; p95 ${burst.perf001_p95_ms} ms, p99 ${burst.perf001_p99_ms} ms. CPU (cores): ${JSON.stringify(burst.cpu)}.\n\n${table(burst.endpoints.map((e) => [e.endpoint, e.requests, e.errors, e.p50_ms, e.p95_ms, e.p99_ms]), ['Endpoint', 'Requests', 'Errors', 'p50 ms', 'p95 ms', 'p99 ms'])}` : ''}

## Server and database

Server: ${JSON.stringify(report.server)}. Database: ${JSON.stringify(report.size)}.
${status ? '' : '\nNo status polls ran in the soak window: check that the scheduler and a worker are running.\n'}`;
writeFileSync(join(o.out, 'report.json'), JSON.stringify(report, null, 2));
writeFileSync(join(o.out, 'report.md'), md);
log(`report written to ${join(o.out, 'report.md')}`);
stopAll();
await db.end();
process.exit(0);
