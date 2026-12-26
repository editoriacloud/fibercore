/** Build an API app with the given modules against the test database, the way main.ts wires them. */
import { randomBytes } from 'node:crypto';
import { Keyring } from '../../src/platform/crypto.ts';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.ts';
import { loadConfig } from '../../src/platform/config.ts';
import type { Database } from '../../src/platform/db.ts';
import type { FcModule } from '../../src/platform/modules.ts';
import type { JobHandler } from '../../src/platform/jobs.ts';
import { deriveSetupToken } from '../../src/modules/iam/setup.ts';
import { PgListener } from '../../src/platform/listen.ts';
import { TEST_URL, quietLog } from './db.ts';

export const MASTER = randomBytes(32);
export const KEYS = new Keyring(MASTER);
export const PW = 'correct horse battery staple';

/** Job handlers registered by the modules are put in `jobs` when given (tests run their own JobRunner). */
export async function buildTestApp(db: Database, modules: FcModule[], jobs?: Map<string, JobHandler>, onRoute?: (r: import('fastify').RouteOptions) => void, env: Record<string, string> = {}): Promise<FastifyInstance> {
  const cfg = loadConfig({ env: { DATABASE_URL: TEST_URL ?? 'postgres://x@y/z', FC_MASTER_KEY: MASTER.toString('base64'), NODE_ENV: 'test', ...env }, appDir: '/nonexistent', fileExists: () => false });
  const app = buildApp({ cfg, version: 't', appDir: '/nonexistent', db, isReady: () => true, isDraining: () => false, logger: false });
  if (onRoute) app.addHook('onRoute', onRoute);
  const routes: { p: (api: FastifyInstance) => Promise<void> | void; root: boolean }[] = [];
  const hooks: ((app: FastifyInstance) => void)[] = [];
  // A real LISTEN connection, as main.ts gives each process (closed with the app).
  const listener = new PgListener(TEST_URL ?? 'postgres://x@y/z', quietLog);
  for (const m of modules) await m.register({ cfg, roles: cfg.roles, db, log: quietLog, routes: (p, x) => routes.push({ p, root: !!x?.root }), http: (f) => hooks.push(f), job(k, h) { jobs?.set(k, h); }, sink() {}, realtimeAuth() {}, metrics() {}, periodic() {}, service() {},
    listen: (ch, fn, resync) => { listener.on(ch, fn); if (resync) listener.onReconnect(resync); } });
  if (listener.channels.length) { await listener.start(); app.addHook('onClose', async () => { await listener.stop(); }); }
  for (const h of hooks) h(app);
  for (const r of routes) await app.register(async (api) => { await r.p(api); }, r.root ? {} : { prefix: '/api/v1' });
  await app.ready();
  return app;
}

export type Res = { statusCode: number; json(): any; headers: Record<string, any>; body: string };

export function client(app: () => FastifyInstance) {
  const call = (method: string, url: string, token?: string | null, payload?: unknown, headers: Record<string, string> = {}): Promise<Res> =>
    app().inject({ method: method as 'GET', url: `/api/v1${url}`, payload: payload as object, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }) as unknown as Promise<Res>;
  const tokenOf = async (email: string, password = PW) => { const r = await call('POST', '/auth/login', null, { email, password }); assert.equal(r.statusCode, 200, r.body); return r.json().access_token as string; };
  return { call, tokenOf };
}

/** First-run setup: returns the admin's token and tenant id. */
export async function setupAdmin(db: Database, call: ReturnType<typeof client>['call'], slug = 'acme') {
  const inst = await db.system(async (tx) => (await sql<{ id: string }>`SELECT id FROM ops.installation`.execute(tx)).rows[0]!.id);
  const r = await call('POST', '/setup', null, { setup_token: deriveSetupToken(MASTER, inst), tenant: { slug, name: slug }, admin: { email: `admin@${slug}.test`, display_name: 'Admin', password: PW } });
  assert.equal(r.statusCode, 201, r.body);
  const token = r.json().access_token as string;
  const me = (await call('GET', '/auth/me', token)).json();
  return { token, tenantId: me.tenant.id as string, userId: me.id as string };
}

/** A second tenant with an admin, created directly (setup works only once). */
export async function otherTenant(db: Database, slug: string): Promise<{ tenantId: string; email: string }> {
  const hash = await db.system(async (tx) => (await sql<{ h: string }>`SELECT password_hash AS h FROM iam.user ORDER BY created_at LIMIT 1`.execute(tx)).rows[0]!.h);
  return db.system(async (tx) => {
    const t = (await sql<{ id: string }>`INSERT INTO iam.tenant (slug, name) VALUES (${slug}, ${slug}) RETURNING id`.execute(tx)).rows[0]!.id;
    const u = (await sql<{ id: string }>`INSERT INTO iam.user (tenant_id, email, display_name, password_hash, status) VALUES (${t}, ${`admin@${slug}.test`}, 'Admin', ${hash}, 'active') RETURNING id`.execute(tx)).rows[0]!.id;
    await sql`INSERT INTO iam.role_assignment (tenant_id, user_id, role_id) SELECT ${t}, ${u}, id FROM iam.role WHERE key = 'tenant_admin' AND tenant_id IS NULL`.execute(tx);
    return { tenantId: t, email: `admin@${slug}.test` };
  });
}
