/**
 * Single sign-on routes (FC-P10-011): the public sign-in flow under
 * /auth/sso, and the providers' administration under /identity-providers
 * (permission sso:manage).
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { limiter } from '../../platform/ratelimit.ts';
import { note } from '../audit/hook.ts';
import { diff } from '../audit/service.ts';
import { ASSIGNMENT, resolveAssignments, type AssignmentIn } from './assignments.ts';
import type { IamDeps } from './deps.ts';
import { principalOf } from './guard.ts';
import type { Principal } from './grants.ts';
import { appendCookie, etag, idParams, ifMatch, limit, meta, readCookie, setRefreshCookie } from './http.ts';
import { SsoError } from './oidc.ts';
import { SSO_COOKIE, SsoService, type RoleMapping } from './sso.ts';

const DOMAIN = { type: 'string', pattern: '^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' } as const;
const FIELDS = {
  key: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,62}$' },
  name: { type: 'string', minLength: 1, maxLength: 100 },
  issuer: { type: 'string', minLength: 8, maxLength: 500 },
  client_id: { type: 'string', minLength: 1, maxLength: 255 },
  client_secret: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
  scopes: { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', pattern: '^[\\x21\\x23-\\x5B\\x5D-\\x7E]{1,100}$' } },
  email_domains: { type: 'array', maxItems: 50, uniqueItems: true, items: DOMAIN },
  show_on_login: { type: 'boolean' },
  auto_create: { type: 'boolean' },
  default_role_id: { type: ['string', 'null'], format: 'uuid' },
  groups_claim: { type: 'string', pattern: '^[A-Za-z0-9_:/-]+(\\.[A-Za-z0-9_:/-]+)*$', maxLength: 100 },
  role_mappings: { type: 'array', maxItems: 100, items: { ...ASSIGNMENT, required: ['group'], properties: { ...ASSIGNMENT.properties, group: { type: 'string', minLength: 1, maxLength: 255 } } } },
  trust_email: { type: 'boolean' },
  enforce: { type: 'boolean' },
  enabled: { type: 'boolean' },
} as const;
type Body = Partial<{ key: string; name: string; issuer: string; client_id: string; client_secret: string | null; scopes: string[]; email_domains: string[]; show_on_login: boolean;
  auto_create: boolean; default_role_id: string | null; groups_claim: string; role_mappings: (AssignmentIn & { group: string })[]; trust_email: boolean; enforce: boolean; enabled: boolean }>;

const VIEW = sql`SELECT p.id, p.key, p.name, p.issuer, p.client_id, p.client_secret_enc IS NOT NULL AS has_client_secret, p.scopes, p.email_domains,
    p.show_on_login, p.auto_create, p.default_role_id, p.groups_claim, p.role_mappings, p.trust_email, p.enforce, p.enabled,
    (SELECT count(*)::int FROM iam.user u WHERE u.idp_id = p.id) AS linked_users, p.created_at, p.updated_at, p.version
  FROM iam.identity_provider p`;

export function ssoRoutes(d: IamDeps) {
  const sso = d.sso;
  const perIp = limiter('sso-ip', d.limits.loginPerMinute * 3, 60_000);
  const cookieAge = d.auth.refreshTtlDays * 86_400;
  const ssoCookie = (v: string, age: number) => `${SSO_COOKIE}=${v}; Path=/api/v1/auth/sso; HttpOnly; SameSite=Lax; Max-Age=${age}${d.secureCookies ? '; Secure' : ''}`;
  /** Errors in the browser flow go back to the sign-in page as a short code (D199). */
  const fail = (reply: FastifyReply, e: unknown) => {
    if (!(e instanceof SsoError)) throw e;
    return reply.redirect(`/?sso_error=${e.code}`, 302);
  };
  const view = (r: Record<string, unknown> & { key: string }) => ({ ...r, login_url: sso.loginUrl(r.key), redirect_uri: sso.redirectUri() });

  async function load(tx: Tx, id: string) {
    const r = (await sql<Record<string, unknown> & { key: string; version: number }>`${VIEW} WHERE p.id = ${id}`.execute(tx)).rows[0];
    if (!r) throw new Problem('not_found', 'No such identity provider.');
    return r;
  }

  /** Check what an administrator saves: the issuer, the roles (no escalation), domains unique across providers. */
  async function validate(tx: Tx, actor: Principal, b: Body, merged: { auto_create: boolean; default_role_id: string | null; role_mappings: unknown[] }, selfId: string | null) {
    if (b.issuer !== undefined) {
      try { SsoService.checkIssuer(b.issuer); } catch (e) { throw new Problem('validation_failed', (e as Error).message, { errors: [{ path: '/issuer', code: 'invalid_issuer', message: (e as Error).message }] }); }
    }
    let mappings: RoleMapping[] | undefined;
    if (b.role_mappings) {
      const res = await resolveAssignments(tx, actor, b.role_mappings.map(({ group: _g, ...a }) => a));
      mappings = res.map((r, i) => ({ group: b.role_mappings![i]!.group, role_id: r.role_id, scope_type: r.scope_type as RoleMapping['scope_type'], scope_id: r.scope_id }));
    }
    if (b.default_role_id) await resolveAssignments(tx, actor, [{ role_id: b.default_role_id, scope_type: 'tenant' }]);
    if (merged.auto_create && !merged.default_role_id && !merged.role_mappings.length) throw new Problem('validation_failed', 'New users need a role: set a default role or group mappings, or turn off creating users.', { errors: [{ path: '/auto_create', code: 'no_role', message: 'no default role or mappings' }] });
    if (b.email_domains?.length) {
      const taken = await d.db.system(async (t) => (await sql<{ domain: string }>`SELECT DISTINCT unnest(email_domains) AS domain FROM iam.identity_provider
        WHERE email_domains && ${b.email_domains}::text[] ${selfId ? sql`AND id <> ${selfId}` : sql``}`.execute(t)).rows.map((r) => r.domain).filter((x) => b.email_domains!.includes(x)));
      if (taken.length) throw new Problem('conflict', `Another identity provider already signs in ${taken.join(', ')}.`, { domains: taken });
    }
    return mappings;
  }

  return async (api: FastifyInstance) => {
    // ---------------- Public: sign-in ----------------
    api.get('/auth/sso/providers', { config: { audit: false, permission: 'public' } }, async () => {
      const rows = await d.db.system(async (tx) => (await sql<{ key: string; name: string }>`SELECT p.key, p.name FROM iam.identity_provider p JOIN iam.tenant t ON t.id = p.tenant_id
        WHERE p.enabled AND p.show_on_login AND t.status = 'active' ORDER BY p.name LIMIT 20`.execute(tx)).rows);
      return { data: rows.map((r) => ({ ...r, login_url: `/api/v1/auth/sso/${r.key}/start` })) };
    });

    api.post('/auth/sso/discover', {
      config: { audit: false, permission: 'public' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['email'], properties: { email: { type: 'string', minLength: 3, maxLength: 254 } } } },
    }, async (req, reply) => {
      await limit(perIp, `ip:${req.ip}`, reply);
      const email = (req.body as { email: string }).email.trim();
      const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
      const p = await d.db.system(async (tx) => (await sql<{ key: string; name: string }>`SELECT p.key, p.name FROM iam.identity_provider p JOIN iam.tenant t ON t.id = p.tenant_id
        WHERE p.enabled AND t.status = 'active' AND ${domain} = ANY(p.email_domains) LIMIT 1`.execute(tx)).rows[0]);
      if (!p) throw new Problem('not_found', 'No single sign-on is set up for this email domain. Sign in with your password.');
      return { ...p, login_url: `/api/v1/auth/sso/${p.key}/start?login_hint=${encodeURIComponent(email)}` };
    });

    api.get('/auth/sso/:key/start', {
      config: { audit: false, permission: 'public' },
      schema: { params: { type: 'object', required: ['key'], properties: { key: FIELDS.key } },
        querystring: { type: 'object', additionalProperties: false, properties: { return_to: { type: 'string', maxLength: 500 }, login_hint: { type: 'string', maxLength: 254 } } } },
    }, async (req, reply) => {
      await limit(perIp, `ip:${req.ip}`, reply);
      const q = req.query as { return_to?: string; login_hint?: string };
      try {
        const r = await sso.start((req.params as { key: string }).key, { returnTo: q.return_to, loginHint: q.login_hint }, meta(req));
        appendCookie(reply, ssoCookie(r.browser, 600));
        return reply.header('cache-control', 'no-store').redirect(r.location, 302);
      } catch (e) { return fail(reply, e); }
    });

    api.get('/auth/sso/callback', {
      config: { audit: false, permission: 'public' },
      schema: { querystring: { type: 'object', properties: { code: { type: 'string', maxLength: 4096 }, state: { type: 'string', maxLength: 200 }, error: { type: 'string', maxLength: 200 }, error_description: { type: 'string', maxLength: 2000 } } } },
    }, async (req, reply) => {
      await limit(perIp, `ip:${req.ip}`, reply);
      appendCookie(reply, ssoCookie('', 0));
      reply.header('cache-control', 'no-store');
      try {
        const { result, returnTo } = await sso.callback(req.query as Record<string, string>, readCookie(req, SSO_COOKIE), meta(req));
        // The second factor: the challenge rides in the fragment, which never reaches a server log.
        if (result.status === 'mfa_required') return reply.redirect(`/#sso_mfa=${result.challenge_token}`, 302);
        setRefreshCookie(reply, result.refresh_token, d.secureCookies, cookieAge);
        return reply.redirect(returnTo, 302);
      } catch (e) { return fail(reply, e); }
    });

    // ---------------- Administration ----------------
    api.get('/identity-providers', { config: { permission: 'sso:manage' } }, async (req) => {
      const p = principalOf(req);
      const rows = await d.db.tenant(p.tenantId, async (tx) => (await sql<Record<string, unknown> & { key: string }>`${VIEW} ORDER BY p.name`.execute(tx)).rows);
      return { data: rows.map(view), redirect_uri: sso.redirectUri() };
    });

    api.post('/identity-providers', {
      config: { permission: 'sso:manage' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['key', 'name', 'issuer', 'client_id'], properties: FIELDS } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as Body;
      try {
        const r = await d.db.tenant(p.tenantId, async (tx) => {
          const mappings = await validate(tx, p, b, { auto_create: !!b.auto_create, default_role_id: b.default_role_id ?? null, role_mappings: b.role_mappings ?? [] }, null);
          const id = (await sql<{ id: string }>`SELECT fc.uuid_v7() AS id`.execute(tx)).rows[0]!.id;
          await sql`INSERT INTO iam.identity_provider (id, tenant_id, key, name, issuer, client_id, client_secret_enc, scopes, email_domains, show_on_login, auto_create,
              default_role_id, groups_claim, role_mappings, trust_email, enforce, enabled)
            VALUES (${id}, ${p.tenantId}, ${b.key}, ${b.name}, ${b.issuer!.replace(/\/+$/, '')}, ${b.client_id}, ${b.client_secret ? sso.sealSecret(b.client_secret, id) : null},
              ${b.scopes ?? ['openid', 'email', 'profile']}::text[], ${b.email_domains ?? []}::text[], ${b.show_on_login ?? true}, ${b.auto_create ?? false},
              ${b.default_role_id ?? null}, ${b.groups_claim ?? 'groups'}, ${JSON.stringify(mappings ?? [])}::jsonb, ${b.trust_email ?? false}, ${b.enforce ?? false}, ${b.enabled ?? true})`.execute(tx);
          return load(tx, id);
        });
        return reply.code(201).header('location', `/api/v1/identity-providers/${String(r.id)}`).header('etag', etag(r.version)).send(view(r));
      } catch (e) {
        if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'Another identity provider already uses this key.', { field: 'key' });
        throw e;
      }
    });

    api.get('/identity-providers/:id', { config: { permission: 'sso:manage' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await d.db.tenant(p.tenantId, (tx) => load(tx, (req.params as { id: string }).id));
      return reply.header('etag', etag(r.version)).send(view(r));
    });

    api.patch('/identity-providers/:id', {
      config: { permission: 'sso:manage' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: FIELDS } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as Body;
      const want = ifMatch(req);
      try {
        const r = await d.db.tenant(p.tenantId, async (tx) => {
          const cur = await load(tx, id);
          if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The identity provider is at version ${cur.version}.`);
          const merged = {
            auto_create: b.auto_create ?? (cur.auto_create as boolean),
            default_role_id: 'default_role_id' in b ? b.default_role_id ?? null : (cur.default_role_id as string | null),
            role_mappings: b.role_mappings ?? (cur.role_mappings as unknown[]),
          };
          const mappings = await validate(tx, p, b, merged, id);
          const v = <T>(k: keyof Body, fallback: T) => (k in b ? (b[k] as T) : fallback);
          await sql`UPDATE iam.identity_provider SET
              key = ${v('key', cur.key)}, name = ${v('name', cur.name as string)}, issuer = ${v('issuer', cur.issuer as string).replace(/\/+$/, '')}, client_id = ${v('client_id', cur.client_id as string)},
              client_secret_enc = ${'client_secret' in b ? (b.client_secret ? sso.sealSecret(b.client_secret, id) : null) : sql`client_secret_enc`},
              scopes = ${v('scopes', cur.scopes as string[])}::text[], email_domains = ${v('email_domains', cur.email_domains as string[])}::text[],
              show_on_login = ${v('show_on_login', cur.show_on_login as boolean)}, auto_create = ${merged.auto_create}, default_role_id = ${merged.default_role_id},
              groups_claim = ${v('groups_claim', cur.groups_claim as string)}, role_mappings = ${JSON.stringify(mappings ?? cur.role_mappings)}::jsonb,
              trust_email = ${v('trust_email', cur.trust_email as boolean)}, enforce = ${v('enforce', cur.enforce as boolean)}, enabled = ${v('enabled', cur.enabled as boolean)}
            WHERE id = ${id}`.execute(tx);
          const after = await load(tx, id);
          note(req, { changes: diff(cur, after, ['key', 'name', 'issuer', 'client_id', 'scopes', 'email_domains', 'show_on_login', 'auto_create', 'default_role_id', 'groups_claim', 'role_mappings', 'trust_email', 'enforce', 'enabled']), ...('client_secret' in b ? { metadata: { client_secret: b.client_secret ? 'changed' : 'removed' } } : {}) });
          return after;
        });
        return reply.header('etag', etag(r.version)).send(view(r));
      } catch (e) {
        if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'Another identity provider already uses this key.', { field: 'key' });
        throw e;
      }
    });

    api.delete('/identity-providers/:id', { config: { permission: 'sso:manage' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      await d.db.tenant(p.tenantId, async (tx) => {
        await load(tx, id);
        // Linked users keep their account and roles; without a password they need a reset to sign in again.
        const n = (await sql`UPDATE iam.user SET idp_id = NULL, external_idp_subject = NULL WHERE idp_id = ${id}`.execute(tx)).numAffectedRows;
        await sql`DELETE FROM iam.identity_provider WHERE id = ${id}`.execute(tx);
        note(req, { metadata: { unlinked_users: Number(n ?? 0) } });
      });
      return reply.code(204).send();
    });

    api.post('/identity-providers/:id/test', { config: { permission: 'sso:manage' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      const r = await d.db.tenant(p.tenantId, (tx) => load(tx, (req.params as { id: string }).id));
      const redirect_uri = sso.redirectUri();
      try {
        return { ok: true, ...(await sso.oidc.check(r.issuer as string)), redirect_uri, ...(redirect_uri ? {} : { warning: 'Set FC_PUBLIC_URL: sign-in needs the callback address.' }) };
      } catch (e) {
        if (e instanceof SsoError) return { ok: false, error: e.message, redirect_uri };
        throw e;
      }
    });
  };
}
