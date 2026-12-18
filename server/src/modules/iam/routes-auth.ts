/** /auth/* and /.well-known/jwks.json (P4 §4, §12.1–12.2). */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Problem } from '../../platform/errors.ts';
import { limiter } from '../../platform/ratelimit.ts';
import type { IamDeps } from './deps.ts';
import { principalOf } from './guard.ts';
import { assertPasswordOk } from './passwords.ts';
import { newRecoveryCodes, newTotpSecret, otpauthUri, verifyTotp } from './totp.ts';
import { sha256, AuthService } from './auth.ts';
import { clearCookie, COOKIE, idParams, isBrowser, limit, meta, readCookie, sendTokens } from './http.ts';

export function authRoutes(d: IamDeps) {
  const perIp = limiter('login-ip', d.limits.loginPerMinute, 60_000);
  const perAccount = limiter('login-account', d.limits.loginPerMinute, 60_000);
  const refreshPerIp = limiter('refresh-ip', d.limits.loginPerMinute * 6, 60_000);
  const cookieAge = d.auth.refreshTtlDays * 86_400;

  return async (api: FastifyInstance) => {
    api.post('/auth/login', {
      config: { audit: false, permission: 'public' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['email', 'password'], properties: { email: { type: 'string', minLength: 3, maxLength: 254 }, password: { type: 'string', minLength: 1, maxLength: 1024 } } } },
    }, async (req, reply) => {
      const b = req.body as { email: string; password: string };
      await limit(perIp, `ip:${req.ip}`, reply);
      await limit(perAccount, `acct:${b.email.toLowerCase()}`, reply);
      const r = await d.auth.login(b.email, b.password, meta(req));
      return r.status === 'mfa_required' ? r : sendTokens(req, reply, r, d.secureCookies, cookieAge);
    });

    api.post('/auth/mfa/verify', {
      config: { audit: false, permission: 'public' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['challenge_token', 'code'], properties: { challenge_token: { type: 'string', maxLength: 100 }, code: { type: 'string', pattern: '^[0-9]{6}$|^[A-Za-z0-9-]{10,20}$' } } } },
    }, async (req, reply) => {
      await limit(perIp, `ip:${req.ip}`, reply);
      const b = req.body as { challenge_token: string; code: string };
      return sendTokens(req, reply, await d.auth.verifyMfa(b.challenge_token, b.code, meta(req)), d.secureCookies, cookieAge);
    });

    api.post('/auth/refresh', {
      config: { audit: false, permission: 'public' },
      schema: { body: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, properties: { refresh_token: { type: 'string', maxLength: 100 } } }] } },
    }, async (req, reply) => {
      await limit(refreshPerIp, `ip:${req.ip}`, reply);
      const fromBody = (req.body as { refresh_token?: string } | null)?.refresh_token;
      let token = fromBody ?? null;
      if (!token) {
        // CSRF: the cookie is only honoured together with the custom header (P4 §4.2).
        if (!isBrowser(req)) throw new Problem('unauthenticated', 'Send the refresh token, or the X-Requested-With: fibercore header with the cookie.');
        token = readCookie(req, COOKIE);
      }
      if (!token) throw new Problem('unauthenticated', 'No refresh token.');
      try { return sendTokens(req, reply, await d.auth.refresh(token, meta(req)), d.secureCookies, cookieAge); }
      catch (e) { if (isBrowser(req)) clearCookie(reply, d.secureCookies); throw e; }
    });

    api.post('/auth/logout', { config: { permission: 'authenticated', allowRestricted: true } }, async (req, reply) => {
      const p = principalOf(req);
      if (p.sessionId) { await d.auth.revokeSession(p.tenantId, p.sessionId, 'logout'); d.authn.invalidateSession(p.sessionId); }
      if (isBrowser(req)) clearCookie(reply, d.secureCookies);
      return reply.code(204).send();
    });

    api.get('/auth/me', { config: { permission: 'authenticated', allowRestricted: true } }, async (req) => {
      const p = principalOf(req);
      return d.db.tenant(p.tenantId, async (tx) => {
        const t = (await sql<{ id: string; slug: string; name: string }>`SELECT id, slug, name FROM iam.tenant WHERE id = ${p.tenantId}`.execute(tx)).rows[0]!;
        const base = { type: p.type, id: p.id, tenant: t, permissions: p.grants.view(), restriction: p.restrict };
        if (p.type !== 'user') {
          const k = (await sql<{ name: string }>`SELECT name FROM iam.api_key WHERE id = ${p.id}`.execute(tx)).rows[0];
          return { ...base, display_name: k?.name ?? 'API key' };
        }
        const u = (await sql<{ display_name: string; email: string; locale: string | null; timezone: string | null; mfa_enabled: boolean }>`
          SELECT display_name, email, locale, timezone,
                 EXISTS (SELECT 1 FROM iam.mfa_factor f WHERE f.user_id = u.id AND f.kind = 'totp' AND f.confirmed_at IS NOT NULL) AS mfa_enabled
            FROM iam.user u WHERE id = ${p.id}`.execute(tx)).rows[0]!;
        return { ...base, display_name: u.display_name, email: u.email, mfa_enabled: u.mfa_enabled, ...(u.locale ? { locale: u.locale } : {}), ...(u.timezone ? { timezone: u.timezone } : {}) };
      });
    });

    // ---- Own sessions (FR-IAM-012) ----
    api.get('/auth/sessions', { config: { permission: 'authenticated' } }, async (req) => {
      const p = userOnly(principalOf(req));
      const rows = await d.db.tenant(p.tenantId, async (tx) => (await sql`
        SELECT id, created_at, last_seen_at, host(ip) AS ip, user_agent, mfa_verified, id = ${p.sessionId} AS current
          FROM iam.session WHERE user_id = ${p.id} AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 200`.execute(tx)).rows);
      return { data: rows, page: { has_more: false, next_cursor: null } };
    });
    api.delete('/auth/sessions/:id', { config: { permission: 'authenticated' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      const id = (req.params as { id: string }).id;
      if (!(await d.auth.revokeSession(p.tenantId, id, 'logout', p.id))) throw new Problem('not_found', 'No such active session.');
      d.authn.invalidateSession(id);
      return reply.code(204).send();
    });

    // ---- Own password ----
    api.post('/auth/password', {
      config: { permission: 'authenticated', allowRestricted: true },
      schema: { body: { type: 'object', additionalProperties: false, required: ['current_password', 'new_password'], properties: { current_password: { type: 'string', maxLength: 1024 }, new_password: { type: 'string', maxLength: 1024 } } } },
    }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      await limit(perAccount, `pw:${p.id}`, reply);
      const b = req.body as { current_password: string; new_password: string };
      const u = await d.db.tenant(p.tenantId, async (tx) => (await sql<{ email: string; password_hash: string | null }>`SELECT email, password_hash FROM iam.user WHERE id = ${p.id}`.execute(tx)).rows[0]!);
      if (!(await d.hasher.verify(b.current_password, u.password_hash))) throw new Problem('unauthenticated', 'The current password is not correct.');
      assertPasswordOk(b.new_password, { email: u.email }, '/new_password');
      if (AuthService.same(b.current_password, b.new_password)) throw new Problem('validation_failed', 'The new password must differ from the current one.');
      const hash = await d.hasher.hash(b.new_password);
      const ended = await d.db.tenant(p.tenantId, async (tx) => {
        await sql`UPDATE iam.user SET password_hash = ${hash}, password_changed_at = now(), must_change_password = false WHERE id = ${p.id}`.execute(tx);
        return d.auth.revokeAllSessions(tx, p.id, 'password_change', p.sessionId ?? undefined);
      });
      ended.forEach((s) => d.authn.invalidateSession(s));
      return reply.code(204).send();
    });

    // ---- TOTP enrolment (FR-IAM-003) ----
    api.post('/auth/mfa/totp', { config: { permission: 'authenticated', allowRestricted: true } }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      const out = await d.db.tenant(p.tenantId, async (tx) => {
        const u = (await sql<{ email: string; has: boolean }>`SELECT email, EXISTS (SELECT 1 FROM iam.mfa_factor WHERE user_id = ${p.id} AND kind = 'totp' AND confirmed_at IS NOT NULL) AS has FROM iam.user WHERE id = ${p.id}`.execute(tx)).rows[0]!;
        if (u.has) throw new Problem('conflict', 'Two-step verification is already set up. Turn it off first to set up a new device.');
        await sql`DELETE FROM iam.mfa_factor WHERE user_id = ${p.id} AND kind = 'totp' AND confirmed_at IS NULL`.execute(tx);
        const secret = newTotpSecret();
        const id = (await sql<{ id: string }>`SELECT fc.uuid_v7() AS id`.execute(tx)).rows[0]!.id;
        await sql`INSERT INTO iam.mfa_factor (id, tenant_id, user_id, kind, label, secret_enc) VALUES (${id}, ${p.tenantId}, ${p.id}, 'totp', 'Authenticator app', ${d.auth.sealSecret(secret, id)})`.execute(tx);
        return { secret, otpauth_uri: otpauthUri(secret, u.email, d.issuerName) };
      });
      return reply.code(201).send(out);
    });

    api.post('/auth/mfa/totp/confirm', {
      config: { permission: 'authenticated', allowRestricted: true },
      schema: { body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', pattern: '^[0-9]{6}$' } } } },
    }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      await limit(perAccount, `totp:${p.id}`, reply);
      const code = (req.body as { code: string }).code;
      const codes = newRecoveryCodes();
      await d.db.tenant(p.tenantId, async (tx) => {
        const f = (await sql<{ id: string; secret_enc: Buffer }>`SELECT id, secret_enc FROM iam.mfa_factor WHERE user_id = ${p.id} AND kind = 'totp' AND confirmed_at IS NULL FOR UPDATE`.execute(tx)).rows[0];
        if (!f) throw new Problem('conflict', 'Start the set-up first.');
        const step = verifyTotp(d.auth.openSecret(f.secret_enc, f.id), code, null);
        if (step === null) throw new Problem('validation_failed', 'The code does not match. Check the time on your phone and try again.', { errors: [{ path: '/code', code: 'totp_mismatch', message: 'code does not match' }] });
        await sql`UPDATE iam.mfa_factor SET confirmed_at = now(), last_step = ${step.toString()}::bigint WHERE id = ${f.id}`.execute(tx);
        await sql`DELETE FROM iam.mfa_recovery_code WHERE user_id = ${p.id}`.execute(tx);
        for (const c of codes) await sql`INSERT INTO iam.mfa_recovery_code (tenant_id, user_id, code_hash) VALUES (${p.tenantId}, ${p.id}, ${sha256(c).toString('hex')})`.execute(tx);
        if (p.sessionId) await sql`UPDATE iam.session SET mfa_verified = true WHERE id = ${p.sessionId}`.execute(tx);
      });
      return reply.code(200).send({ recovery_codes: codes, note: 'Store these codes safely. Each works once, if you lose your phone.' });
    });

    api.delete('/auth/mfa/totp', {
      config: { permission: 'authenticated' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password: { type: 'string', maxLength: 1024 } } } },
    }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      await limit(perAccount, `pw:${p.id}`, reply);
      const u = await d.db.tenant(p.tenantId, async (tx) => (await sql<{ password_hash: string | null; mfa_required: boolean }>`SELECT password_hash, mfa_required FROM iam.user WHERE id = ${p.id}`.execute(tx)).rows[0]!);
      if (!(await d.hasher.verify((req.body as { password: string }).password, u.password_hash))) throw new Problem('unauthenticated', 'The password is not correct.');
      if (u.mfa_required) throw new Problem('conflict', 'Your administrator requires two-step verification for your account.');
      await d.db.tenant(p.tenantId, async (tx) => {
        await sql`DELETE FROM iam.mfa_factor WHERE user_id = ${p.id} AND kind = 'totp'`.execute(tx);
        await sql`DELETE FROM iam.mfa_recovery_code WHERE user_id = ${p.id}`.execute(tx);
      });
      return reply.code(204).send();
    });
  };
}

export function jwksRoute(d: IamDeps) {
  return async (app: FastifyInstance) => {
    app.get('/.well-known/jwks.json', async (_req, reply) => reply.header('cache-control', 'public, max-age=300').send(d.keys.jwks()));
  };
}

function userOnly<P extends { type: string }>(p: P): P {
  if (p.type !== 'user') throw new Problem('permission_denied', 'Only users can do this, not API keys.');
  return p;
}
export { userOnly };
