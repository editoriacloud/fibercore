/**
 * FiberCore process entry point. Bundled to a single CommonJS `server.js`
 * (CON-06), the startup file for cPanel/Passenger, systemd, Docker and
 * Kubernetes alike (CON-05: one artefact, behaviour by configuration).
 *
 *   node server.js            start (roles from FC_ROLE, default "all")
 *   node server.js migrate    apply pending migrations and exit
 *   node server.js selftest   check bundled transports and crypto, then exit
 *   node server.js keygen     print a new FC_MASTER_KEY
 *   node server.js config     validate configuration and print it redacted
 *   node server.js health     exit 0 if /health/live answers (container health checks)
 *
 * REFERENCE SKELETON: the worker and poller loops below are explicit stubs.
 * Phase 8 replaces them with the real modules; the lifecycle around them
 * (config, migrations, leadership, health, shutdown) is what this proves.
 */

import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { Server as SocketServer } from 'socket.io';
import pg from 'pg';
import { loadConfig, redacted, ConfigError, type Config } from './config.ts';
import { readMigrations, migrate, checkServer } from './migrate.ts';
import { LeaderElector } from './leader.ts';
import { seal, open, keyId, hashPassword, verifyPassword } from './crypto.ts';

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
      process.stderr.write(`\nFiberCore cannot start: ${e.message}\n\nSee docs/phase-7/01-deployment-design.md §5 for every variable.\n\n`);
      process.exit(78); // EX_CONFIG: systemd/containers see a config error, not a crash loop of unknown cause
    }
    throw e;
  }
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
  results.envelope = open(new Map([[keyId(key), key]]), sealed, 'selftest:1') === 'olt-password' ? 'ok (AES-256-GCM)' : 'FAILED';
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
  const app = Fastify({
    logger: { level: cfg.logLevel, redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'] },
    trustProxy: cfg.trustProxy,
    // Long-poll and SSE connections are closed explicitly during shutdown.
    forceCloseConnections: 'idle',
    return503OnClosing: true,
  });
  const state = { ready: false, shuttingDown: false, migrations: 'pending' as string, leader: false, startedAt: Date.now(), wsClients: 0, requests: 0 };
  app.addHook('onRequest', async () => { state.requests++; });
  // While draining, answer and then close the connection: a keep-alive socket
  // left open after its last response would hold close() until the timeout.
  app.addHook('onSend', async (_req, reply) => { if (state.shuttingDown) reply.header('connection', 'close'); });

  if (cfg.migrateOnStart && cfg.roles.size && !cfg.roles.has('collector')) {
    const res = await runMigrations(cfg);
    state.migrations = `ok (${res.alreadyApplied + res.applied.length} applied, ${res.applied.length} this start)`;
  } else {
    state.migrations = 'skipped';
    if (cfg.databaseUrl) {
      const c = new pg.Client({ connectionString: cfg.databaseUrl, application_name: 'fibercore-preflight' });
      await c.connect();
      try { await preflight(c, cfg); } finally { await c.end(); }
    }
  }

  const pool = cfg.databaseUrl ? new pg.Pool({ connectionString: cfg.databaseUrl, max: cfg.databasePoolMax, application_name: `fibercore-${[...cfg.roles].join('+')}` }) : null;
  pool?.on('error', (e) => app.log.warn({ err: e.message }, 'idle database client error'));

  // ---- API role ----
  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_req, reply) => {
    const checks: Record<string, string> = { migrations: state.migrations };
    let ok = !state.shuttingDown && state.ready;
    if (pool) {
      try {
        await Promise.race([pool.query('SELECT 1'), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000))]);
        checks.database = 'ok';
      } catch (e) {
        checks.database = `failed: ${(e as Error).message}`;
        ok = false;
      }
    }
    if (cfg.roles.has('scheduler')) checks.scheduler = state.leader ? 'leader' : 'standby';
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'unavailable', version: VERSION, roles: [...cfg.roles], pid: process.pid, checks });
  });
  app.get('/metrics', async (req, reply) => {
    if (cfg.metricsToken && req.headers.authorization !== `Bearer ${cfg.metricsToken}`) return reply.code(401).send('unauthorized\n');
    const m = process.memoryUsage();
    const lines = [
      '# TYPE fc_build_info gauge', `fc_build_info{version="${VERSION}",node="${process.version}"} 1`,
      '# TYPE process_resident_memory_bytes gauge', `process_resident_memory_bytes ${m.rss}`,
      '# TYPE fc_http_requests_total counter', `fc_http_requests_total ${state.requests}`,
      '# TYPE fc_scheduler_leader gauge', `fc_scheduler_leader ${state.leader ? 1 : 0}`,
      '# TYPE fc_realtime_clients gauge', `fc_realtime_clients ${state.wsClients}`,
      '# TYPE fc_db_pool_total gauge', `fc_db_pool_total ${pool?.totalCount ?? 0}`,
    ];
    return reply.type('text/plain; version=0.0.4').send(lines.join('\n') + '\n');
  });
  app.get('/api/v1/version', async () => ({ version: VERSION, node: process.version, roles: [...cfg.roles] }));
  const indexPath = resolve(APP_DIR, 'public/index.html');
  const indexHtml = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : '<!doctype html><title>FiberCore</title><p>FiberCore is running.</p>';
  app.get('/', async (_req, reply) => reply.type('text/html; charset=utf-8').header('content-security-policy', "default-src 'self'").send(indexHtml));
  if (cfg.testRoutes) {
    app.get('/__test/slow', async (req) => {
      const ms = Math.min(10_000, Number((req.query as { ms?: string }).ms ?? 1000));
      await new Promise((r) => setTimeout(r, ms));
      return { slept: ms, pid: process.pid };
    });
  }

  // Realtime: Socket.IO falls back to HTTP long-polling where the proxy
  // (some cPanel/Apache/LiteSpeed set-ups) does not pass WebSocket upgrades.
  const io = new SocketServer(app.server, { path: '/api/v1/realtime', serveClient: false, transports: ['polling', 'websocket'] });
  io.on('connection', (sock) => {
    state.wsClients++;
    sock.emit('cloudevent', { specversion: '1.0', type: 'fibercore.ping', source: '/system', id: randomBytes(8).toString('hex'), time: new Date().toISOString(), data: { pid: process.pid } });
    sock.on('disconnect', () => { state.wsClients--; });
  });

  // ---- Singleton and background roles ----
  let elector: LeaderElector | null = null;
  let tick: NodeJS.Timeout | null = null;
  if (cfg.roles.has('scheduler') && cfg.databaseUrl) {
    elector = new LeaderElector({ databaseUrl: cfg.databaseSessionUrl!, retryMs: Number(process.env.FC_LEADER_RETRY_MS ?? 5000), heartbeatMs: 2000, log: { info: (o, m) => app.log.info(o, m), warn: (o, m) => app.log.warn(o, m) }, onChange: (l) => { state.leader = l; } });
    elector.start();
    // STUB: the real scheduler enqueues due polls, backups and maintenance here.
    tick = setInterval(() => { if (state.leader) app.log.debug('scheduler tick (stub)'); }, 10_000);
    tick.unref();
  }
  for (const r of ['worker', 'poller'] as const) if (cfg.roles.has(r)) app.log.info({ role: r }, `${r} role started (stub: Phase 8 module)`);

  // ---- Listen ----
  // Passenger replaces listen() with its own socket; elsewhere PORT/HOST apply.
  if (cfg.listen.path) await app.listen({ path: cfg.listen.path });
  else await app.listen({ port: cfg.listen.port!, host: cfg.listen.host });
  state.ready = true;
  app.log.info({ version: VERSION, config: redacted(cfg) }, 'FiberCore started');

  // ---- Graceful shutdown (NFR-AVL-002) ----
  const shutdown = async (signal: string) => {
    if (state.shuttingDown) return;
    state.shuttingDown = true;
    app.log.info({ signal, timeoutMs: cfg.shutdownTimeoutMs }, 'shutting down: draining requests');
    const force = setTimeout(() => { app.log.error('shutdown timeout reached; exiting'); process.exit(1); }, cfg.shutdownTimeoutMs);
    force.unref();
    if (tick) clearInterval(tick);
    await elector?.stop();
    io.close(); // also closes realtime transports so the HTTP server can drain
    const reap = setInterval(() => app.server.closeIdleConnections(), 250);
    await app.close(); // stops accepting, waits for in-flight requests
    clearInterval(reap);
    await pool?.end();
    app.log.info('shutdown complete');
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

async function main() {
  // Under Passenger (cPanel) the loader requires this file; its argv is not ours.
  const underPassenger = 'PhusionPassenger' in globalThis;
  const cmd = underPassenger ? 'start' : (process.argv[2] ?? 'start');
  if (cmd === 'keygen') { process.stdout.write(randomBytes(32).toString('base64') + '\n'); return; }
  if (cmd === 'selftest') { await selftest(); return; }
  if (cmd === 'health') {
    // Reads PORT only, so a container health check never depends on the full config.
    const port = process.env.PORT ?? '3000';
    if (!/^\d+$/.test(port)) process.exit(0);
    try { const r = await fetch(`http://127.0.0.1:${port}/health/live`, { signal: AbortSignal.timeout(3000) }); process.exit(r.ok ? 0 : 1); } catch { process.exit(1); }
  }
  const cfg = config();
  if (cmd === 'config') { process.stdout.write(JSON.stringify(redacted(cfg), null, 2) + '\n'); return; }
  if (cmd === 'migrate') { await runMigrations(cfg); return; }
  if (cmd !== 'start') { process.stderr.write(`unknown command "${cmd}"\n`); process.exit(64); }
  await start(cfg);
}

main().catch((e) => {
  log('fatal', { err: (e as Error).message }, 'startup failed');
  process.exit(1);
});
