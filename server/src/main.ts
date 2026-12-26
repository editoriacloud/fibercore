/**
 * FiberCore process entry point. Bundled to a single CommonJS `server.js`
 * (CON-06), the startup file for cPanel/Passenger, systemd, Docker and
 * Kubernetes alike (CON-05: one artefact, behaviour by configuration).
 *
 *   node server.js            start (roles from FC_ROLE, default "all")
 *   node server.js migrate    apply pending migrations and exit
 *   node server.js selftest   check bundled transports and crypto, then exit
 *   node server.js keygen     print a new FC_MASTER_KEY
 *   node server.js rotate-key re-wrap stored secrets under FC_MASTER_KEY (FC-P10-013)
 *   node server.js key-status which master key wraps what
 *   node server.js kms-wrap   wrap a master key with FC_KMS (FC-P10-014)
 *   node server.js config     validate configuration and print it redacted
 *   node server.js health     exit 0 if /health/live answers (container health checks)
 *
 * This is the composition root: it builds the platform services for the
 * process roles and registers the installed modules (src/modules/index.ts).
 */

import cluster from 'node:cluster';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from './app.ts';
import { MODULES } from './modules/index.ts';
import { startCollectorAgent } from './modules/collector/index.ts';
import { maintainPartitions } from './platform/partitions.ts';
import { testingModule } from './modules/testing.ts';
import { loadConfig, redacted, resolveMasterKeys, ConfigError, type Config } from './platform/config.ts';
import { envRead, KmsError, parseKms, wrapMasterKey } from './platform/kms/index.ts';
import { Database } from './platform/db.ts';
import { JobRunner, newNodeId, type JobHandler } from './platform/jobs.ts';
import { takeLease } from './platform/lease.ts';
import { NodeRegistry } from './platform/nodes.ts';
import { PgListener } from './platform/listen.ts';
import { EventListener, OutboxDispatcher, type OutboxSink } from './platform/outbox.ts';
import { RealtimeGateway, REALTIME_PATH, type RealtimeAuthorize } from './platform/realtime.ts';
import { ClusterChild, childSpec, runPrimary } from './platform/cluster.ts';
import { readMigrations, migrate, checkServer, pendingMigrations } from './platform/migrate.ts';
import { LeaderElector } from './platform/leader.ts';
import { keyStatus, printStatus, rotateSealed } from './platform/keyrotation.ts';
import { recordAudit } from './modules/audit/service.ts';
import { sql } from 'kysely';
import { seal, Keyring, keyId, hashPassword, verifyPassword } from './platform/crypto.ts';

declare const __FC_VERSION__: string;
const VERSION = typeof __FC_VERSION__ === 'string' ? __FC_VERSION__ : '0.0.0-dev';
const APP_DIR = process.env.FC_APP_DIR ? resolve(process.env.FC_APP_DIR) : dirname(fileURLToPath(import.meta.url));

function log(level: string, obj: object, msg: string) {
  // Startup and CLI log line; the server itself uses Fastify's pino logger.
  process.stdout.write(JSON.stringify({ level, time: new Date().toISOString(), msg, ...obj }) + '\n');
}
const plainLog = { info: (o: object, m = '') => log('info', o, m), warn: (o: object, m = '') => log('warn', o, m) };

function config(): Config {
  try {
    return loadConfig({ appDir: APP_DIR });
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`\nFiberCore cannot start: ${e.message}\n\nSee docs/phase-7/01-deployment-design.md §5 (shipped as .env.example) for every variable.\n\n`);
      process.exit(78); // EX_CONFIG: systemd/containers see a config error, not a crash loop of unknown cause
    }
    throw e;
  }
}

/** Unwraps `kms:` master keys through FC_KMS (FC-P10-014); a failure stops the start with the service's reason. */
async function withMasterKeys(cfg: Config): Promise<Config> {
  if (cfg.masterKey || !cfg.masterKeySpec) return cfg;
  const t0 = Date.now();
  try {
    const out = await resolveMasterKeys(cfg);
    log('info', { kms: cfg.kms!.provider, key: cfg.kms!.key, key_id: out.masterKey!.kid, ms: Date.now() - t0 }, 'master key unwrapped');
    return out;
  } catch (e) {
    process.stderr.write(`\nFiberCore cannot start: the master key could not be unwrapped by ${cfg.kms?.provider ?? 'FC_KMS'} (${cfg.kms?.key ?? '?'}):\n  ${(e as Error).message}\n\n`);
    // 69 EX_UNAVAILABLE: the key store did not answer (try again later); 78 EX_CONFIG: it refused, or the value is wrong.
    process.exit(e instanceof KmsError && e.retryable ? 69 : 78);
  }
}

/**
 * `kms-wrap [--new]`: wrap the key read from standard input (or a new random
 * one) with FC_KMS and print the `kms:` value for FC_MASTER_KEY. Needs only
 * the FC_KMS settings, not the database.
 */
async function kmsWrap(args: string[]): Promise<number> {
  const problems: string[] = [];
  const kms = parseKms(envRead(process.env, problems, (p) => readFileSync(p, 'utf8')), problems);
  if (!kms && !problems.length) problems.push('Set FC_KMS and FC_KMS_KEY (and the key store\'s credentials) first.');
  let key: Buffer | null = null;
  if (!args.includes('--new')) {
    const raw = readFileSync(0, 'utf8').trim();
    key = Buffer.from(raw, 'base64');
    if (key.length !== 32 || raw.startsWith('kms:')) problems.push('Give the plain master key (32 bytes, base64) on standard input, or use --new for a new one.');
  }
  if (problems.length) { process.stderr.write(`${problems.join('\n')}\n`); return 78; }
  try {
    const r = await wrapMasterKey(kms!, key);
    process.stdout.write(`${r.wrapped}\n`);
    process.stderr.write(`wrapped key ${keyId(r.key)} with ${kms!.provider} (${kms!.key}); set it as FC_MASTER_KEY.${args.includes('--new') ? ' This key exists only wrapped: if the key store loses its key, the stored secrets are lost too.' : ''}\n`);
    return 0;
  } catch (e) { process.stderr.write(`${(e as Error).message}\n`); return e instanceof KmsError && e.retryable ? 69 : 78; }
}

/** Database version and role check; a failure is a configuration error (exit 78). */
async function preflight(client: pg.Client, cfg: Config) {
  const srv = await checkServer(client, cfg.env === 'production');
  if (srv.problems.length) {
    process.stderr.write(`\nFiberCore cannot start: database check failed:\n  - ${srv.problems.join('\n  - ')}\n\n`);
    process.exit(78);
  }
  if (srv.superuser) log('warn', {}, 'connected as a database superuser: row-level security is bypassed (refused in production)');
}

async function runMigrations(cfg: Config) {
  const client = new pg.Client({ connectionString: cfg.databaseSessionUrl!, application_name: 'fibercore-migrate' });
  await client.connect();
  try {
    await preflight(client, cfg);
    const files = readMigrations(resolve(APP_DIR, 'migrations'));
    const res = await migrate(client, files, plainLog, { appVersion: VERSION });
    log('info', { applied: res.applied.length, already: res.alreadyApplied, waitedMs: res.waitedMs, total: files.length }, 'migrations complete');
    return res;
  } finally {
    await client.end();
  }
}

// Runs without configuration so a host can be checked before anything is set up.
async function selftest() {
  const results: Record<string, string> = {};
  const { Client: SshClient } = await import('ssh2');
  const ssh = new SshClient();
  results.ssh2 = typeof ssh.connect === 'function' ? 'ok (pure JS)' : 'missing';
  const snmp = (await import('net-snmp')).default as { createSession(host: string, community: string, opts?: object): { close(): void } };
  const s = snmp.createSession('127.0.0.1', 'public', { timeout: 100 });
  s.close();
  results['net-snmp'] = 'ok';
  results.pg = typeof pg.Pool === 'function' ? 'ok (pure JS driver)' : 'missing';
  const key = randomBytes(32);
  const sealed = seal(key, 'olt-password', 'selftest:1');
  results.envelope = new Keyring(key).open(sealed, 'selftest:1') === 'olt-password' ? 'ok (AES-256-GCM)' : 'FAILED';
  const t0 = Date.now();
  const h = await hashPassword('correct horse');
  results.scrypt = (await verifyPassword('correct horse', h)) && !(await verifyPassword('wrong', h)) ? `ok (${Date.now() - t0} ms for hash+2 verifies)` : 'FAILED';
  results.node = process.version;
  results.arch = `${process.platform}/${process.arch}`;
  for (const [k, v] of Object.entries(results)) process.stdout.write(`${k.padEnd(10)} ${v}\n`);
  if (Object.values(results).some((v) => v.includes('FAILED') || v === 'missing')) process.exit(1);
}

async function start(cfg: Config) {
  mkdirSync(cfg.dataDir, { recursive: true });
  const state = { ready: false, draining: false, migrations: 'pending', leader: false, fencing: null as string | null };
  // A child of the supervisor (FC_API_PROCESSES > 1): an API process, or the one with the other roles, which does not listen.
  const spec = childSpec();
  const child = spec ? new ClusterChild(spec) : null;

  if (cfg.roles.has('collector')) {
    // No database: the agent (trap forwarding) starts once the process listens (health endpoints only).
    log('info', { roles: [...cfg.roles] }, 'collector role');
  } else if (cfg.migrateOnStart) {
    const res = await runMigrations(cfg);
    state.migrations = `ok (${res.alreadyApplied + res.applied.length} applied, ${res.applied.length} this start)`;
  } else {
    // Someone else migrates (a Kubernetes Job, CI): never serve an older schema than this build needs.
    const c = new pg.Client({ connectionString: cfg.databaseSessionUrl!, application_name: 'fibercore-preflight' });
    await c.connect();
    try {
      await preflight(c, cfg);
      const files = readMigrations(resolve(APP_DIR, 'migrations'));
      const until = Date.now() + 600_000;
      for (let logged = false; ;) {
        const pending = await pendingMigrations(c, files);
        if (!pending.length) break;
        if (Date.now() > until) { log('error', { pending }, 'migrations still missing after 10 minutes; run `node server.js migrate`'); process.exit(1); }
        if (!logged) { log('info', { pending: pending.length, first: pending[0] }, 'FC_MIGRATE_ON_START=false: waiting for the migrations to be applied'); logged = true; }
        await new Promise((r) => setTimeout(r, 2000));
      }
    } finally { await c.end(); }
    state.migrations = 'ok (applied elsewhere)';
  }

  const db = cfg.databaseUrl && !cfg.roles.has('collector')
    ? new Database({ connectionString: cfg.databaseUrl, max: cfg.databasePoolMax, prepare: cfg.databasePrepare, applicationName: `fibercore-${[...cfg.roles].join('+')}` })
    : null;
  db?.pool.on('error', (e) => log('warn', { err: e.message }, 'idle database client error'));
  const nodeId = newNodeId(hostname());
  const installationId = db ? (await db.system((tx) => tx.selectFrom('ops.installation').select('id').executeTakeFirstOrThrow())).id : 'collector';

  // ---- Module wiring ----
  const metricSources: (() => string[])[] = [];
  const routePlugins: { p: (api: FastifyInstance) => Promise<void> | void; root: boolean }[] = [];
  const httpHooks: ((app: FastifyInstance) => void)[] = [];
  const sinks: OutboxSink[] = [];
  const handlers: [string, JobHandler][] = [];
  const realtimeAuths: RealtimeAuthorize[] = [];
  const periodics: { name: string; everyMs: number; fn: () => Promise<void> }[] = [];
  const services: { name: string; start: () => Promise<{ stop(): Promise<void> }> }[] = [];
  const running: { name: string; h: { stop(): Promise<void> } }[] = [];
  if (db) {
    const r = await maintainPartitions(db);
    if (r.created || r.dropped) log('info', r, 'partitions maintained');
  }

  const app = buildApp({
    cfg, version: VERSION, appDir: APP_DIR, db,
    isReady: () => state.ready, isDraining: () => state.draining,
    checks: () => ({
      migrations: state.migrations,
      ...(cfg.roles.has('scheduler') ? { scheduler: state.leader ? 'leader' : 'standby' } : {}),
      ...(pgListener?.channels.length ? { events: pgListener.connected ? 'ok' : 'reconnecting' } : {}),
    }),
    metrics: metricSources,
    ...(child ? { cluster: child } : {}),
  });
  const mlog = { info: (o: object, m?: string) => app.log.info(o, m), warn: (o: object, m?: string) => app.log.warn(o, m), error: (o: object, m?: string) => app.log.error(o, m) };

  // One LISTEN connection per process for every channel its modules need (FC-P10-009).
  const pgListener = db ? new PgListener(cfg.databaseSessionUrl!, mlog) : null;

  const modules = cfg.testRoutes ? [...MODULES, testingModule] : MODULES;
  if (db) {
    for (const mod of modules) {
      await mod.register({
        cfg, roles: cfg.roles, db, log: mlog,
        routes: (p, o) => { routePlugins.push({ p, root: o?.root === true }); },
        http: (fn) => { httpHooks.push(fn); },
        job: (kind, h) => { handlers.push([kind, h]); },
        sink: (s) => { sinks.push(s); },
        realtimeAuth: (fn) => { realtimeAuths.push(fn); },
        metrics: (fn) => { metricSources.push(fn); },
        periodic: (name, everyMs, fn) => { periodics.push({ name, everyMs, fn }); },
        service: (role, name, start) => { if (cfg.roles.has(role)) services.push({ name, start }); },
        listen: (channel, fn, resync) => { pgListener!.on(channel, fn); if (resync) pgListener!.onReconnect(resync); },
      });
      app.log.info({ module: mod.name }, 'module registered');
    }
  }
  for (const h of httpHooks) h(app);
  if (cfg.roles.has('api')) for (const r of routePlugins) await app.register(async (api) => { await r.p(api); }, r.root ? {} : { prefix: '/api/v1' });

  // ---- Realtime (api role) ----
  let gateway: RealtimeGateway | null = null;
  if (cfg.roles.has('api') && db) {
    gateway = new RealtimeGateway(app.server, child?.index != null ? { idPrefix: `${child.index}.` } : {});
    for (const a of realtimeAuths) gateway.addAuthorizer(a);
    await child?.routeRealtime(app.server, REALTIME_PATH);
    new EventListener(pgListener!, db, installationId, (ev) => gateway!.publish(ev), mlog);
  }
  await pgListener?.start();

  // ---- Worker role: jobs and the outbox ----
  let runner: JobRunner | null = null;
  let dispatcher: OutboxDispatcher | null = null;
  if (cfg.roles.has('worker') && db) {
    runner = new JobRunner(db, mlog, { nodeId, concurrency: cfg.workerConcurrency });
    for (const [k, h] of handlers) runner.register(k, h);
    runner.start();
    // Events stay 7 days after publication: webhook retries run for 24 h and redelivery needs the event (FC-P8-008).
    dispatcher = new OutboxDispatcher(db, sinks, installationId, mlog, { retainMs: 7 * 86_400_000 });
    dispatcher.start();
  }

  // ---- Scheduler role: leadership with a fencing token ----
  let elector: LeaderElector | null = null;
  let housekeeping: { close(): void } | null = null;
  const nodes = db ? new NodeRegistry(db, nodeId, [...cfg.roles], VERSION, () => ({ jobs_running: runner?.running ?? 0, leader: state.leader })) : null;
  await nodes?.start();
  if (cfg.roles.has('scheduler') && db) {
    elector = new LeaderElector({
      databaseUrl: cfg.databaseSessionUrl!, retryMs: Number(process.env.FC_LEADER_RETRY_MS ?? 5000), heartbeatMs: 2000, log: mlog,
      onChange: (isLeader) => {
        state.leader = isLeader;
        state.fencing = null;
        if (isLeader) void takeLease(db, 'scheduler', nodeId, 86_400_000).then((t) => { if (state.leader) { state.fencing = t; app.log.info({ fencing: t }, 'scheduler fencing token taken'); } }).catch((e) => app.log.warn({ err: (e as Error).message }, 'could not take scheduler lease'));
      },
    });
    elector.start();
    // The scheduler module (Phase 8) adds due polls, retention and backups; platform housekeeping is here.
    periodics.push({ name: 'nodes.prune', everyMs: 600_000, fn: () => nodes!.prune().then(() => undefined) });
    periodics.push({ name: 'partitions', everyMs: 3_600_000, fn: async () => { const r = await maintainPartitions(db); if (r.created || r.dropped) app.log.info(r, 'partitions maintained'); } });
    // Each task runs on the leader only, and a slow run is never overlapped by the next.
    const timers = periodics.map((t) => {
      let busy = false;
      const tick = () => {
        if (!state.leader || busy || state.draining) return;
        busy = true;
        void t.fn().catch((e) => app.log.warn({ task: t.name, err: (e as Error).message }, 'periodic task failed')).finally(() => { busy = false; });
      };
      const h = setInterval(tick, t.everyMs); h.unref(); return h;
    });
    housekeeping = { close: () => timers.forEach(clearInterval) };
  }

  metricSources.push(() => [
    '# TYPE fc_scheduler_leader gauge', `fc_scheduler_leader ${state.leader ? 1 : 0}`,
    '# TYPE fc_realtime_clients gauge', `fc_realtime_clients ${gateway?.clients ?? 0}`,
    '# TYPE fc_realtime_events_delivered_total counter', `fc_realtime_events_delivered_total ${gateway?.delivered ?? 0}`,
    '# TYPE fc_outbox_published_total counter', `fc_outbox_published_total ${dispatcher?.published ?? 0}`,
    '# TYPE fc_jobs_running gauge', `fc_jobs_running ${runner?.running ?? 0}`,
    '# TYPE fc_jobs_total counter',
    ...(runner ? Object.entries(runner.stats).map(([k, v]) => `fc_jobs_total{outcome="${k}"} ${v}`) : []),
  ]);

  // ---- Listen ----
  // Passenger replaces listen() with its own socket; elsewhere PORT/HOST apply.
  if (spec?.kind === 'jobs') await app.ready();
  else if (cfg.listen.path) await app.listen({ path: cfg.listen.path });
  else await app.listen({ port: cfg.listen.port!, host: cfg.listen.host });
  state.ready = true;
  // ---- Graceful shutdown (NFR-AVL-002, FC-P7-001 §7.4) ----
  // Registered as soon as the server is ready, before services and start-up notices: an orchestrator may
  // send SIGTERM the moment /health/ready answers, and must get a graceful stop, not the default kill.
  // Start-up below stops starting things once draining; process.exit ends whatever was half started.
  const shutdown = async (signal: string) => {
    if (state.draining) return;
    state.draining = true;
    app.log.info({ signal, timeoutMs: cfg.shutdownTimeoutMs }, 'shutting down: draining');
    const force = setTimeout(() => { app.log.error('shutdown timeout reached; exiting'); process.exit(1); }, cfg.shutdownTimeoutMs);
    force.unref();
    housekeeping?.close();
    for (const r of running) await r.h.stop().catch(() => undefined);
    await elector?.stop();
    // Running jobs get most of the budget; unfinished ones are retried elsewhere after their lease expires.
    await runner?.stop(Math.max(1000, cfg.shutdownTimeoutMs - 5000));
    await dispatcher?.stop();
    await pgListener?.stop();
    gateway?.close();
    const reap = setInterval(() => app.server.closeIdleConnections(), 250);
    await app.close();
    clearInterval(reap);
    await nodes?.stop();
    await db?.close();
    app.log.info('shutdown complete');
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  app.log.info({ version: VERSION, node_id: nodeId, ...(spec ? { cluster_child: spec.kind === 'api' ? `api:${spec.index}` : 'jobs' } : {}), modules: modules.map((m) => m.name), config: redacted(cfg) }, 'FiberCore started');
  for (const s of services) {
    if (state.draining) break;
    try { running.push({ name: s.name, h: await s.start() }); app.log.info({ service: s.name }, 'service started'); }
    catch (e) { app.log.error({ service: s.name, err: (e as Error).message }, 'service failed to start'); }
  }
  if (cfg.roles.has('collector') && !state.draining) running.push({ name: 'collector', h: await startCollectorAgent(cfg, mlog, VERSION) });
  if (db && cfg.roles.has('api') && (child?.index ?? 0) === 0) for (const m of modules) if (!state.draining) await Promise.resolve(m.started?.()).catch((e) => app.log.warn({ module: m.name, err: (e as Error).message }, 'module start-up notice failed'));
}

async function main() {
  // Under Passenger (cPanel) the loader requires this file; its argv is not ours.
  const underPassenger = 'PhusionPassenger' in globalThis;
  const cmd = underPassenger ? 'start' : (process.argv[2] ?? 'start');
  if (cmd === 'keygen') { process.stdout.write(randomBytes(32).toString('base64') + '\n'); return; }
  if (cmd === 'selftest') { await selftest(); return; }
  if (cmd === 'kms-wrap') process.exit(await kmsWrap(process.argv.slice(3)));
  if (cmd === 'health') {
    // Reads PORT only, so a container health check never depends on the full config.
    const port = process.env.PORT ?? '3000';
    if (!/^\d+$/.test(port)) process.exit(0);
    try { const r = await fetch(`http://127.0.0.1:${port}/health/live`, { signal: AbortSignal.timeout(3000) }); process.exit(r.ok ? 0 : 1); } catch { process.exit(1); }
  }
  const standalone = MODULES.find((m) => m.commands?.[cmd]?.noDatabase)?.commands?.[cmd];
  if (standalone) {
    // Needs neither configuration nor a database (e.g. simulate-olt).
    const noop = () => undefined;
    process.exit(await standalone.run({ cfg: null as never, roles: new Set(), db: null as never, log: { info: noop, warn: noop, error: noop }, routes: noop, http: noop, job: noop, sink: noop, realtimeAuth: noop, metrics: noop, periodic: noop, service: noop, listen: noop }, process.argv.slice(3)));
  }
  const loaded = config();
  // Migrations never read a secret: they run without asking the key store (a migration Job needs no KMS access).
  if (cmd === 'migrate') { await runMigrations(loaded); return; }
  const cfg = await withMasterKeys(loaded);
  if (cmd === 'config') { process.stdout.write(JSON.stringify(redacted(cfg), null, 2) + '\n'); return; }
  if (cmd === 'rotate-key' || cmd === 'key-status') process.exit(await keyCommand(cfg, cmd, process.argv.slice(3)));
  if (cmd !== 'start') {
    const rc = await runModuleCommand(cfg, cmd, process.argv.slice(3));
    if (rc >= 0) process.exit(rc);
    const known = ['start', 'migrate', 'config', 'keygen', 'kms-wrap', 'selftest', 'health', 'rotate-key', 'key-status', ...MODULES.flatMap((m) => Object.keys(m.commands ?? {}))];
    process.stderr.write(`unknown command "${cmd}" (commands: ${known.join(', ')})\n`); process.exit(64);
  }
  if (cfg.apiProcesses > 1 && cfg.roles.has('api') && cluster.isPrimary) {
    // Passenger (cPanel) starts and balances its own processes (PassengerMinInstances, sticky sessions there).
    if (underPassenger) log('warn', { FC_API_PROCESSES: cfg.apiProcesses }, 'FC_API_PROCESSES is ignored under Passenger, which runs its own processes');
    else { await supervise(cfg); return; }
  }
  await start(cfg);
}

/** FC_API_PROCESSES > 1: migrate once, then run the API processes and one process with the other roles (FC-P10-008). */
async function supervise(cfg: Config) {
  mkdirSync(cfg.dataDir, { recursive: true });
  if (cfg.migrateOnStart) await runMigrations(cfg);
  runPrimary({
    apiProcesses: cfg.apiProcesses,
    poolMax: cfg.databasePoolMax,
    otherRoles: [...cfg.roles].filter((r) => r !== 'api'),
    shutdownTimeoutMs: cfg.shutdownTimeoutMs,
    log: plainLog,
  });
}

/**
 * `rotate-key`: re-wrap every sealed value under FC_MASTER_KEY, using the keys
 * in FC_MASTER_KEY_PREVIOUS to open them; `key-status`: which key wraps what
 * (FC-P10-013). Values are declared by the modules (FcModule.sealed).
 */
async function keyCommand(cfg: Config, cmd: 'rotate-key' | 'key-status', args: string[]): Promise<number> {
  const keys = cfg.masterKey!;
  const values = { columns: MODULES.flatMap((m) => m.sealed?.columns ?? []), files: MODULES.flatMap((m) => m.sealed?.files ?? []) };
  const out = (l: string) => process.stdout.write(`${l}\n`);
  const db = new Database({ connectionString: cfg.databaseUrl!, max: 2, applicationName: `fibercore-cli-${cmd}` });
  try {
    if (cmd === 'key-status') {
      const s = await keyStatus(db, cfg, keys, values);
      if (args.includes('--json')) out(JSON.stringify(s, null, 2)); else printStatus(s, out);
      return args.includes('--check') && (s.remaining > 0 || s.undeclared.some((u) => Object.keys(u.kids).length)) ? 1 : 0;
    }
    const before = await keyStatus(db, cfg, keys, values);
    if (before.remaining === 0) { printStatus(before, out); return 0; }
    out(`re-wrapping ${before.remaining} value(s) under ${keys.kid}`);
    const results = await rotateSealed(db, cfg, keys, values, { onProgress: (r) => out(`  ${r.where.padEnd(44)} ${r.rewrapped} re-wrapped${r.failed ? `, ${r.failed} FAILED (${r.errors.join('; ')})` : ''}`) });
    const after = await keyStatus(db, cfg, keys, values);
    const rewrapped = results.reduce((n, r) => n + r.rewrapped, 0), failed = results.reduce((n, r) => n + r.failed, 0);
    // The whole installation changed key: every tenant's audit trail records it.
    await db.system(async (tx) => {
      const tenants = (await sql<{ id: string }>`SELECT id FROM iam.tenant`.execute(tx)).rows;
      for (const t of tenants) await recordAudit(tx, { tenantId: t.id, actor: { type: 'system', id: null, label: 'rotate-key' }, action: 'system.master_key_rotated', outcome: after.remaining ? 'failure' : 'success', metadata: { key_id: keys.kid, from: [...new Set(before.uses.flatMap((u) => Object.keys(u.kids)))].filter((k) => k !== keys.kid), rewrapped, failed, remaining: after.remaining } });
    });
    printStatus(after, out);
    return after.remaining ? 1 : 0;
  } finally { await db.close(); }
}

/** Module CLI commands (`node server.js <command> [args]`), run with a database but no HTTP. */
async function runModuleCommand(cfg: Config, cmd: string, args: string[]): Promise<number> {
  const mod = MODULES.find((m) => m.commands?.[cmd]);
  if (!mod) return -1;
  if (!cfg.databaseUrl) return -1;
  const noop = () => undefined;
  const db = new Database({ connectionString: cfg.databaseUrl, max: 2, applicationName: `fibercore-cli-${cmd}` });
  const quiet = { info: () => undefined, warn: (o: object, m?: string) => log('warn', o, m ?? ''), error: (o: object, m?: string) => log('error', o, m ?? '') };
  try {
    return await mod.commands![cmd]!.run({ cfg, roles: cfg.roles, db, log: quiet, routes: noop, http: noop, job: noop, sink: noop, realtimeAuth: noop, metrics: noop, periodic: noop, service: noop, listen: noop }, args);
  } finally { await db.close(); }
}

main().catch((e) => {
  log('fatal', { err: (e as Error).message }, 'startup failed');
  process.exit(1);
});
