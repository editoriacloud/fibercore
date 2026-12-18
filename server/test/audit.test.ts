/** Module 3 (audit): HTTP hook, security events, sealing, verification, tamper detection, search and export. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/platform/config.ts';
import type { Database } from '../src/platform/db.ts';
import type { FcModule } from '../src/platform/modules.ts';
import { maintainPartitions } from '../src/platform/partitions.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { deriveSetupToken } from '../src/modules/iam/setup.ts';
import { auditModule, sealPending } from '../src/modules/audit/index.ts';
import { deriveAction } from '../src/modules/audit/hook.ts';
import { diff, redact, redactSecrets, recordDeviceCommand } from '../src/modules/audit/service.ts';
import { needsDb, openDb, resetDatabase, TEST_URL, quietLog } from './helpers/db.ts';

const MASTER = randomBytes(32);
const PW = 'correct horse battery staple';
let db: Database;
let app: FastifyInstance;

type R = { statusCode: number; json(): any; headers: Record<string, any>; body: string };
const call = (method: string, url: string, token?: string | null, payload?: unknown): Promise<R> =>
  app.inject({ method: method as 'GET', url: `/api/v1${url}`, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} }) as unknown as Promise<R>;
const login = (email: string, password = PW) => call('POST', '/auth/login', null, { email, password });
const tokenOf = async (email: string) => { const r = await login(email); assert.equal(r.statusCode, 200, r.body); return r.json().access_token as string; };
const entries = async (tenantId: string, where = sql`true`) => db.tenant(tenantId, async (tx) => (await sql<any>`SELECT * FROM audit.entry WHERE ${where} ORDER BY occurred_at, id`.execute(tx)).rows);

async function mkApp(): Promise<FastifyInstance> {
  const cfg = loadConfig({ env: { DATABASE_URL: TEST_URL ?? 'postgres://x@y/z', FC_MASTER_KEY: MASTER.toString('base64'), NODE_ENV: 'test' }, appDir: '/nonexistent', fileExists: () => false });
  const a = buildApp({ cfg, version: 't', appDir: '/nonexistent', db, isReady: () => true, isDraining: () => false, logger: false });
  const routes: { p: (api: FastifyInstance) => Promise<void> | void; root: boolean }[] = [];
  const hooks: ((app: FastifyInstance) => void)[] = [];
  const mods: FcModule[] = [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule];
  for (const m of mods) await m.register({ cfg, roles: cfg.roles, db, log: quietLog, routes: (p, x) => routes.push({ p, root: !!x?.root }), http: (f) => hooks.push(f), job() {}, sink() {}, realtimeAuth() {}, metrics() {}, periodic() {}, service() {}, listen() {} });
  for (const h of hooks) h(a);
  for (const r of routes) await a.register(async (api) => { await r.p(api); }, r.root ? {} : { prefix: '/api/v1' });
  await a.ready();
  return a;
}

test('action names derive from method and route', () => {
  assert.deepEqual(deriveAction('POST', '/api/v1/users'), { action: 'user.create', targetType: 'user' });
  assert.equal(deriveAction('PATCH', '/api/v1/users/:id').action, 'user.update');
  assert.equal(deriveAction('PUT', '/api/v1/users/:id/roles').action, 'user.roles.set');
  assert.equal(deriveAction('POST', '/api/v1/users/:id/reset-password').action, 'user.reset_password');
  assert.equal(deriveAction('DELETE', '/api/v1/api-keys/:id').action, 'api_key.delete');
  assert.equal(deriveAction('POST', '/api/v1/auth/logout').action, 'auth.logout');
  assert.equal(deriveAction('POST', '/api/v1/onus/:id/reboot').action, 'onu.reboot');
});

test('secrets never reach the log', () => {
  assert.deepEqual(redact({ name: 'x', password: 'p', nested: { snmp_community: 'public', list: [{ api_key: 'k' }] } }),
    { name: 'x', password: '[redacted]', nested: { snmp_community: '[redacted]', list: [{ api_key: '[redacted]' }] } });
  assert.deepEqual(diff({ a: 1, secret: 'old', same: 2 }, { a: 2, secret: 'new', same: 2 }), { a: [1, 2], secret: ['[redacted]', '[redacted]'] });
  assert.equal(diff({ a: 1 }, { a: 1 }), null);
  assert.equal(redactSecrets('ont add 0 1 sn-auth X password Hunter2 snmp-agent community read s3cret'), 'ont add 0 1 sn-auth X password [redacted] snmp-agent community [redacted] s3cret');
});

describe('audit', needsDb, () => {
  let tenant = '';
  let admin = '';
  let adminId = '';
  before(async () => {
    await resetDatabase();
    db = openDb();
    app = await mkApp();
    const inst = await db.system(async (tx) => (await sql<{ id: string }>`SELECT id FROM ops.installation`.execute(tx)).rows[0]!.id);
    const r = await call('POST', '/setup', null, { setup_token: deriveSetupToken(MASTER, inst), tenant: { slug: 'acme', name: 'Acme' }, admin: { email: 'admin@acme.test', display_name: 'Admin', password: PW } });
    assert.equal(r.statusCode, 201, r.body);
    admin = r.json().access_token;
    const me = (await call('GET', '/auth/me', admin)).json();
    tenant = me.tenant.id; adminId = me.id;
  });
  after(async () => { await app?.close(); await db?.close(); });

  test('partition maintenance is idempotent', async () => {
    assert.deepEqual(await maintainPartitions(db), { created: 0, dropped: 0 });
  });

  test('setup is recorded with the new administrator as actor', async () => {
    const [e] = await entries(tenant, sql`action = 'setup.complete'`);
    assert.ok(e);
    assert.equal(e.actor_id, adminId); assert.equal(e.actor_label, 'admin@acme.test');
    assert.equal(e.target_type, 'tenant'); assert.equal(e.target_id, tenant);
    assert.ok(e.request_id); assert.ok(e.ip);
  });

  test('sign-in security events: failure, lockout, denied while locked, success', async () => {
    const r = await call('POST', '/users', admin, { email: 'sam@acme.test', display_name: 'Sam', password: PW, must_change_password: false });
    const sam = r.json().id;
    await login('nobody@acme.test', 'x'); // unknown: no tenant, nothing recorded
    for (let i = 0; i < 5; i++) await login('sam@acme.test', 'wrong');
    await login('sam@acme.test');
    await db.system((tx) => sql`UPDATE iam.user SET locked_until = NULL, failed_login_count = 0 WHERE id = ${sam}`.execute(tx));
    await login('sam@acme.test');
    const ev = (await entries(tenant, sql`target_id = ${sam} AND action LIKE 'auth.%'`)).map((e: any) => `${e.action}:${e.outcome}${e.metadata?.reason ? ':' + e.metadata.reason : ''}`);
    assert.deepEqual(ev, [...Array(5).fill('auth.login:failure:bad_password').flatMap((x, i) => (i === 4 ? [x, 'auth.lockout:success'] : [x])), 'auth.login:denied:locked', 'auth.login:success']);
    const nobody = await db.system(async (tx) => (await sql`SELECT 1 FROM audit.entry WHERE actor_label = 'nobody@acme.test'`.execute(tx)).rows);
    assert.equal(nobody.length, 0);
  });

  test('every state-changing request is recorded, with changes and refusals', async () => {
    const created = await call('POST', '/users', admin, { email: 'noc@acme.test', display_name: 'NOC', password: PW, must_change_password: false, roles: [{ role_key: 'noc_operator' }] });
    const id = created.json().id;
    await call('PATCH', `/users/${id}`, admin, { display_name: 'NOC desk', timezone: 'Africa/Nairobi' });
    const noc = await tokenOf('noc@acme.test');
    const denied = await call('POST', '/users', noc, { email: 'x@acme.test', display_name: 'x', password: PW });
    assert.equal(denied.statusCode, 403);
    const bad = await call('PATCH', `/users/${id}`, admin, { status: 'nonsense' });
    assert.equal(bad.statusCode, 400);
    await call('POST', `/users/${id}/reset-password`, admin, { password: 'another fine passphrase' });

    const ev = await entries(tenant, sql`(target_id = ${id} OR actor_label = 'noc@acme.test') AND action NOT LIKE 'auth.%'`);
    const by = (a: string, o = 'success') => ev.find((e: any) => e.action === a && e.outcome === o);
    assert.ok(by('user.create'), 'create recorded with the id from the response');
    assert.deepEqual(by('user.update').changes, { display_name: ['NOC', 'NOC desk'], timezone: [null, 'Africa/Nairobi'] });
    const d = by('user.create', 'denied');
    assert.equal(d.actor_label, 'noc@acme.test'); assert.equal(d.metadata.code, 'permission_denied');
    assert.equal(by('user.update', 'failure').metadata.status, 400);
    const reset = by('user.reset_password');
    assert.ok(reset);
    assert.equal(JSON.stringify(reset).includes('another fine passphrase'), false, 'the new password is not logged');
  });

  test('sealing chains entries per tenant; verification passes', async () => {
    const n = await sealPending(db);
    assert.ok(n > 10);
    const rows = await entries(tenant);
    assert.ok(rows.every((r: any) => r.hash));
    const seqs = rows.map((r: any) => Number(r.seq)).sort((a: number, b: number) => a - b);
    assert.deepEqual(seqs, seqs.map((_: number, i: number) => i + 1), 'seq is contiguous from 1');
    const v = (await call('GET', '/audit-entries/verify', admin)).json();
    assert.equal(v.ok, true); assert.equal(v.checked, rows.length); assert.equal(v.unsealed, 0);
    assert.equal(await sealPending(db), 0);
  });

  test('entries are append-only, even for the database owner', async () => {
    await assert.rejects(db.system((tx) => sql`UPDATE audit.entry SET action = 'x'`.execute(tx)), /append-only/);
    await assert.rejects(db.system((tx) => sql`DELETE FROM audit.entry`.execute(tx)), /append-only/);
  });

  test('search, filters, pagination, permissions and tenant isolation', async () => {
    const all = (await call('GET', '/audit-entries?limit=500', admin)).json().data;
    assert.ok(all.length > 10);
    assert.ok(new Date(all[0].occurred_at) >= new Date(all[all.length - 1].occurred_at), 'newest first');
    const auth = (await call('GET', '/audit-entries?action=auth.*&limit=500', admin)).json().data;
    assert.ok(auth.length > 0 && auth.every((e: any) => e.action.startsWith('auth.')));
    const denied = (await call('GET', '/audit-entries?outcome=denied', admin)).json().data;
    assert.ok(denied.every((e: any) => e.outcome === 'denied') && denied.length >= 2);
    const p1 = (await call('GET', '/audit-entries?limit=3', admin)).json();
    const p2 = (await call('GET', `/audit-entries?limit=3&cursor=${encodeURIComponent(p1.page.next_cursor)}`, admin)).json();
    assert.deepEqual([...p1.data, ...p2.data].map((e: any) => e.id), all.slice(0, 6).map((e: any) => e.id));
    assert.equal(all[0].actor.type, 'user'); assert.ok(all.some((e: any) => e.hash && e.seq));

    assert.equal((await call('GET', '/audit-entries', await tokenOf2('noc@acme.test', 'another fine passphrase'))).statusCode, 403);
    await call('POST', '/users', admin, { email: 'aud@acme.test', display_name: 'Auditor', password: PW, must_change_password: false, roles: [{ role_key: 'auditor' }] });
    assert.equal((await call('GET', '/audit-entries', await tokenOf('aud@acme.test'))).statusCode, 200);

    const other = await db.system(async (tx) => (await sql<{ id: string }>`INSERT INTO iam.tenant (slug, name) VALUES ('globex', 'Globex') RETURNING id`.execute(tx)).rows[0]!.id);
    const hash = await db.system(async (tx) => (await sql<{ h: string }>`SELECT password_hash AS h FROM iam.user WHERE email = 'admin@acme.test'`.execute(tx)).rows[0]!.h);
    await db.system(async (tx) => {
      const u = (await sql<{ id: string }>`INSERT INTO iam.user (tenant_id, email, display_name, password_hash, status) VALUES (${other}, 'admin@globex.test', 'G', ${hash}, 'active') RETURNING id`.execute(tx)).rows[0]!.id;
      await sql`INSERT INTO iam.role_assignment (tenant_id, user_id, role_id) SELECT ${other}, ${u}, id FROM iam.role WHERE key = 'tenant_admin' AND tenant_id IS NULL`.execute(tx);
    });
    const g = await tokenOf('admin@globex.test');
    const theirs = (await call('GET', '/audit-entries?limit=500', g)).json().data;
    assert.ok(theirs.length >= 1 && theirs.every((e: any) => e.actor.label === 'admin@globex.test'));
  });

  test('export as CSV and JSON', async () => {
    const list = (await call('GET', '/audit-entries?limit=500&action=user.*', admin)).json().data;
    const j = await call('GET', '/audit-entries/export?format=json&action=user.*', admin);
    assert.equal(j.statusCode, 200);
    assert.match(String(j.headers['content-disposition']), /attachment; filename="audit-.*\.json"/);
    assert.deepEqual(JSON.parse(j.body).map((e: any) => e.id), list.map((e: any) => e.id));
    const c = await call('GET', '/audit-entries/export?format=csv&action=user.*', admin);
    const lines = c.body.trim().split('\r\n');
    assert.equal(lines[0], 'id,occurred_at,actor_type,actor_id,actor_label,action,outcome,target_type,target_id,changes,metadata,ip,user_agent,request_id,seq,hash');
    assert.equal(lines.length, list.length + 1);
    assert.match(c.body, /""display_name"":\[""NOC"",""NOC desk""\]/, 'JSON cells are quoted CSV');
  });

  test('device commands are recorded redacted and listed', async () => {
    const olt = '01900000-0000-7000-8000-000000000001';
    await db.tenant(tenant, (tx) => recordDeviceCommand(tx, { tenantId: tenant, oltId: olt, transport: 'ssh', operation: 'cli', command: 'ont add 0/1/0 1 sn-auth HWTC1234 omci password Hunter2', response: 'ok', status: 'ok', durationMs: 120 }));
    const r = (await call('GET', `/device-commands?olt_id=${olt}`, admin)).json().data;
    assert.equal(r.length, 1);
    assert.equal(r[0].command, 'ont add 0/1/0 1 sn-auth HWTC1234 omci password [redacted]');
    assert.equal(r[0].transport, 'ssh');
  });

  test('tampering is detected: changed content, a missing entry, a cut-off end', async () => {
    await sealPending(db);
    const rows = await entries(tenant, sql`seq IS NOT NULL`);
    rows.sort((a: any, b: any) => Number(a.seq) - Number(b.seq));
    const mid = rows[Math.floor(rows.length / 2)];
    const verify = async () => (await call('GET', '/audit-entries/verify', admin)).json();
    // An attacker with owner rights disables the guard and edits a sealed row.
    await db.system(async (tx) => {
      await sql`ALTER TABLE audit.entry DISABLE TRIGGER trg_entry_guard`.execute(tx);
      await sql`UPDATE audit.entry SET outcome = 'success', metadata = '{}' WHERE id = ${mid.id}`.execute(tx);
    });
    let v = await verify();
    assert.equal(v.ok, false); assert.equal(v.bad_seq, Number(mid.seq)); assert.equal(v.reason, 'entry content was changed');
    await db.system((tx) => sql`UPDATE audit.entry SET outcome = ${mid.outcome}, metadata = ${mid.metadata === null ? null : JSON.stringify(mid.metadata)}::jsonb WHERE id = ${mid.id}`.execute(tx));
    assert.equal((await verify()).ok, true, 'restoring the original content makes it verify again');

    await db.system((tx) => sql`DELETE FROM audit.entry WHERE id = ${mid.id}`.execute(tx));
    v = await verify();
    assert.equal(v.ok, false); assert.equal(v.bad_seq, Number(mid.seq)); assert.equal(v.reason, 'entry missing from the chain');

    const last = rows[rows.length - 1];
    v = (await call('GET', `/audit-entries/verify?from_seq=${Number(mid.seq) + 1}`, admin)).json();
    assert.equal(v.ok, true, 'verification can start after a gap (archived partitions)');
    await db.system((tx) => sql`DELETE FROM audit.entry WHERE id = ${last.id}`.execute(tx));
    v = (await call('GET', `/audit-entries/verify?from_seq=${Number(mid.seq) + 1}`, admin)).json();
    assert.equal(v.ok, false); assert.equal(v.reason, 'entries at the end of the chain are missing');
    await db.system((tx) => sql`ALTER TABLE audit.entry ENABLE TRIGGER trg_entry_guard`.execute(tx));
  });
});

async function tokenOf2(email: string, password: string) { const r = await login(email, password); assert.equal(r.statusCode, 200, r.body); return r.json().access_token as string; }
