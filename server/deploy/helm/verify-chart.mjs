/**
 * Runs what the Helm chart renders, without a cluster (FC-P10-010).
 * Usage: node deploy/helm/verify-chart.mjs <dir with server.js> <postgres url of an EMPTY db>
 * Needs `helm` on PATH (or HELM=/path/to/helm).
 *
 * The chart is rendered with `helm template`; then, as the kubelet would:
 *   - the Secret's entries become files, mounted where the pods read them;
 *   - each Deployment's container command runs with its env (secret files and
 *     the data dir mapped to temporary folders, a port of its own), before the
 *     migration Job, so the pods must wait for the schema;
 *   - the migration Job's command runs; the pods must then pass their startup,
 *     readiness and liveness probes;
 *   - the `helm test` pod's command runs against the api;
 *   - SIGTERM stops every pod within terminationGracePeriodSeconds.
 * Then the same with migrations.mode=start (no Job: pods migrate themselves),
 * plus the fibercore-collector chart: its pod, with a token seeded in the
 * database, must pass its probes and report its heartbeat and key to the api.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import { parseAllDocuments } from 'yaml';

const [APP, DB] = process.argv.slice(2);
if (!APP || !DB) { console.error('usage: verify-chart.mjs <appdir> <database url of an empty db>'); process.exit(2); }
const HELM = process.env.HELM ?? 'helm';
const CHART = new URL('./fibercore/', import.meta.url).pathname;
const COLLECTOR_CHART = new URL('./fibercore-collector/', import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = new Set();
let failed = 0;

function render(extra, chart = CHART) {
  const base = chart === CHART ? [`secrets.databaseUrl=${DB}`, `secrets.masterKey=${randomBytes(32).toString('base64')}`, 'publicUrl=https://noc.example.net'] : [];
  const r = spawnSync(HELM, ['template', 'fc', chart, '--kube-version', '1.29.0', ...[...base, ...extra].flatMap((x) => ['--set', x])], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return parseAllDocuments(r.stdout).map((d) => d.toJS()).filter(Boolean);
}

/** Starts a container's command the way the pod would, with host paths for its volumes. */
function run(container, root, port, tag) {
  const env = { PATH: process.env.PATH, FC_DATA_DIR: join(root, 'data'), FC_DEVICE_HOST_ALLOW: '' };
  for (const e of container.env ?? []) env[e.name] = String(e.value).replace('/var/run/secrets/fibercore', join(root, 'secrets'));
  env.PORT = String(port);
  env.HOST = '127.0.0.1';
  const [cmd, ...args] = container.args ?? container.command;
  assert.equal(cmd, 'node');
  const p = spawn(process.execPath, args, { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.logs = [];
  const take = (d) => { for (const l of String(d).split('\n')) if (l) { try { p.logs.push(JSON.parse(l)); } catch { p.logs.push({ msg: l }); } } };
  p.stdout.on('data', take); p.stderr.on('data', take);
  p.exited = new Promise((r) => p.on('exit', (code) => { children.delete(p); r(code); }));
  p.tag = tag;
  children.add(p);
  return p;
}
async function probe(port, path) {
  try { const r = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3000) }); return r.status; } catch { return 0; }
}
async function until(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200); } return false; }
async function check(name, fn) {
  try { const note = await fn(); console.log(`PASS ${name}${note ? ` — ${note}` : ''}`); }
  catch (e) { failed++; console.log(`FAIL ${name} — ${e.stack}`); }
}
async function resetDb() {
  const c = new pg.Client({ connectionString: DB });
  await c.connect();
  try {
    const { rows } = await c.query("SELECT nspname AS n FROM pg_namespace WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)");
    for (const r of rows) await c.query(`DROP SCHEMA "${r.n}" CASCADE`);
    await c.query('DROP TABLE IF EXISTS public.fc_schema_migrations');
  } finally { await c.end(); }
}

async function scenario(mode) {
  await resetDb();
  const docs = render([`migrations.mode=${mode}`]);
  const secret = docs.find((d) => d.kind === 'Secret');
  const deployments = docs.filter((d) => d.kind === 'Deployment');
  const job = docs.find((d) => d.kind === 'Job');
  const testPod = docs.find((d) => d.kind === 'Pod');
  assert.equal(deployments.length, 2);
  assert.equal(!!job, mode === 'job');
  const pods = [];
  let port = 3810;
  for (const d of deployments) {
    const spec = d.spec.template.spec;
    const c = spec.containers[0];
    // The Secret volume: only the listed items, named by their variable.
    const root = mkdtempSync(join(tmpdir(), 'fc-chart-'));
    mkdirSync(join(root, 'secrets')); mkdirSync(join(root, 'data'));
    const vol = spec.volumes.find((v) => v.name === 'secrets').secret;
    assert.equal(vol.secretName, secret.metadata.name);
    for (const it of vol.items) writeFileSync(join(root, 'secrets', it.path), secret.stringData[it.key], { mode: 0o440 });
    assert.equal(c.securityContext.readOnlyRootFilesystem, true);
    pods.push({ d, c, root, port: port++, grace: spec.terminationGracePeriodSeconds });
  }
  for (const p of pods) p.proc = run(p.c, p.root, p.port, p.d.metadata.name);

  await check(`[${mode}] pods start; ${mode === 'job' ? 'they wait for the migration Job' : 'they migrate themselves'}`, async () => {
    if (mode === 'job') {
      await sleep(3000);
      for (const p of pods) {
        assert.equal(await probe(p.port, '/health/ready'), 0, `${p.d.metadata.name} must not serve before the schema is there`);
        assert.ok(p.proc.logs.some((l) => /waiting for the migrations/.test(l.msg ?? '')), `${p.d.metadata.name} says it waits`);
      }
      const root = mkdtempSync(join(tmpdir(), 'fc-chart-job-'));
      mkdirSync(join(root, 'secrets')); mkdirSync(join(root, 'data'));
      for (const it of job.spec.template.spec.volumes.find((v) => v.name === 'secrets').secret.items) writeFileSync(join(root, 'secrets', it.path), secret.stringData[it.key]);
      assert.deepEqual(job.metadata.annotations['helm.sh/hook'], 'pre-install,pre-upgrade');
      assert.ok(Number(secret.metadata.annotations['helm.sh/hook-weight']) < Number(job.metadata.annotations['helm.sh/hook-weight']), 'the Secret exists before the Job');
      const j = run(job.spec.template.spec.containers[0], root, 3899, 'migrate');
      const code = await j.exited;
      assert.equal(code, 0, JSON.stringify(j.logs.slice(-5)));
      rmSync(root, { recursive: true, force: true });
    }
    return pods.map((p) => p.d.metadata.name).join(', ');
  });

  await check(`[${mode}] every pod passes its startup, readiness and liveness probes`, async () => {
    const notes = [];
    for (const p of pods) {
      const c = p.c;
      const limit = c.startupProbe.periodSeconds * c.startupProbe.failureThreshold * 1000;
      const t0 = Date.now();
      assert.ok(await until(async () => (await probe(p.port, c.startupProbe.httpGet.path)) === 200, Math.min(limit, 60_000)), `${p.d.metadata.name} startup probe`);
      assert.ok(await until(async () => (await probe(p.port, c.readinessProbe.httpGet.path)) === 200, 30_000), `${p.d.metadata.name} readiness probe`);
      assert.equal(await probe(p.port, c.livenessProbe.httpGet.path), 200);
      const ready = await (await fetch(`http://127.0.0.1:${p.port}/health/ready`)).json();
      const roles = c.env.find((e) => e.name === 'FC_ROLE').value.split(',');
      assert.deepEqual(new Set(ready.roles), new Set(roles), 'the pod runs the roles its Deployment names');
      notes.push(`${p.d.metadata.name.replace(/^fc-fibercore-/, '')} ready in ${((Date.now() - t0) / 1000).toFixed(1)} s (${ready.checks.migrations})`);
    }
    return notes.join('; ');
  });

  if (testPod) await check(`[${mode}] the helm test pod passes against the api`, async () => {
    const api = pods.find((p) => p.d.metadata.labels['app.kubernetes.io/component'] === 'api');
    const [cmd, flag, code] = testPod.spec.containers[0].command;
    assert.equal(cmd, 'node'); assert.equal(flag, '-e');
    const r = spawnSync(process.execPath, ['-e', code.replace(/http:\/\/[^/]+\//, `http://127.0.0.1:${api.port}/`)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  if (mode === 'start') await check('[collector] the collector chart\'s pod passes its probes, enrolls its key and reports to the api', async () => {
    const api = pods.find((p) => p.d.metadata.labels['app.kubernetes.io/component'] === 'api');
    // What Administration -> Collectors does: a collector row and its token.
    const secretPart = randomBytes(32).toString('base64url');
    const c = new pg.Client({ connectionString: DB });
    await c.connect();
    let id;
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('fc.system', 'on', true)");
      const t = (await c.query("INSERT INTO iam.tenant (slug, name) VALUES ('chart-check', 'Chart check') RETURNING id")).rows[0].id;
      id = (await c.query('INSERT INTO ops.collector (tenant_id, name, enrollment_token_hash) VALUES ($1, $2, $3) RETURNING id', [t, 'edge', createHash('sha256').update(secretPart).digest()])).rows[0].id;
      await c.query('COMMIT');
    } finally { await c.end(); }
    const docs = render([`coreUrl=http://127.0.0.1:${api.port}`, `token.value=fcc_${id}.${secretPart}`], COLLECTOR_CHART);
    const d = docs.find((x) => x.kind === 'Deployment');
    const secret = docs.find((x) => x.kind === 'Secret');
    assert.equal(d.spec.replicas, 1); assert.equal(d.spec.strategy.type, 'Recreate');
    assert.ok(docs.some((x) => x.kind === 'Service' && x.spec.ports[0].protocol === 'UDP'), 'traps Service');
    // The enrolled key must outlive the pod (FC-P10-012): a volume by default, or a key Secret; never neither.
    assert.ok(docs.some((x) => x.kind === 'PersistentVolumeClaim'), 'a volume keeps the enrolled key');
    const without = spawnSync(HELM, ['template', 'fc', COLLECTOR_CHART, '--kube-version', '1.29.0', '--set', 'coreUrl=https://x', '--set', 'token.value=t', '--set', 'persistence.enabled=false'], { encoding: 'utf8' });
    assert.notEqual(without.status, 0); assert.match(without.stderr, /collector-keygen/);
    const withKey = render(['coreUrl=https://x', 'token.value=t', 'collectorKey.existingSecret=edge-key'], COLLECTOR_CHART).find((x) => x.kind === 'Deployment').spec.template.spec;
    assert.ok(withKey.containers[0].env.some((e) => e.name === 'FC_COLLECTOR_KEY_FILE'), 'a key Secret is mounted as FC_COLLECTOR_KEY_FILE');
    assert.equal(withKey.volumes.find((v) => v.name === 'key').secret.secretName, 'edge-key');
    const spec = d.spec.template.spec;
    const ctr = spec.containers[0];
    const root = mkdtempSync(join(tmpdir(), 'fc-chart-collector-'));
    mkdirSync(join(root, 'secrets')); mkdirSync(join(root, 'data'));
    const vol = spec.volumes.find((v) => v.name === 'token').secret;
    for (const it of vol.items) writeFileSync(join(root, 'secrets', it.path), Buffer.from(secret.data[it.key], 'base64'), { mode: 0o440 });
    // The container's data mount is FC_DATA_DIR; map it like the other volumes.
    ctr.env = ctr.env.map((e) => e.name === 'FC_DATA_DIR' ? { ...e, value: join(root, 'data') } : e);
    const port = 3870;
    const proc = run(ctr, root, port, 'collector');
    try {
      assert.ok(await until(async () => (await probe(port, ctr.startupProbe.httpGet.path)) === 200, 30_000), 'collector startup probe');
      assert.ok(await until(async () => (await probe(port, ctr.readinessProbe.httpGet.path)) === 200, 30_000), 'collector readiness probe');
      const c2 = new pg.Client({ connectionString: DB });
      await c2.connect();
      try {
        const seen = await until(async () => {
          await c2.query('BEGIN'); await c2.query("SELECT set_config('fc.system', 'on', true)");
          const r = (await c2.query('SELECT status, public_key, key_fingerprint FROM ops.collector WHERE id = $1', [id])).rows[0];
          await c2.query('COMMIT');
          return r.status === 'connected' && !!r.public_key && !!r.key_fingerprint;
        }, 20_000);
        assert.ok(seen, `the core sees the collector connected with its enrolled key; logs: ${JSON.stringify(proc.logs.slice(-3))}`);
        assert.ok(existsSync(join(root, 'data', 'collector-key.json')), 'the key is on the data volume');
      } finally { await c2.end(); }
      const t0 = Date.now();
      proc.kill('SIGTERM');
      const code = await Promise.race([proc.exited, sleep(spec.terminationGracePeriodSeconds * 1000).then(() => 'timeout')]);
      assert.equal(code, 0, `collector exit ${code}`);
      return `enrolled and connected; stopped in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
    } finally { proc.kill('SIGKILL'); rmSync(root, { recursive: true, force: true }); }
  });

  await check(`[${mode}] SIGTERM stops every pod within its grace period`, async () => {
    const notes = [];
    for (const p of pods) {
      const t0 = Date.now();
      p.proc.kill('SIGTERM');
      const code = await Promise.race([p.proc.exited, sleep(p.grace * 1000).then(() => 'timeout')]);
      assert.equal(code, 0, `${p.d.metadata.name} exit ${code}`);
      notes.push(`${((Date.now() - t0) / 1000).toFixed(1)} s`);
      rmSync(p.root, { recursive: true, force: true });
    }
    return notes.join(', ');
  });
}

try {
  await check('a master-key rotation mounts the old key as FC_MASTER_KEY_PREVIOUS_FILE, from values or an existing Secret', () => {
    const old = randomBytes(32).toString('base64');
    const docs = render([`secrets.masterKeyPrevious=${old}`]);
    assert.equal(docs.find((x) => x.kind === 'Secret').stringData.FC_MASTER_KEY_PREVIOUS, old);
    const own = render(['secrets.existingSecret=fc-secrets', 'secrets.keys.masterKeyPrevious=old-key']);
    for (const d of [...docs, ...own].filter((x) => x.kind === 'Deployment')) {
      assert.ok(d.spec.template.spec.containers[0].env.some((e) => e.name === 'FC_MASTER_KEY_PREVIOUS_FILE'), `${d.metadata.name} gets the old key`);
    }
    assert.ok(render([]).filter((x) => x.kind === 'Deployment').every((d) => !d.spec.template.spec.containers[0].env.some((e) => e.name === 'FC_MASTER_KEY_PREVIOUS_FILE')), 'absent outside a rotation');
  });
  await check('an external key store: workload identity on a service account, credential files from the Secret, none for migrations', () => {
    const docs = render(['serviceAccount.create=true', 'serviceAccount.automountToken=true', 'serviceAccount.annotations.eks\\.amazonaws\\.com/role-arn=arn:aws:iam::111122223333:role/fibercore', 'secrets.kms.FC_VAULT_SECRET_ID=s-id', 'env.FC_KMS=vault-transit']);
    const sa = docs.find((x) => x.kind === 'ServiceAccount');
    assert.equal(sa.metadata.annotations['eks.amazonaws.com/role-arn'], 'arn:aws:iam::111122223333:role/fibercore');
    assert.equal(docs.find((x) => x.kind === 'Secret').stringData.FC_VAULT_SECRET_ID, 's-id');
    for (const d of docs.filter((x) => x.kind === 'Deployment')) {
      const spec = d.spec.template.spec;
      assert.equal(spec.serviceAccountName, sa.metadata.name);
      assert.equal(spec.automountServiceAccountToken, true, 'token for Vault Kubernetes sign-in');
      assert.ok(spec.containers[0].env.some((e) => e.name === 'FC_VAULT_SECRET_ID_FILE'));
    }
    const job = docs.find((x) => x.kind === 'Job').spec.template.spec;
    assert.equal(job.serviceAccountName, undefined, 'the migration Job runs before the account exists and needs no key store');
    assert.equal(job.automountServiceAccountToken, false);
    const own = render(['secrets.existingSecret=fc', 'secrets.keys.kms.AZURE_CLIENT_SECRET=azure-secret']);
    assert.ok(own.filter((x) => x.kind === 'Deployment').every((d) => d.spec.template.spec.volumes.find((v) => v.name === 'secrets').secret.items.some((i) => i.key === 'azure-secret' && i.path === 'AZURE_CLIENT_SECRET')));
    assert.ok(render([]).filter((x) => x.kind === 'Deployment').every((d) => d.spec.template.spec.serviceAccountName === 'default' && d.spec.template.spec.automountServiceAccountToken === false), 'unchanged by default');
  });
  await scenario('job');
  await scenario('start');
} finally {
  for (const c of children) c.kill('SIGKILL');
}
console.log(failed ? `${failed} chart check(s) failed` : 'all chart checks passed');
process.exit(failed ? 1 : 0);
