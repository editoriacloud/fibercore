/**
 * Single sign-on through OpenID Connect (FC-P10-011, FR-IAM-009).
 *
 *   browser → GET /auth/sso/<key>/start → 302 to the provider (state, nonce, PKCE)
 *   provider → GET /auth/sso/callback?code&state → code exchange, ID token
 *   verified → the user is found, linked or created, roles synced from the
 *   provider's groups → a FiberCore session, exactly as after a password.
 *
 * The sign-in in progress is a row in iam.sso_login (10 minutes, single use),
 * bound to the browser by a cookie, so a stolen `code` or `state` is useless
 * elsewhere (login CSRF). Every outcome is a security event in the audit log.
 */
import { timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';
import { recordAudit } from '../audit/service.ts';
import { newToken, sha256, type AuthService, type Challenge, type ClientMeta, type Tokens } from './auth.ts';
import { writeAssignments, type Resolved } from './assignments.ts';
import { OidcClient, SsoError, amrIsMultiFactor, assertProviderUrl, claimList, pkceChallenge, type Claims } from './oidc.ts';

/** AAD context of the sealed value (crypto.seal); also used by master-key rotation. */
export const providerContext = (id: string) => `iam.identity_provider:${id}`;

export interface RoleMapping { group: string; role_id: string; scope_type: 'tenant' | 'site' | 'olt'; scope_id: string | null }
export interface ProviderRow {
  id: string; tenant_id: string; key: string; name: string; issuer: string; client_id: string; client_secret_enc: Buffer | null;
  scopes: string[]; email_domains: string[]; show_on_login: boolean; auto_create: boolean; default_role_id: string | null;
  groups_claim: string; role_mappings: RoleMapping[]; trust_email: boolean; enforce: boolean; enabled: boolean;
}

const LOGIN_TTL_MIN = 10;
export const SSO_COOKIE = 'fc_sso';

/** Only a path in this application: no scheme, no host, no protocol-relative URL (open redirects). */
export function safeReturnTo(v: unknown): string {
  return typeof v === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(v) && v.length <= 500 ? v : '/';
}

export class SsoService {
  readonly oidc: OidcClient;
  private readonly db: Database;
  private readonly auth: AuthService;
  private readonly master: Keyring;
  private readonly publicUrl: string | null;
  private readonly onRolesChanged: (userId: string) => void;

  constructor(o: { db: Database; auth: AuthService; master: Keyring; publicUrl: string | null; onRolesChanged: (userId: string) => void; oidc?: OidcClient }) {
    this.db = o.db; this.auth = o.auth; this.master = o.master; this.publicUrl = o.publicUrl?.replace(/\/+$/, '') ?? null;
    this.onRolesChanged = o.onRolesChanged; this.oidc = o.oidc ?? new OidcClient();
  }

  /** The one callback URL to register at every provider; needs FC_PUBLIC_URL. */
  redirectUri(): string | null { return this.publicUrl ? `${this.publicUrl}/api/v1/auth/sso/callback` : null; }
  loginUrl(key: string): string { return `${this.publicUrl ?? ''}/api/v1/auth/sso/${key}/start`; }

  sealSecret(secret: string, providerId: string): Buffer { return Buffer.from(JSON.stringify(this.master.seal(secret, providerContext(providerId)))); }
  private openSecret(enc: Buffer, providerId: string): string {
    return this.master.open(JSON.parse(enc.toString()) as Sealed, providerContext(providerId));
  }

  private async provider(where: { key: string } | { id: string }): Promise<ProviderRow> {
    const p = await this.db.system(async (tx) => (await sql<ProviderRow & { tenant_ok: boolean }>`
      SELECT p.*, t.status = 'active' AS tenant_ok FROM iam.identity_provider p JOIN iam.tenant t ON t.id = p.tenant_id
       WHERE ${'key' in where ? sql`p.key = ${where.key}` : sql`p.id = ${where.id}`}`.execute(tx)).rows[0]);
    if (!p || !p.enabled || !p.tenant_ok) throw new SsoError('provider_unavailable', 'This single sign-on provider is not available.');
    return p;
  }

  /** Step 1: the provider's authorization URL, and the browser-binding secret for the cookie. */
  async start(key: string, o: { returnTo?: unknown; loginHint?: unknown }, meta: ClientMeta): Promise<{ location: string; browser: string }> {
    const redirectUri = this.redirectUri();
    if (!redirectUri) throw new SsoError('provider_unavailable', 'Single sign-on needs FC_PUBLIC_URL, the address users open FiberCore at.');
    const p = await this.provider({ key });
    const d = await this.oidc.discover(p.issuer);
    const state = newToken(), nonce = newToken(), verifier = newToken(), browser = newToken();
    await this.db.tenant(p.tenant_id, (tx) => sql`INSERT INTO iam.sso_login (tenant_id, provider_id, state_hash, browser_hash, nonce, code_verifier, return_to, ip, user_agent, expires_at)
      VALUES (${p.tenant_id}, ${p.id}, ${sha256(state)}, ${sha256(browser)}, ${nonce}, ${verifier}, ${safeReturnTo(o.returnTo)}, ${meta.ip}, ${meta.userAgent},
              now() + make_interval(mins => ${LOGIN_TTL_MIN}))`.execute(tx));
    const scopes = p.scopes.includes('openid') ? p.scopes : ['openid', ...p.scopes];
    const u = new URL(d.authorization_endpoint);
    const q = { response_type: 'code', client_id: p.client_id, redirect_uri: redirectUri, scope: scopes.join(' '), state, nonce, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256' };
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    if (typeof o.loginHint === 'string' && o.loginHint.length <= 254) u.searchParams.set('login_hint', o.loginHint);
    return { location: u.toString(), browser };
  }

  /** Step 2: the provider's answer. Returns tokens, or a second-factor challenge, and where to go. */
  async callback(q: { code?: string; state?: string; error?: string; error_description?: string }, browser: string | null, meta: ClientMeta): Promise<{ result: Tokens | Challenge; returnTo: string }> {
    let ctx: { tenantId: string; providerId: string; key: string } | null = null;
    let seen: { sub?: string; email?: string } = {};
    try {
      if (!q.state) throw new SsoError('login_expired', 'No state in the answer from the provider.');
      const login = await this.db.system(async (tx) => (await sql<{ tenant_id: string; provider_id: string; browser_hash: Buffer; nonce: string; code_verifier: string; return_to: string; expired: boolean }>`
        DELETE FROM iam.sso_login WHERE state_hash = ${sha256(q.state!)}
        RETURNING tenant_id, provider_id, browser_hash, nonce, code_verifier, return_to, expires_at < now() AS expired`.execute(tx)).rows[0]);
      if (!login) throw new SsoError('login_expired', 'Unknown or already used sign-in state.');
      ctx = { tenantId: login.tenant_id, providerId: login.provider_id, key: '' };
      if (login.expired) throw new SsoError('login_expired', 'The sign-in took longer than 10 minutes.');
      if (!browser || !timingSafeEqual(sha256(browser), login.browser_hash)) throw new SsoError('login_expired', 'The answer reached another browser than the one that started the sign-in.');
      const p = await this.provider({ id: login.provider_id });
      ctx.key = p.key;
      if (q.error) throw new SsoError(q.error === 'access_denied' ? 'access_denied' : 'provider_error', `The provider answered ${q.error}${q.error_description ? `: ${q.error_description.slice(0, 300)}` : ''}.`);
      if (!q.code) throw new SsoError('provider_error', 'No authorization code in the answer.');

      const d = await this.oidc.discover(p.issuer);
      const tok = await this.oidc.exchange(d, { clientId: p.client_id, clientSecret: p.client_secret_enc ? this.openSecret(p.client_secret_enc, p.id) : null, code: q.code, redirectUri: this.redirectUri()!, verifier: login.code_verifier });
      let claims: Claims = await this.oidc.verifyIdToken(d, tok.id_token, { clientId: p.client_id, nonce: login.nonce });
      seen = { sub: claims.sub };
      // Some providers keep the email or the groups out of the ID token.
      const needGroups = p.role_mappings.length > 0 && claimList(claims, p.groups_claim).length === 0;
      if ((typeof claims.email !== 'string' || needGroups) && tok.access_token) {
        const info = await this.oidc.userinfo(d, tok.access_token);
        if (info.sub !== undefined && info.sub !== claims.sub) throw new SsoError('invalid_token', 'The userinfo answer is for another subject.');
        const top = p.groups_claim.split('.')[0]!;
        // The ID token's claims win, except the groups when only userinfo has them.
        claims = { ...info, ...claims, ...(needGroups && info[top] !== undefined ? { [top]: info[top] } : {}) } as Claims;
      }
      if (typeof claims.email === 'string') seen.email = claims.email;

      const user = await this.resolveUser(p, claims);
      const multi = amrIsMultiFactor(claims.amr);
      const result = await this.auth.afterFirstFactor(p.tenant_id, user.id, 'sso', user.has_totp, multi, meta, 'auth.sso.login', { provider: p.key, ...(user.created ? { created: true } : {}), ...(user.linked ? { linked: true } : {}), ...(user.roles ? { roles_synced: user.roles } : {}) });
      return { result, returnTo: login.return_to };
    } catch (e) {
      if (ctx && e instanceof SsoError) {
        const c = ctx;
        await this.db.system((tx) => recordAudit(tx, {
          tenantId: c.tenantId, actor: { type: 'system', id: null, label: `sso:${c.key || 'unknown'}` }, action: 'auth.sso.login',
          outcome: ['access_denied', 'email_conflict', 'email_unverified', 'no_account', 'no_role', 'account_disabled'].includes(e.code) ? 'denied' : 'failure',
          targetType: 'identity_provider', targetId: c.providerId, metadata: { reason: e.code, detail: e.message, ...seen }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId ?? null,
        })).catch(() => { /* the sign-in failed anyway; the server log has it */ });
      }
      throw e;
    }
  }

  /** Find the user by subject, else link by email, else create (D196); then sync roles (D197). */
  private async resolveUser(p: ProviderRow, c: Claims): Promise<{ id: string; has_totp: boolean; created: boolean; linked: boolean; roles: number | null }> {
    const email = typeof c.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(c.email) && c.email.length <= 254 ? c.email : null;
    const verified = c.email_verified === true || c.email_verified === 'true' || p.trust_email;
    const name = [c.name, [c.given_name, c.family_name].filter((x) => typeof x === 'string').join(' '), c.preferred_username, email]
      .find((x): x is string => typeof x === 'string' && x.trim().length > 0)?.trim().slice(0, 200) ?? 'SSO user';

    // Emails are unique across tenants: look in all of them before deciding.
    const byEmail = email ? await this.db.system(async (tx) => (await sql<{ id: string; tenant_id: string; idp_id: string | null }>`
      SELECT id, tenant_id, idp_id FROM iam.user WHERE lower(email) = lower(${email})`.execute(tx)).rows[0]) : undefined;

    const out = await this.db.tenant(p.tenant_id, async (tx) => {
      let created = false, linked = false;
      let u = (await sql<{ id: string }>`SELECT id FROM iam.user WHERE idp_id = ${p.id} AND external_idp_subject = ${c.sub}`.execute(tx)).rows[0];
      if (!u) {
        if (byEmail) {
          if (byEmail.tenant_id !== p.tenant_id || (byEmail.idp_id && byEmail.idp_id !== p.id)) throw new SsoError('email_conflict', `${email} belongs to another account that this provider may not sign in to.`);
          if (byEmail.idp_id === p.id) throw new SsoError('email_conflict', `${email} is already linked to another identity at this provider.`);
          if (!verified) throw new SsoError('email_unverified', `The provider did not confirm that ${email} is verified; ask an administrator to turn on "Trust the provider's email" if it always verifies emails.`);
          await sql`UPDATE iam.user SET idp_id = ${p.id}, external_idp_subject = ${c.sub} WHERE id = ${byEmail.id}`.execute(tx);
          u = { id: byEmail.id }; linked = true;
        } else if (p.auto_create) {
          if (!email) throw new SsoError('email_missing', 'The provider sent no email address; request the "email" scope.');
          u = (await sql<{ id: string }>`INSERT INTO iam.user (tenant_id, email, display_name, password_hash, status, idp_id, external_idp_subject)
            VALUES (${p.tenant_id}, ${email}, ${name}, NULL, 'active', ${p.id}, ${c.sub}) RETURNING id`.execute(tx)).rows[0]!;
          created = true;
        } else throw new SsoError('no_account', `No FiberCore account for ${email ?? c.sub}; ask an administrator to create one or to allow new users from this provider.`);
      }
      const st = (await sql<{ status: string; has_totp: boolean }>`SELECT status,
          EXISTS (SELECT 1 FROM iam.mfa_factor f WHERE f.user_id = u.id AND f.kind = 'totp' AND f.confirmed_at IS NOT NULL) AS has_totp
        FROM iam.user u WHERE id = ${u.id}`.execute(tx)).rows[0]!;
      if (st.status !== 'active' && st.status !== 'invited') throw new SsoError('account_disabled', 'The FiberCore account is disabled.');
      if (st.status === 'invited') await sql`UPDATE iam.user SET status = 'active' WHERE id = ${u.id}`.execute(tx);
      const roles = await this.syncRoles(tx, p, u.id, claimList(c, p.groups_claim), created);
      return { id: u.id, has_totp: st.has_totp, created, linked, roles };
    });
    if (out.roles !== null) this.onRolesChanged(out.id);
    return out;
  }

  /**
   * With group mappings the provider decides the roles at every sign-in; no
   * matching group means no access. Without, a new user gets the default
   * role and existing users keep the roles given in FiberCore. Returns the
   * number of roles written, or null when nothing changed.
   */
  private async syncRoles(tx: Tx, p: ProviderRow, userId: string, groups: string[], created: boolean): Promise<number | null> {
    let want: RoleMapping[];
    if (p.role_mappings.length) {
      const g = new Set(groups);
      want = p.role_mappings.filter((m) => g.has(m.group));
    } else if (created && p.default_role_id) {
      want = [{ group: '', role_id: p.default_role_id, scope_type: 'tenant', scope_id: null }];
    } else if (created) {
      want = [];
    } else return null;
    // Roles deleted since the mapping was saved drop out.
    const exists = new Set((await sql<{ id: string }>`SELECT id FROM iam.role WHERE id = ANY(${want.map((m) => m.role_id)}::uuid[])`.execute(tx)).rows.map((r) => r.id));
    const list: Resolved[] = [];
    const seenKey = new Set<string>();
    for (const m of want) {
      const k = `${m.role_id}/${m.scope_type}/${m.scope_id ?? ''}`;
      if (exists.has(m.role_id) && !seenKey.has(k)) { seenKey.add(k); list.push({ role_id: m.role_id, scope_type: m.scope_type, scope_id: m.scope_id, permissions: [] }); }
    }
    if (!list.length) throw new SsoError('no_role', `None of the user's groups at the provider (${groups.slice(0, 10).join(', ') || 'none sent'}) gives a role in FiberCore.`);
    const cur = (await sql<{ k: string }>`SELECT role_id || '/' || scope_type || '/' || coalesce(scope_id::text, '') AS k FROM iam.role_assignment WHERE user_id = ${userId}`.execute(tx)).rows.map((r) => r.k);
    if (!created && cur.length === seenKey.size && cur.every((k) => seenKey.has(k))) return null;
    await writeAssignments(tx, p.tenant_id, userId, null, list);
    return list.length;
  }

  /** Validates an issuer before it is saved (no network). */
  static checkIssuer(issuer: string) { assertProviderUrl(issuer); }
}
