/**
 * HTTP application factory: everything every process serves, independent of
 * modules. Separate from main.ts so tests can build it and use app.inject().
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './platform/config.ts';
import type { Database } from './platform/db.ts';
import { installErrorHandling } from './platform/errors.ts';
import { installWebUi } from './platform/webui.ts';

export interface AppDeps {
  readonly cfg: Config;
  readonly version: string;
  readonly appDir: string;
  readonly db: Database | null;
  /** Extra readiness checks; a value starting with "failed" makes the node unready. */
  readonly checks?: () => Record<string, string>;
  readonly isReady: () => boolean;
  readonly isDraining: () => boolean;
  readonly metrics?: readonly (() => string[])[];
  /** In a cluster (FC-P10-008): receives this process's metric lines, and answers /metrics for every process. */
  readonly cluster?: { setMetrics(fn: () => string[]): void; metrics(): Promise<string> };
  readonly logger?: boolean;
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function buildApp(d: AppDeps): FastifyInstance {
  const { cfg } = d;
  const app = Fastify({
    logger: d.logger === false ? false : { level: cfg.logLevel, redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'] },
    trustProxy: cfg.trustProxy,
    forceCloseConnections: 'idle',
    return503OnClosing: true,
    bodyLimit: 1024 * 1024,
    requestIdHeader: false,
    requestIdLogLabel: 'request_id',
    // P4 §2: a client-supplied X-Request-Id (≤ 128 safe chars) is kept, otherwise req_<random>.
    genReqId: (req) => {
      const h = req.headers['x-request-id'];
      return typeof h === 'string' && REQUEST_ID.test(h) ? h : `req_${randomBytes(12).toString('base64url')}`;
    },
    ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array', allErrors: true } },
  });
  let requests = 0;
  app.addHook('onRequest', async (req, reply) => { requests++; reply.header('x-request-id', req.id); });
  app.addHook('onSend', async (req, reply) => {
    // NFR-SEC-004 baseline; the UI module adds its CSP for HTML.
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    if (req.protocol === 'https') reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    else if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-cache');
    // While draining, close each connection after its response (FC-P7-001 §7.4).
    if (d.isDraining()) reply.header('connection', 'close');
  });
  installErrorHandling(app);

  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_req, reply) => {
    const checks: Record<string, string> = { ...(d.checks?.() ?? {}) };
    let ok = d.isReady() && !d.isDraining();
    if (d.isDraining()) checks.node = 'draining';
    if (d.db) {
      try { await d.db.ping(); checks.database = 'ok'; } catch (e) { checks.database = `failed: ${(e as Error).message}`; }
    }
    if (Object.values(checks).some((v) => v.startsWith('failed'))) ok = false;
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'unavailable', version: d.version, roles: [...cfg.roles], pid: process.pid, checks });
  });
  const metricLines = (): string[] => {
    const m = process.memoryUsage();
    const pool = d.db?.stats();
    const prep = d.db?.prepared?.stats;
    return [
      '# TYPE fc_build_info gauge', `fc_build_info{version="${d.version}",node="${process.version}"} 1`,
      '# TYPE process_resident_memory_bytes gauge', `process_resident_memory_bytes ${m.rss}`,
      '# TYPE fc_http_requests_total counter', `fc_http_requests_total ${requests}`,
      '# TYPE fc_db_pool_connections gauge',
      `fc_db_pool_connections{state="total"} ${pool?.total ?? 0}`, `fc_db_pool_connections{state="idle"} ${pool?.idle ?? 0}`, `fc_db_pool_connections{state="waiting"} ${pool?.waiting ?? 0}`,
      ...(prep ? ['# TYPE fc_db_prepared_statements gauge', `fc_db_prepared_statements ${prep.prepared}`,
        '# TYPE fc_db_parameterised_queries_total counter', `fc_db_parameterised_queries_total{prepared="true"} ${prep.executions}`, `fc_db_parameterised_queries_total{prepared="false"} ${prep.unprepared}`] : []),
      ...(d.metrics ?? []).flatMap((f) => f()),
    ];
  };
  d.cluster?.setMetrics(metricLines);
  app.get('/metrics', async (req, reply) => {
    if (cfg.metricsToken && req.headers.authorization !== `Bearer ${cfg.metricsToken}`) return reply.code(401).type('text/plain').send('unauthorized\n');
    if (d.cluster) return reply.type('text/plain; version=0.0.4').send(await d.cluster.metrics());
    return reply.type('text/plain; version=0.0.4').send(metricLines().join('\n') + '\n');
  });
  app.get('/api/v1/version', async () => ({ version: d.version, node: process.version, roles: [...cfg.roles] }));

  installWebUi(app, resolve(d.appDir, 'public'), { imgOrigins: cfg.map.tileUrl ? [new URL(cfg.map.tileUrl.replace(/[{}]/g, '')).origin] : [] });

  if (cfg.testRoutes) {
    app.get('/__test/slow', async (req) => {
      const ms = Math.min(10_000, Number((req.query as { ms?: string }).ms ?? 1000));
      await new Promise((r) => setTimeout(r, ms));
      return { slept: ms, pid: process.pid };
    });
  }
  return app;
}
