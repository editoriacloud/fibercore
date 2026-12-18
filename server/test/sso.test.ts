/** Single sign-on through OpenID Connect (FC-P10-011) against a real test provider. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign, createHmac } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { OidcClient, SsoError, amrIsMultiFactor, claimList, type Discovery } from '../src/modules/iam/oidc.ts';
import { safeReturnTo } from '../src/modules/iam/sso.ts';
import { hotp, stepAt, unbase32 } from '../src/modules/iam/totp.ts';
import { needsDb, openDb, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, otherTenant, PW, setupAdmin, type Res } from './helpers/app.ts';
import { startIdp, type TestIdp, type Identity } from './helpers/oidc-idp.mjs';

const PUBLIC = 'https://fc.example.test';

describe('single sign-on (OIDC)', needsDb, () => {
  let db: Database;
  let app: FastifyInstance;
  let idp: TestIdp;
  let admin = '';
  let tenant = '';
  let providerId = '';
  const { call, tokenOf } = client(() => app);
  const cookie = (r: Res, name: string) => {
    const all = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
    const c = all.map((s) => /^([^=]+)=([^;]*)/.exec(s)).find((m) => m?.[1] === name);
    return c ? decodeURIComponent(c[2]!) : null;
  };

  /** The whole browser round trip; returns where FiberCore sends the browser, and the refresh cookie. */
  async function signIn(id: Identity | null, o: { key?: string; returnTo?: string; dropCookie?: boolean; replay?: boolean } = {}) {
    if (id) idp.next(id);
    const start = await call('GET', `/auth/sso/${o.key ?? 'corp'}/start${o.returnTo ? `?return_to=${encodeURIComponent(o.returnTo)}` : ''}`);
    assert.equal(start.statusCode, 302, start.body);
    const loc = String(start.headers.location);
    if (!loc.startsWith(idp.issuer)) return { location: loc, refresh: null };
    const browser = cookie(start, 'fc_sso');
    assert.ok(browser, 'browser-binding cookie');
    assert.match(String(([] as string[]).concat(start.headers['set-cookie'])[0]), /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
    const back = await fetch(loc, { redirect: 'manual' });
    assert.equal(back.status, 302, await back.text());
    const cb = new URL(back.headers.get('location')!);
    assert.equal(`${cb.origin}${cb.pathname}`, `${PUBLIC}/api/v1/auth/sso/callback`);
    const go = () => call('GET', `/auth/sso/callback${cb.search}`, null, undefined, o.dropCookie ? {} : { cookie: `fc_sso=${browser}` });
    const r = await go();
    assert.equal(r.statusCode, 302, r.body);
    if (o.replay) { const again = await go(); return { location: String(again.headers.location), refresh: null }; }
    return { location: String(r.headers.location), refresh: cookie(r, 'fc_refresh') };
  }
  async function accessFrom(refresh: string) {
    const r = await call('POST', '/auth/refresh', null, undefined, { cookie: `fc_refresh=${encodeURIComponent(refresh)}`, 'x-requested-with': 'fibercore' });
    assert.equal(r.statusCode, 200, r.body);
    return r.json().access_token as string;
  }
  const claimsOf = (t: string) => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString());
  const roleKeys = async (email: string) => (await call('GET', `/users?email=${encodeURIComponent(email)}`, admin)).json().data[0].roles.map((r: { role_key: string }) => r.role_key).sort();

  before(async () => {
    await resetDatabase();
    db = openDb();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 })], undefined, undefined, { FC_PUBLIC_URL: PUBLIC });
    ({ token: admin, tenantId: tenant } = await setupAdmin(db, call));
    idp = await startIdp({ clientId: 'fibercore', clientSecret: 's3cret-value' });
  });
  after(async () => { await idp?.stop(); await app?.close(); await db?.close(); });

  test('administration: create, secret sealed and never shown, guards, test button', async () => {
    const body = { key: 'corp', name: 'Corp SSO', issuer: `${idp.issuer}/`, client_id: 'fibercore', client_secret: 's3cret-value', email_domains: ['corp.test'], auto_create: true,
      role_mappings: [{ group: 'noc', role_key: 'noc_operator' }, { group: 'eng', role_key: 'network_engineer' }] };
    const noRole = await call('POST', '/identity-providers', admin, { ...body, key: 'x1', role_mappings: [], email_domains: [] });
    assert.equal(noRole.statusCode, 400, noRole.body);
    const badIssuer = await call('POST', '/identity-providers', admin, { ...body, key: 'x2', issuer: 'http://idp.example.net', email_domains: [] });
    assert.equal(badIssuer.statusCode, 400); assert.match(badIssuer.json().detail, /https/);
    const r = await call('POST', '/identity-providers', admin, body);
    assert.equal(r.statusCode, 201, r.body);
    const p = r.json();
    providerId = p.id;
    assert.equal(p.issuer, idp.issuer, 'trailing slash removed');
    assert.equal(p.has_client_secret, true);
    assert.equal(p.client_secret, undefined);
    assert.equal(p.redirect_uri, `${PUBLIC}/api/v1/auth/sso/callback`);
    assert.equal(p.role_mappings.length, 2);
    assert.ok(p.role_mappings.every((m: { role_id: string }) => /^[0-9a-f-]{36}$/.test(m.role_id)), 'role keys stored as ids');
    const raw = await db.system(async (tx) => (await sql<{ s: Buffer }>`SELECT client_secret_enc AS s FROM iam.identity_provider WHERE id = ${p.id}`.execute(tx)).rows[0]!.s);
    assert.ok(!raw.toString().includes('s3cret-value'), 'secret sealed');
    assert.equal((await call('POST', '/identity-providers', admin, { ...body, email_domains: [] })).statusCode, 409, 'duplicate key');
    const dom = await call('POST', '/identity-providers', admin, { ...body, key: 'other' });
    assert.equal(dom.statusCode, 409); assert.deepEqual(dom.json().domains, ['corp.test']);
    const t = (await call('POST', `/identity-providers/${p.id}/test`, admin)).json();
    assert.equal(t.ok, true, JSON.stringify(t)); assert.equal(t.signing_keys, 1);
    // Public discovery: the login page's buttons and home-realm discovery.
    assert.deepEqual((await call('GET', '/auth/sso/providers')).json().data, [{ key: 'corp', name: 'Corp SSO', login_url: '/api/v1/auth/sso/corp/start' }]);
    const disc = await call('POST', '/auth/sso/discover', null, { email: 'Someone@CORP.test' });
    assert.equal(disc.statusCode, 200); assert.equal(disc.json().key, 'corp'); assert.match(disc.json().login_url, /login_hint=Someone%40CORP\.test/);
    assert.equal((await call('POST', '/auth/sso/discover', null, { email: 'a@elsewhere.test' })).statusCode, 404);
  });

  test('first sign-in creates the user with roles from groups; the next one syncs them', async () => {
    const r = await signIn({ sub: 'u-ann', email: 'ann@corp.test', email_verified: true, name: 'Ann Lee', groups: ['noc', 'unrelated'] }, { returnTo: '/alarms?x=1' });
    assert.equal(r.location, '/alarms?x=1');
    const at = await accessFrom(r.refresh!);
    assert.deepEqual(claimsOf(at).amr, ['sso']);
    const me = (await call('GET', '/auth/me', at)).json();
    assert.equal(me.display_name, 'Ann Lee');
    assert.deepEqual(await roleKeys('ann@corp.test'), ['noc_operator']);
    const u = await db.system(async (tx) => (await sql<{ password_hash: string | null; external_idp_subject: string }>`SELECT password_hash, external_idp_subject FROM iam.user WHERE email = 'ann@corp.test'`.execute(tx)).rows[0]!);
    assert.equal(u.password_hash, null); assert.equal(u.external_idp_subject, 'u-ann');
    const audit = await db.system(async (tx) => (await sql<{ outcome: string; metadata: Record<string, unknown> }>`SELECT outcome, metadata FROM audit.entry WHERE action = 'auth.sso.login' ORDER BY id DESC LIMIT 1`.execute(tx)).rows[0]!);
    assert.equal(audit.outcome, 'success'); assert.equal(audit.metadata.created, true); assert.equal(audit.metadata.provider, 'corp');

    await signIn({ sub: 'u-ann', email: 'ann@corp.test', email_verified: true, groups: ['eng'] });
    assert.deepEqual(await roleKeys('ann@corp.test'), ['network_engineer'], 'roles follow the provider');
    const none = await signIn({ sub: 'u-ann', email: 'ann@corp.test', email_verified: true, groups: [] });
    assert.equal(none.location, '/?sso_error=no_role');
    // Groups only in userinfo (a large group list) are fetched from there.
    const ui = await signIn({ sub: 'u-ann', email: 'ann@corp.test', email_verified: true, groups: ['noc'], userinfoOnly: ['groups'] });
    assert.equal(ui.location, '/'); assert.deepEqual(await roleKeys('ann@corp.test'), ['noc_operator']);
  });

  test('an existing user is linked by a verified email only, never across tenants', async () => {
    assert.equal((await call('POST', '/users', admin, { email: 'bob@corp.test', display_name: 'Bob', password: PW, must_change_password: false, roles: [{ role_key: 'auditor' }] })).statusCode, 201);
    assert.equal((await signIn({ sub: 'u-bob', email: 'bob@corp.test', groups: ['noc'] })).location, '/?sso_error=email_unverified');
    const ok = await signIn({ sub: 'u-bob', email: 'bob@corp.test', email_verified: true, groups: ['noc'] });
    assert.equal(ok.location, '/');
    const audit = await db.system(async (tx) => (await sql<{ metadata: Record<string, unknown> }>`SELECT metadata FROM audit.entry WHERE action = 'auth.sso.login' ORDER BY id DESC LIMIT 1`.execute(tx)).rows[0]!);
    assert.equal(audit.metadata.linked, true);
    // A second identity at the provider with the same email is refused.
    assert.equal((await signIn({ sub: 'u-bob-2', email: 'bob@corp.test', email_verified: true, groups: ['noc'] })).location, '/?sso_error=email_conflict');
    const other = await otherTenant(db, 'beta');
    assert.equal((await signIn({ sub: 'u-x', email: other.email, email_verified: true, groups: ['noc'] })).location, '/?sso_error=email_conflict');
    const denied = await db.system(async (tx) => (await sql<{ outcome: string; tenant_id: string; metadata: Record<string, unknown> }>`SELECT outcome, tenant_id, metadata FROM audit.entry WHERE action = 'auth.sso.login' ORDER BY id DESC LIMIT 1`.execute(tx)).rows[0]!);
    assert.equal(denied.outcome, 'denied'); assert.equal(denied.tenant_id, tenant); assert.equal(denied.metadata.reason, 'email_conflict');
  });

  test('enforced single sign-on blocks the password; disabling the provider restores it', async () => {
    assert.equal((await call('POST', '/auth/login', null, { email: 'bob@corp.test', password: PW })).statusCode, 200);
    const cur = await call('GET', `/identity-providers/${providerId}`, admin);
    const patch = await call('PATCH', `/identity-providers/${providerId}`, admin, { enforce: true }, { 'if-match': cur.headers.etag });
    assert.equal(patch.statusCode, 200, patch.body);
    const blocked = await call('POST', '/auth/login', null, { email: 'bob@corp.test', password: PW });
    assert.equal(blocked.statusCode, 401); assert.match(blocked.json().detail, /single sign-on/);
    assert.equal((await call('POST', '/auth/login', null, { email: 'bob@corp.test', password: 'wrong password here' })).json().detail.includes('single sign-on'), false, 'not revealed without the password');
    assert.equal((await call('PATCH', `/identity-providers/${providerId}`, admin, { enabled: false })).statusCode, 200);
    assert.equal((await call('POST', '/auth/login', null, { email: 'bob@corp.test', password: PW })).statusCode, 200);
    assert.equal((await signIn(null)).location, '/?sso_error=provider_unavailable');
    assert.deepEqual((await call('GET', '/auth/sso/providers')).json().data, []);
    assert.equal((await call('PATCH', `/identity-providers/${providerId}`, admin, { enabled: true, enforce: false })).statusCode, 200);
  });

  test('forged, replayed, cross-browser and refused answers fail closed', async () => {
    const id = { sub: 'u-ann', email: 'ann@corp.test', email_verified: true, groups: ['noc'] };
    assert.equal((await signIn({ ...id, tamper: true })).location, '/?sso_error=invalid_token');
    assert.equal((await signIn({ ...id, claims: { aud: 'someone-else' } })).location, '/?sso_error=invalid_token');
    assert.equal((await signIn({ ...id, claims: { nonce: 'replayed' } })).location, '/?sso_error=invalid_token');
    assert.equal((await signIn({ ...id, claims: { exp: Math.floor(Date.now() / 1000) - 3600 } })).location, '/?sso_error=invalid_token');
    assert.equal((await signIn(id, { dropCookie: true })).location, '/?sso_error=login_expired');
    assert.equal((await signIn(id, { replay: true })).location, '/?sso_error=login_expired');
    assert.equal((await signIn({ error: 'access_denied' })).location, '/?sso_error=access_denied');
    assert.equal((await call('GET', '/auth/sso/callback?code=x&state=unknown')).headers.location, '/?sso_error=login_expired');
    // Open redirects are not possible through return_to.
    for (const bad of ['https://evil.test/', '//evil.test', '/\\evil.test', 'javascript:alert(1)']) assert.equal(safeReturnTo(bad), '/');
    // The provider rotates its signing key: the new key is fetched once.
    idp.rotate();
    assert.equal((await signIn(id)).location, '/');
    const reasons = await db.system(async (tx) => (await sql<{ r: string }>`SELECT metadata->>'reason' AS r FROM audit.entry WHERE action = 'auth.sso.login' AND outcome <> 'success'`.execute(tx)).rows.map((x) => x.r));
    for (const r of ['invalid_token', 'login_expired', 'access_denied']) assert.ok(reasons.includes(r), `audited: ${r}`);
  });

  test('second factor: the local authenticator is asked unless the provider reports multi-factor', async () => {
    const t = await tokenOf('admin@acme.test');
    const en = (await call('POST', '/auth/mfa/totp', t)).json();
    const secret = unbase32(en.secret);
    assert.equal((await call('POST', '/auth/mfa/totp/confirm', t, { code: hotp(secret, stepAt(Date.now())) })).statusCode, 200);
    // Link the administrator to the provider (verified email), with the local second factor still required.
    const mapped = await call('PATCH', `/identity-providers/${providerId}`, admin, { role_mappings: [{ group: 'noc', role_key: 'noc_operator' }, { group: 'eng', role_key: 'network_engineer' }, { group: 'admins', role_key: 'tenant_admin' }] });
    assert.equal(mapped.statusCode, 200, mapped.body);
    const r = await signIn({ sub: 'u-admin', email: 'admin@acme.test', email_verified: true, groups: ['admins'] });
    const m = /^\/#sso_mfa=(.+)$/.exec(r.location);
    assert.ok(m, r.location); assert.equal(r.refresh, null);
    const v = await call('POST', '/auth/mfa/verify', null, { challenge_token: m[1], code: hotp(secret, stepAt(Date.now()) + 1n) });
    assert.equal(v.statusCode, 200, v.body);
    assert.deepEqual(claimsOf(v.json().access_token).amr, ['sso', 'mfa']);
    const direct = await signIn({ sub: 'u-admin', email: 'admin@acme.test', email_verified: true, groups: ['admins'], amr: ['pwd', 'mfa'] });
    assert.equal(direct.location, '/');
    const at = await accessFrom(direct.refresh!);
    assert.deepEqual(claimsOf(at).amr, ['sso', 'mfa'], 'kept across refresh');
  });

  test('deleting a provider unlinks its users', async () => {
    const before = (await call('GET', `/identity-providers/${providerId}`, admin)).json().linked_users;
    assert.equal(before, 3);
    assert.equal((await call('DELETE', `/identity-providers/${providerId}`, admin)).statusCode, 204);
    const n = await db.system(async (tx) => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM iam.user WHERE idp_id IS NOT NULL`.execute(tx)).rows[0]!.n);
    assert.equal(n, 0);
    assert.equal((await call('GET', '/auth/sso/corp/start')).headers.location, '/?sso_error=provider_unavailable');
  });
});

describe('OIDC ID-token verification', () => {
  const d: Discovery = { issuer: 'https://idp.test', authorization_endpoint: 'https://idp.test/a', token_endpoint: 'https://idp.test/t', jwks_uri: 'https://idp.test/jwks' };
  const now = Math.floor(Date.now() / 1000);
  const base = { iss: d.issuer, aud: 'fc', sub: 's1', iat: now, exp: now + 60, nonce: 'n1' };
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  /** A client whose JWKS is the given keys, without the network. */
  const withKeys = (keys: object[]) => { const c = new OidcClient(); (c as unknown as { jwks: Map<string, unknown> }).jwks.set(d.jwks_uri, { value: keys, at: Date.now() }); return c; };

  for (const [alg, kind, opts] of [['RS256', 'rsa', { modulusLength: 2048 }], ['PS256', 'rsa', { modulusLength: 2048 }], ['ES256', 'ec', { namedCurve: 'P-256' }], ['ES384', 'ec', { namedCurve: 'P-384' }], ['EdDSA', 'ed25519', {}]] as const) {
    test(`${alg} verifies; a changed payload does not`, async () => {
      const k = generateKeyPairSync(kind as 'rsa', opts as { modulusLength: number });
      const jwk = { ...k.publicKey.export({ format: 'jwk' }), kid: 'a' };
      const head = b64({ alg, kid: 'a' }), body = b64(base);
      const hash = alg === 'EdDSA' ? null : alg.endsWith('384') ? 'sha384' : 'sha256';
      const key = alg.startsWith('PS') ? { key: k.privateKey, padding: 6, saltLength: 32 } : alg.startsWith('ES') ? { key: k.privateKey, dsaEncoding: 'ieee-p1363' as const } : k.privateKey;
      const { sign } = await import('node:crypto');
      const sig = sign(hash, Buffer.from(`${head}.${body}`), key as never).toString('base64url');
      const c = withKeys([jwk]);
      assert.equal((await c.verifyIdToken(d, `${head}.${body}.${sig}`, { clientId: 'fc', nonce: 'n1' })).sub, 's1');
      await assert.rejects(c.verifyIdToken(d, `${head}.${b64({ ...base, sub: 's2' })}.${sig}`, { clientId: 'fc', nonce: 'n1' }), (e: SsoError) => e.code === 'invalid_token');
    });
  }

  test('alg none and HMAC are refused; claims are checked', async () => {
    const c = withKeys([]);
    await assert.rejects(c.verifyIdToken(d, `${b64({ alg: 'none' })}.${b64(base)}.`, { clientId: 'fc', nonce: 'n1' }), /none is not accepted/);
    const hs = createHmac('sha256', 'client-secret').update(`${b64({ alg: 'HS256' })}.${b64(base)}`).digest('base64url');
    await assert.rejects(c.verifyIdToken(d, `${b64({ alg: 'HS256' })}.${b64(base)}.${hs}`, { clientId: 'fc', nonce: 'n1' }), /HS256 is not accepted/);
    const k = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const c2 = withKeys([{ ...k.publicKey.export({ format: 'jwk' }), kid: 'a' }]);
    const mk = (claims: object) => { const h = b64({ alg: 'RS256', kid: 'a' }), b = b64(claims); return `${h}.${b}.${createSign('sha256').update(`${h}.${b}`).sign(k.privateKey).toString('base64url')}`; };
    const bad = async (claims: object, re: RegExp) => assert.rejects(c2.verifyIdToken(d, mk(claims), { clientId: 'fc', nonce: 'n1' }), re);
    await bad({ ...base, iss: 'https://evil.test' }, /issuer/);
    await bad({ ...base, aud: ['fc', 'other'], azp: 'other' }, /azp/);
    await bad({ ...base, iat: now + 3600 }, /future/);
    await bad({ ...base, nbf: now + 3600 }, /not valid yet/);
    await bad({ ...base, sub: '' }, /subject/);
    assert.equal((await c2.verifyIdToken(d, mk({ ...base, exp: now - 60 }), { clientId: 'fc', nonce: 'n1' })).sub, 's1', 'within the 2 minute clock skew');
  });

  test('claims helpers', () => {
    assert.deepEqual(claimList({ realm_access: { roles: ['a', 'b', 3] } }, 'realm_access.roles'), ['a', 'b']);
    assert.deepEqual(claimList({ groups: 'one' }, 'groups'), ['one']);
    assert.deepEqual(claimList({}, 'groups'), []);
    assert.equal(amrIsMultiFactor(['pwd']), false);
    assert.equal(amrIsMultiFactor(['mfa']), true);
    assert.equal(amrIsMultiFactor(['pwd', 'otp']), true);
    assert.equal(amrIsMultiFactor(undefined), false);
  });
});
