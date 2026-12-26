/** Module 2 (IAM) end-to-end through HTTP injection against a real database. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Keyring } from '../src/platform/crypto.ts';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/platform/config.ts';
import type { Database } from '../src/platform/db.ts';
import type { FcModule } from '../src/platform/modules.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { installGuard } from '../src/modules/iam/guard.ts';
import { Authenticator } from '../src/modules/iam/authenticator.ts';
import { SigningKeys } from '../src/modules/iam/tokens.ts';
import { deriveSetupToken } from '../src/modules/iam/setup.ts';
import { hotp, stepAt, unbase32 } from '../src/modules/iam/totp.ts';
import { needsDb, openDb, resetDatabase, TEST_URL, quietLog } from './helpers/db.ts';

const MASTER = randomBytes(32);
const PW = 'correct horse battery staple';
let db: Database;
let app: FastifyInstance;
let rtAuth: ((h: { headers: Record<string, string>; auth: Record<string, unknown> }) => Promise<unknown>)[] = [];

async function mkApp(o: { loginPerMinute?: number } = {}): Promise<{ app: FastifyInstance; mod: FcModule }> {
  const cfg = loadConfig({ env: { DATABASE_URL: TEST_URL ?? 'postgres://x@y/z', FC_MASTER_KEY: MASTER.toString('base64'), NODE_ENV: 'test', FC_PUBLIC_URL: 'https://fc.example.test' }, appDir: '/nonexistent', fileExists: () => false });
  const a = buildApp({ cfg, version: 't', appDir: '/nonexistent', db, isReady: () => true, isDraining: () => false, logger: false });
  const mod = createIamModule({ reuseGraceS: 0, loginPerMinute: o.loginPerMinute ?? 1000 });
  const routes: { p: (api: FastifyInstance) => Promise<void> | void; root: boolean }[] = [];
  const hooks: ((app: FastifyInstance) => void)[] = [];
  await mod.register({ cfg, roles: cfg.roles, db, log: quietLog, routes: (p, x) => routes.push({ p, root: !!x?.root }), http: (f) => hooks.push(f), job() {}, sink() {}, realtimeAuth: (f) => rtAuth.push(f as never), metrics() {}, periodic() {}, service() {}, listen() {} });
  for (const h of hooks) h(a);
  // A module route nobody gave a permission must be refused at registration (deny by default).
  for (const r of routes) await a.register(async (api) => { await r.p(api); }, r.root ? {} : { prefix: '/api/v1' });
  await a.ready();
  return { app: a, mod };
}

type R = { statusCode: number; json(): any; headers: Record<string, any> };
const call = (method: string, url: string, token?: string | null, payload?: unknown, headers: Record<string, string> = {}): Promise<R> =>
  app.inject({ method: method as 'GET', url: `/api/v1${url}`, payload: payload as object, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }) as unknown as Promise<R>;
const login = async (email: string, password = PW) => call('POST', '/auth/login', null, { email, password });
const code = (r: R) => r.json().code;
let adminToken = '';
let tenantA = '';

async function setupInstall() {
  const installation = await db.system(async (tx) => (await sql<{ id: string }>`SELECT id FROM ops.installation`.execute(tx)).rows[0]!.id);
  const token = deriveSetupToken(MASTER, installation);
  const bad = await call('POST', '/setup', null, { setup_token: 'nope', tenant: { slug: 'acme', name: 'Acme' }, admin: { email: 'admin@acme.test', display_name: 'Admin', password: PW } });
  assert.equal(bad.statusCode, 401);
  const r = await call('POST', '/setup', null, { setup_token: token, tenant: { slug: 'acme', name: 'Acme' }, admin: { email: 'admin@acme.test', display_name: 'Admin', password: PW } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.json()));
  adminToken = r.json().access_token;
  const again = await call('POST', '/setup', null, { setup_token: token, tenant: { slug: 'xx', name: 'x' }, admin: { email: 'b@x.test', display_name: 'B', password: PW } });
  assert.equal(again.statusCode, 409); assert.equal(code(again), 'setup_completed');
  tenantA = (await call('GET', '/auth/me', adminToken)).json().tenant.id;
}

async function mkUser(email: string, roles: unknown[], token = adminToken, extra: Record<string, unknown> = {}) {
  const r = await call('POST', '/users', token, { email, display_name: email, password: PW, must_change_password: false, roles, ...extra });
  assert.equal(r.statusCode, 201, JSON.stringify(r.json()));
  return r.json().id as string;
}
const tokenFor = async (email: string) => { const r = await login(email); assert.equal(r.statusCode, 200, JSON.stringify(r.json())); return r.json().access_token as string; };

describe('iam', needsDb, () => {
  before(async () => {
    await resetDatabase();
    db = openDb();
    ({ app } = await mkApp());
  });
  after(async () => { await app?.close(); await db?.close(); });

  test('first-run setup: needs token, creates admin, then closes', async () => {
    assert.equal((await call('GET', '/setup')).json().needs_setup, true);
    await setupInstall();
    assert.equal((await call('GET', '/setup')).json().needs_setup, false);
  });

  test('deny by default: a route without a permission cannot be registered', async () => {
    const cfg = loadConfig({ env: { DATABASE_URL: TEST_URL!, FC_MASTER_KEY: MASTER.toString('base64'), NODE_ENV: 'test' }, appDir: '/nonexistent', fileExists: () => false });
    const a = buildApp({ cfg, version: 't', appDir: '/nonexistent', db, isReady: () => true, isDraining: () => false, logger: false });
    installGuard(a, new Authenticator(db, new SigningKeys(db, new Keyring(MASTER), { issuer: 'x' })));
    await assert.rejects(async () => { await a.register(async (api) => { api.get('/oops', async () => 'x'); }, { prefix: '/api/v1' }); await a.ready(); }, /permission/);
    await a.close().catch(() => undefined);
  });

  test('me, JWKS and tampered tokens', async () => {
    const me = await call('GET', '/auth/me', adminToken);
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().type, 'user');
    assert.ok(me.json().permissions.some((g: { permission: string }) => g.permission === 'user:create'));
    const jwks = await app.inject({ method: 'GET', url: '/.well-known/jwks.json' });
    assert.equal(jwks.statusCode, 200);
    const k = jwks.json().keys[0];
    assert.equal(k.kty, 'OKP'); assert.equal(k.crv, 'Ed25519'); assert.equal(k.d, undefined);
    const [h, p, s] = adminToken.split('.');
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...claims, sub: '00000000-0000-7000-8000-000000000000' })).toString('base64url')}.${s}`;
    assert.equal((await call('GET', '/auth/me', forged)).statusCode, 401);
    assert.equal((await call('GET', '/auth/me', 'garbage')).statusCode, 401);
    assert.equal((await call('GET', '/auth/me')).statusCode, 401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
    assert.equal((await call('GET', '/auth/me', none)).statusCode, 401);
  });

  test('uniform 401 and lockout after repeated failures', async () => {
    await mkUser('lock@acme.test', []);
    const unknown = await login('nobody@acme.test', 'x');
    const wrong = await login('lock@acme.test', 'wrong password');
    assert.equal(unknown.statusCode, 401); assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.json().detail, wrong.json().detail);
    for (let i = 0; i < 4; i++) await login('lock@acme.test', 'wrong password');
    const locked = await login('lock@acme.test');
    assert.equal(locked.statusCode, 401, 'correct password refused while locked');
    assert.equal(locked.json().detail, wrong.json().detail);
    await db.system((tx) => sql`UPDATE iam.user SET locked_until = NULL WHERE email = 'lock@acme.test'`.execute(tx));
    assert.equal((await login('lock@acme.test')).statusCode, 200);
  });

  test('refresh rotation and reuse detection', async () => {
    const l = (await login('admin@acme.test')).json();
    const r1 = await call('POST', '/auth/refresh', null, { refresh_token: l.refresh_token });
    assert.equal(r1.statusCode, 200);
    assert.notEqual(r1.json().refresh_token, l.refresh_token);
    const reuse = await call('POST', '/auth/refresh', null, { refresh_token: l.refresh_token });
    assert.equal(reuse.statusCode, 401);
    // The whole session is gone: the rotated token and its access token too.
    assert.equal((await call('POST', '/auth/refresh', null, { refresh_token: r1.json().refresh_token })).statusCode, 401);
    assert.equal((await call('GET', '/auth/me', r1.json().access_token)).statusCode, 401);
  });

  test('browser mode: HttpOnly cookie, CSRF header required', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@acme.test', password: PW }, headers: { 'x-requested-with': 'fibercore' } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().refresh_token, undefined);
    const set = String(r.headers['set-cookie']);
    assert.match(set, /fc_refresh=/); assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/); assert.match(set, /Secure/); assert.match(set, /Path=\/api\/v1\/auth/);
    const cookie = set.split(';')[0]!;
    const noCsrf = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie } });
    assert.equal(noCsrf.statusCode, 401);
    const ok = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie, 'x-requested-with': 'fibercore' } });
    assert.equal(ok.statusCode, 200);
  });

  test('logout ends the session at once', async () => {
    const t = await tokenFor('admin@acme.test');
    assert.equal((await call('POST', '/auth/logout', t)).statusCode, 204);
    assert.equal((await call('GET', '/auth/me', t)).statusCode, 401);
  });

  test('TOTP: enrol, challenge, replay refused, recovery code once', async () => {
    await mkUser('mfa@acme.test', []);
    const t = await tokenFor('mfa@acme.test');
    const en = await call('POST', '/auth/mfa/totp', t);
    assert.equal(en.statusCode, 201);
    const secret = unbase32(en.json().secret);
    const now = stepAt(Date.now());
    const conf = await call('POST', '/auth/mfa/totp/confirm', t, { code: hotp(secret, now) });
    assert.equal(conf.statusCode, 200, JSON.stringify(conf.json()));
    const recovery: string[] = conf.json().recovery_codes;
    assert.equal(recovery.length, 10);

    const ch = (await login('mfa@acme.test')).json();
    assert.equal(ch.status, 'mfa_required');
    assert.equal(ch.access_token, undefined);
    const replay = await call('POST', '/auth/mfa/verify', null, { challenge_token: ch.challenge_token, code: hotp(secret, now) });
    assert.equal(replay.statusCode, 401, 'a code already used cannot be used again');
    const ok = await call('POST', '/auth/mfa/verify', null, { challenge_token: ch.challenge_token, code: hotp(secret, now + 1n) });
    assert.equal(ok.statusCode, 200, JSON.stringify(ok.json()));
    assert.ok(ok.json().access_token);

    const ch2 = (await login('mfa@acme.test')).json();
    assert.equal((await call('POST', '/auth/mfa/verify', null, { challenge_token: ch2.challenge_token, code: recovery[0] })).statusCode, 200);
    const ch3 = (await login('mfa@acme.test')).json();
    assert.equal((await call('POST', '/auth/mfa/verify', null, { challenge_token: ch3.challenge_token, code: recovery[0] })).statusCode, 401);
  });

  test('admin-required MFA restricts the session to enrolment', async () => {
    await mkUser('must-mfa@acme.test', [{ role_key: 'noc_operator' }], adminToken, { mfa_required: true });
    const t = await tokenFor('must-mfa@acme.test');
    const r = await call('GET', '/users', t);
    assert.equal(r.statusCode, 403); assert.equal(code(r), 'permission_denied'); assert.equal(r.json().action, 'enrol_totp');
    assert.equal((await call('GET', '/auth/me', t)).json().restriction, 'mfa_enrolment');
    const en = await call('POST', '/auth/mfa/totp', t);
    assert.equal(en.statusCode, 201);
  });

  test('must-change-password restricts until changed', async () => {
    const r0 = await call('POST', '/users', adminToken, { email: 'newbie@acme.test', display_name: 'N', password: PW, roles: [{ role_key: 'auditor' }] });
    assert.equal(r0.statusCode, 201);
    const t = await tokenFor('newbie@acme.test');
    const r = await call('GET', '/users', t);
    assert.equal(r.statusCode, 403); assert.equal(r.json().action, 'change_password');
    const weak = await call('POST', '/auth/password', t, { current_password: PW, new_password: 'short' });
    assert.equal(weak.statusCode, 400);
    const ch = await call('POST', '/auth/password', t, { current_password: PW, new_password: 'a much better passphrase 42' });
    assert.equal(ch.statusCode, 204);
    const t2 = await tokenFor2('newbie@acme.test', 'a much better passphrase 42');
    assert.equal((await call('GET', '/users', t2)).statusCode, 200);
  });

  test('RBAC: permissions enforced, tenants isolated with 404', async () => {
    await mkUser('noc@acme.test', [{ role_key: 'noc_operator' }]);
    const noc = await tokenFor('noc@acme.test');
    const r = await call('POST', '/users', noc, { email: 'x@acme.test', display_name: 'x', password: PW });
    assert.equal(r.statusCode, 403); assert.equal(r.json().permission, 'user:create');

    // A second tenant with its own admin (created directly).
    const other = await db.system(async (tx) => (await sql<{ id: string }>`INSERT INTO iam.tenant (slug, name) VALUES ('globex', 'Globex') RETURNING id`.execute(tx)).rows[0]!.id);
    const adminA = (await call('GET', '/auth/me', adminToken)).json().id;
    const hash = (await db.tenant(tenantA, async (tx) => (await sql<{ h: string }>`SELECT password_hash AS h FROM iam.user WHERE id = ${adminA}`.execute(tx)).rows[0]!.h));
    await db.system(async (tx) => {
      const u = (await sql<{ id: string }>`INSERT INTO iam.user (tenant_id, email, display_name, password_hash, status) VALUES (${other}, 'admin@globex.test', 'G', ${hash}, 'active') RETURNING id`.execute(tx)).rows[0]!.id;
      await sql`INSERT INTO iam.role_assignment (tenant_id, user_id, role_id) SELECT ${other}, ${u}, id FROM iam.role WHERE key = 'tenant_admin' AND tenant_id IS NULL`.execute(tx);
    });
    const g = await tokenFor('admin@globex.test');
    const cross = await call('GET', `/users/${adminA}`, g);
    assert.equal(cross.statusCode, 404);
    const list = (await call('GET', '/users', g)).json().data;
    assert.deepEqual(list.map((u: { email: string }) => u.email), ['admin@globex.test']);
    assert.equal((await call('PATCH', `/users/${adminA}`, g, { status: 'disabled' })).statusCode, 404);
  });

  test('privilege escalation guard', async () => {
    // A user administrator without api_key or tenant permissions.
    const role = await call('POST', '/roles', adminToken, { key: 'user_admin', name: 'User admin', permissions: ['user:read', 'user:create', 'user:update', 'role:read'] });
    assert.equal(role.statusCode, 201, JSON.stringify(role.json()));
    await mkUser('ua@acme.test', [{ role_key: 'user_admin' }]);
    const ua = await tokenFor('ua@acme.test');
    const esc = await call('POST', '/users', ua, { email: 'evil@acme.test', display_name: 'e', password: PW, roles: [{ role_key: 'tenant_admin' }] });
    assert.equal(esc.statusCode, 422); assert.equal(code(esc), 'grant_exceeds_own');
    const adminId = (await call('GET', '/auth/me', adminToken)).json().id;
    const dis = await call('PATCH', `/users/${adminId}`, ua, { status: 'disabled' });
    assert.equal(dis.statusCode, 422, 'cannot disable a stronger account');
    const me = (await call('GET', '/auth/me', ua)).json().id;
    const own = await call('PUT', `/users/${me}/roles`, ua, { roles: [{ role_key: 'tenant_admin' }] });
    assert.equal(own.statusCode, 409, JSON.stringify(own.json()));
    // Built-ins are read-only; assigned custom roles cannot be deleted.
    const builtin = (await call('GET', '/roles', adminToken)).json().data.find((r: { key: string }) => r.key === 'auditor');
    assert.equal((await call('PATCH', `/roles/${builtin.id}`, adminToken, { name: 'x' })).statusCode, 409);
    assert.equal((await call('DELETE', `/roles/${role.json().id}`, adminToken)).statusCode, 409);
    const unknown = await call('POST', '/roles', adminToken, { key: 'bad', name: 'b', permissions: ['olt:explode'] });
    assert.equal(unknown.statusCode, 400);
  });

  test('disabling a user ends their sessions; optimistic concurrency', async () => {
    const id = await mkUser('leaver@acme.test', [{ role_key: 'auditor' }]);
    const t = await tokenFor('leaver@acme.test');
    assert.equal((await call('GET', '/auth/me', t)).statusCode, 200);
    const cur = await call('GET', `/users/${id}`, adminToken);
    const stale = await call('PATCH', `/users/${id}`, adminToken, { status: 'disabled' }, { 'if-match': '"999"' });
    assert.equal(stale.statusCode, 412);
    const r = await call('PATCH', `/users/${id}`, adminToken, { status: 'disabled' }, { 'if-match': cur.headers.etag });
    assert.equal(r.statusCode, 200, JSON.stringify(r.json()));
    assert.equal((await call('GET', '/auth/me', t)).statusCode, 401);
    assert.equal((await login('leaver@acme.test')).statusCode, 401);
    const self = (await call('GET', '/auth/me', adminToken)).json().id;
    assert.equal((await call('PATCH', `/users/${self}`, adminToken, { status: 'disabled' })).statusCode, 409);
  });

  test('API keys: scopes, secret once, revoke, CIDR, realtime', async () => {
    const tooMuch = await call('POST', '/api-keys', (await tokenFor('noc@acme.test')), { name: 'k', scopes: ['user:create'] });
    assert.equal(tooMuch.statusCode, 403);
    const k = await call('POST', '/api-keys', adminToken, { name: 'reader', scopes: ['user:read', 'role:*'] });
    assert.equal(k.statusCode, 201, JSON.stringify(k.json()));
    const secret: string = k.json().secret;
    assert.match(secret, /^fc_live_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    const stored = await db.system(async (tx) => (await sql<{ h: string }>`SELECT secret_hash AS h FROM iam.api_key WHERE id = ${k.json().id}`.execute(tx)).rows[0]!.h);
    assert.equal(stored, createHash('sha256').update(secret.slice(17)).digest('hex'));
    const viaKey = (m: string, u: string, body?: unknown) => app.inject({ method: m as 'GET', url: `/api/v1${u}`, headers: { 'x-api-key': secret }, payload: body as object });
    assert.equal((await viaKey('GET', '/users')).statusCode, 200);
    assert.equal((await viaKey('GET', '/roles')).statusCode, 200);
    assert.equal((await viaKey('POST', '/users', { email: 'k@acme.test', display_name: 'k', password: PW })).statusCode, 403, 'outside the key scopes');
    assert.equal((await call('GET', '/api-keys', adminToken)).json().data.some((x: { secret?: string }) => x.secret), false, 'the secret is shown once');
    assert.ok(await rtAuth[0]!({ headers: {}, auth: { token: secret } }));
    assert.equal(await rtAuth[0]!({ headers: {}, auth: { token: 'fc_live_xxxxxxxx_' + 'a'.repeat(43) } }), null);
    assert.equal((await call('DELETE', `/api-keys/${k.json().id}`, adminToken)).statusCode, 204);
    assert.equal((await viaKey('GET', '/users')).statusCode, 401);
    const esc = await call('POST', '/api-keys', (await tokenFor('ua@acme.test')), { name: 'x', scopes: ['tenant:update'] });
    assert.equal(esc.statusCode, 403, 'ua lacks api_key:create');

    const fenced = await call('POST', '/api-keys', adminToken, { name: 'fenced', scopes: ['user:read'], allowed_cidrs: ['203.0.113.0/24'] });
    assert.equal(fenced.statusCode, 201);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/users', headers: { 'x-api-key': fenced.json().secret } })).statusCode, 401, 'request from 127.0.0.1');
    assert.equal((await call('POST', '/api-keys', adminToken, { name: 'b', scopes: ['user:read'], allowed_cidrs: ['nonsense'] })).statusCode, 400);
  });

  test('admin password reset forces a change and ends sessions', async () => {
    const id = (await call('GET', '/users?email=noc@acme.test', adminToken)).json().data[0].id;
    const t = await tokenFor('noc@acme.test');
    assert.equal((await call('POST', `/users/${id}/reset-password`, adminToken, { password: 'temporary passphrase 77' })).statusCode, 204);
    assert.equal((await call('GET', '/auth/me', t)).statusCode, 401);
    const t2 = await tokenFor2('noc@acme.test', 'temporary passphrase 77');
    assert.equal((await call('GET', '/auth/me', t2)).json().restriction, 'password_change');
  });

  test('own preferences, saved views (own, shared, read-only to others) and UI config', async () => {
    assert.equal((await call('PATCH', '/auth/me', adminToken, { locale: 'ar', timezone: 'Africa/Nairobi' })).statusCode, 204);
    const me = (await call('GET', '/auth/me', adminToken)).json();
    assert.equal(me.locale, 'ar'); assert.equal(me.timezone, 'Africa/Nairobi');
    assert.equal(code(await call('PATCH', '/auth/me', adminToken, { timezone: 'Mars/Olympus' })), 'validation_failed');
    assert.equal((await call('PATCH', '/auth/me', adminToken, { locale: null })).statusCode, 204);
    assert.equal((await call('GET', '/auth/me', adminToken)).json().locale, undefined);
    assert.deepEqual((await call('GET', '/ui/config', adminToken)).json(), { map: { tile_url: null, attribution: null } });

    const v = await call('POST', '/auth/views', adminToken, { page: 'onus', name: 'Weak signal', query: { rx_below: -27, state: 'online' }, columns: ['serial', 'rx'] });
    assert.equal(v.statusCode, 201, JSON.stringify(v.json()));
    assert.equal(v.json().mine, true); assert.deepEqual(v.json().columns, ['serial', 'rx']);
    assert.equal(code(await call('POST', '/auth/views', adminToken, { page: 'onus', name: 'weak SIGNAL' })), 'duplicate_identifier');
    assert.equal((await call('POST', '/auth/views', adminToken, { page: 'onus', name: 'x', query: { a: { nested: 1 } } })).statusCode, 400);
    await mkUser('viewer@acme.test', []);
    const other = await tokenFor('viewer@acme.test');
    assert.equal((await call('GET', '/auth/views?page=onus', other)).json().data.length, 0, 'private by default');
    assert.equal((await call('PATCH', `/auth/views/${v.json().id}`, adminToken, { shared: true, name: 'Weak signal (NOC)' })).json().shared, true);
    const seen = (await call('GET', '/auth/views?page=onus', other)).json().data;
    assert.equal(seen.length, 1); assert.equal(seen[0].mine, false); assert.equal(seen[0].owner_name, 'Admin');
    assert.equal((await call('PATCH', `/auth/views/${v.json().id}`, other, { name: 'mine now' })).statusCode, 404, 'shared views are read-only');
    assert.equal((await call('DELETE', `/auth/views/${v.json().id}`, other)).statusCode, 404);
    assert.equal((await call('GET', '/auth/views?page=olts', adminToken)).json().data.length, 0);
    assert.equal((await call('DELETE', `/auth/views/${v.json().id}`, adminToken)).statusCode, 204);
    assert.equal((await call('GET', '/auth/views?page=onus', adminToken)).json().data.length, 0);
  });

  test('pagination uses opaque signed cursors', async () => {
    const p1 = (await call('GET', '/users?limit=2', adminToken)).json();
    assert.equal(p1.data.length, 2); assert.equal(p1.page.has_more, true);
    const p2 = (await call('GET', `/users?limit=2&cursor=${encodeURIComponent(p1.page.next_cursor)}`, adminToken)).json();
    assert.notEqual(p2.data[0].id, p1.data[0].id);
    const bad = await call('GET', `/users?cursor=${p1.page.next_cursor.slice(0, -2)}xx`, adminToken);
    assert.equal(bad.statusCode, 400); assert.equal(code(bad), 'invalid_cursor');
  });

  test('login rate limit answers 429 with Retry-After', async () => {
    const saved = app;
    ({ app } = await mkApp({ loginPerMinute: 3 }));
    try {
      const codes = [];
      for (let i = 0; i < 5; i++) codes.push((await login('nobody@acme.test', 'x')).statusCode);
      assert.deepEqual(codes.slice(0, 3), [401, 401, 401]);
      const r = await login('nobody@acme.test', 'x');
      assert.equal(r.statusCode, 429); assert.ok(Number(r.headers['retry-after']) > 0);
    } finally { await app.close(); app = saved; }
  });
});

async function tokenFor2(email: string, password: string) { const r = await login(email, password); assert.equal(r.statusCode, 200, JSON.stringify(r.json())); return r.json().access_token as string; }
