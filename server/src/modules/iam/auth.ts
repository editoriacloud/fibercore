/**
 * Authentication flows (P4 §4.1–4.2, FR-IAM-001/002/003/011/012).
 *
 * Login works across tenants (email is globally unique, P3), so the lookups
 * that happen before the tenant is known run in system context; everything
 * after uses the user's tenant. Errors are uniform: a wrong password, an
 * unknown email, a locked or disabled account and a suspended tenant all
 * answer 401 `unauthenticated` after the same amount of hashing work.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';
import type { SigningKeys } from './tokens.ts';
import type { Hasher } from './passwords.ts';
import { verifyTotp } from './totp.ts';
import { recordAudit, type Outcome } from '../audit/service.ts';

/** AAD context of the sealed value (crypto.seal); also used by master-key rotation. */
export const mfaContext = (id: string) => `iam.mfa_factor:${id}`;

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest();
export const newToken = () => randomBytes(32).toString('base64url');

export interface ClientMeta { readonly ip: string | null; readonly userAgent: string | null; readonly requestId?: string }
export interface Tokens { status: 'authenticated'; access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; session_id: string }
export interface Challenge { status: 'mfa_required'; challenge_token: string; methods: ('totp' | 'recovery_code')[] }

const LOCK_AFTER = 5;
const MAX_MFA_ATTEMPTS = 5;

interface LoginUser {
  id: string; tenant_id: string; email: string; password_hash: string | null; status: string; tenant_status: string;
  failed_login_count: number; locked_until: Date | null; mfa_required: boolean; must_change_password: boolean; has_totp: boolean; sso_only: boolean;
}

/** How the first factor was proven; tokens carry it (with "mfa" after a second factor) as `amr`. */
export type FirstFactor = 'pwd' | 'sso';

const unauth = () => new Problem('unauthenticated', 'Email or password is incorrect, or the account cannot sign in.');

export class AuthService {
  private readonly db: Database;
  private readonly keys: SigningKeys;
  private readonly hasher: Hasher;
  private readonly master: Keyring;
  readonly refreshTtlDays: number;
  /** Parallel refreshes from two tabs within this window are not treated as theft. */
  readonly reuseGraceS: number;

  constructor(db: Database, keys: SigningKeys, hasher: Hasher, master: Keyring, o: { refreshTtlDays?: number; reuseGraceS?: number } = {}) {
    this.db = db; this.keys = keys; this.hasher = hasher; this.master = master; this.refreshTtlDays = o.refreshTtlDays ?? 14; this.reuseGraceS = o.reuseGraceS ?? 10;
  }

  private async loadByEmail(email: string): Promise<LoginUser | null> {
    return this.db.system(async (tx) => (await sql<LoginUser>`
      SELECT u.id, u.tenant_id, u.email, u.password_hash, u.status, t.status AS tenant_status, u.failed_login_count, u.locked_until,
             u.mfa_required, u.must_change_password,
             EXISTS (SELECT 1 FROM iam.mfa_factor f WHERE f.user_id = u.id AND f.kind = 'totp' AND f.confirmed_at IS NOT NULL) AS has_totp,
             EXISTS (SELECT 1 FROM iam.identity_provider p WHERE p.id = u.idp_id AND p.enforce AND p.enabled) AS sso_only
        FROM iam.user u JOIN iam.tenant t ON t.id = u.tenant_id
       WHERE lower(u.email) = lower(${email})`.execute(tx)).rows[0] ?? null);
  }

  /** Security event (FR-AUD-006), in the given transaction or a new one. */
  async sec(tx: Tx | null, tenantId: string, userId: string, action: string, outcome: Outcome, meta: ClientMeta, metadata?: Record<string, unknown>) {
    const e = { tenantId, actor: { type: 'user' as const, id: userId }, action, outcome, targetType: 'user', targetId: userId, metadata: metadata ?? null, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId ?? null };
    if (tx) await recordAudit(tx, e); else await this.db.system((t) => recordAudit(t, e));
  }

  async login(email: string, password: string, meta: ClientMeta): Promise<Tokens | Challenge> {
    const u = await this.loadByEmail(email);
    const locked = !!u?.locked_until && u.locked_until.getTime() > Date.now();
    // Always pay for one hash, whatever the account state (no timing oracle).
    const ok = await this.hasher.verify(password, u && !locked ? u.password_hash : null);
    if (!u) throw unauth(); // unknown email: no tenant to attribute it to; the server log and rate limits cover it
    if (locked) { await this.sec(null, u.tenant_id, u.id, 'auth.login', 'denied', meta, { reason: 'locked' }); throw unauth(); }
    if (!ok) {
      await this.db.system(async (tx) => {
        const r = (await sql<{ locked_until: Date | null; failed_login_count: number }>`
        UPDATE iam.user SET failed_login_count = failed_login_count + 1,
               locked_until = CASE WHEN failed_login_count + 1 >= ${LOCK_AFTER}
                                   THEN now() + make_interval(mins => least(60, power(2, failed_login_count + 1 - ${LOCK_AFTER})::int))
                                   ELSE locked_until END
         WHERE id = ${u.id} RETURNING locked_until, failed_login_count`.execute(tx)).rows[0]!;
        await this.sec(tx, u.tenant_id, u.id, 'auth.login', 'failure', meta, { reason: 'bad_password', failed_count: r.failed_login_count });
        if (r.failed_login_count >= LOCK_AFTER) await this.sec(tx, u.tenant_id, u.id, 'auth.lockout', 'success', meta, { locked_until: r.locked_until?.toISOString() });
      });
      throw unauth();
    }
    if (u.status !== 'active' || u.tenant_status !== 'active') { await this.sec(null, u.tenant_id, u.id, 'auth.login', 'denied', meta, { reason: u.status !== 'active' ? `user_${u.status}` : `tenant_${u.tenant_status}` }); throw unauth(); }
    await this.db.system((tx) => sql`UPDATE iam.user SET failed_login_count = 0, locked_until = NULL WHERE id = ${u.id}`.execute(tx));
    // Linked to a provider that enforces single sign-on (D198). Said only after a correct password.
    if (u.sso_only) {
      await this.sec(null, u.tenant_id, u.id, 'auth.login', 'denied', meta, { reason: 'sso_required' });
      throw new Problem('unauthenticated', 'This account signs in with single sign-on. Use the single sign-on button on the sign-in page.');
    }
    return this.afterFirstFactor(u.tenant_id, u.id, 'pwd', u.has_totp, false, meta, 'auth.login');
  }

  /**
   * The first factor is proven: either a second-factor challenge (the user has
   * an authenticator app and the first factor was not already multi-factor)
   * or a session.
   */
  async afterFirstFactor(tenantId: string, userId: string, first: FirstFactor, hasTotp: boolean, multiFactor: boolean, meta: ClientMeta, action: string, extra: Record<string, unknown> = {}): Promise<Tokens | Challenge> {
    if (hasTotp && !multiFactor) {
      const token = newToken();
      await this.db.tenant(tenantId, (tx) => sql`INSERT INTO iam.mfa_challenge (tenant_id, user_id, token_hash, expires_at, ip, user_agent, first_factor)
        VALUES (${tenantId}, ${userId}, ${sha256(token)}, now() + interval '5 minutes', ${meta.ip}, ${meta.userAgent}, ${first})`.execute(tx));
      await this.sec(null, tenantId, userId, action, 'success', meta, { ...extra, second_factor: 'required' });
      return { status: 'mfa_required', challenge_token: token, methods: ['totp', 'recovery_code'] };
    }
    const t = await this.openSession(tenantId, userId, first, multiFactor, meta);
    await this.sec(null, tenantId, userId, action, 'success', meta, { ...extra, session_id: t.session_id, ...(multiFactor ? { multi_factor: true } : {}) });
    return t;
  }

  async verifyMfa(challengeToken: string, code: string, meta: ClientMeta): Promise<Tokens> {
    const ch = await this.db.system(async (tx) => (await sql<{ id: string; tenant_id: string; user_id: string; attempts: number; expired: boolean; used: boolean; first_factor: FirstFactor }>`
      SELECT id, tenant_id, user_id, attempts, expires_at < now() AS expired, used_at IS NOT NULL AS used, first_factor
        FROM iam.mfa_challenge WHERE token_hash = ${sha256(challengeToken)}`.execute(tx)).rows[0]);
    if (!ch || ch.expired || ch.used || ch.attempts >= MAX_MFA_ATTEMPTS) throw new Problem('unauthenticated', 'The sign-in step expired or was already used. Sign in again.');
    const accepted = await this.db.tenant(ch.tenant_id, async (tx) => {
      // Lock the challenge: concurrent guesses are serialised and all counted.
      const cur = (await sql<{ attempts: number; used: boolean }>`SELECT attempts, used_at IS NOT NULL AS used FROM iam.mfa_challenge WHERE id = ${ch.id} FOR UPDATE`.execute(tx)).rows[0]!;
      if (cur.used || cur.attempts >= MAX_MFA_ATTEMPTS) return false;
      const good = await this.checkSecondFactor(tx, ch.user_id, code);
      await sql`UPDATE iam.mfa_challenge SET attempts = attempts + 1, used_at = CASE WHEN ${good} THEN now() ELSE NULL END WHERE id = ${ch.id}`.execute(tx);
      if (!good) await this.sec(tx, ch.tenant_id, ch.user_id, 'auth.mfa.verify', 'failure', meta, { attempt: cur.attempts + 1 });
      return good;
    });
    if (!accepted) throw new Problem('unauthenticated', 'The code is not valid.');
    const t = await this.openSession(ch.tenant_id, ch.user_id, ch.first_factor, true, meta);
    await this.sec(null, ch.tenant_id, ch.user_id, 'auth.mfa.verify', 'success', meta, { session_id: t.session_id });
    return t;
  }

  /** TOTP code (with replay protection) or a single-use recovery code. */
  async checkSecondFactor(tx: Tx, userId: string, code: string): Promise<boolean> {
    if (/^\d{6}$/.test(code)) {
      const f = (await sql<{ id: string; secret_enc: Buffer; last_step: string | null }>`
        SELECT id, secret_enc, last_step FROM iam.mfa_factor WHERE user_id = ${userId} AND kind = 'totp' AND confirmed_at IS NOT NULL FOR UPDATE`.execute(tx)).rows[0];
      if (!f) return false;
      const secret = this.openSecret(f.secret_enc, f.id);
      const step = verifyTotp(secret, code, f.last_step === null ? null : BigInt(f.last_step));
      if (step === null) return false;
      await sql`UPDATE iam.mfa_factor SET last_step = ${step.toString()}::bigint, last_used_at = now() WHERE id = ${f.id}`.execute(tx);
      return true;
    }
    const norm = code.trim().toLowerCase();
    const r = await sql`UPDATE iam.mfa_recovery_code SET used_at = now()
      WHERE id = (SELECT id FROM iam.mfa_recovery_code WHERE user_id = ${userId} AND used_at IS NULL AND code_hash = ${sha256(norm).toString('hex')} LIMIT 1 FOR UPDATE)`.execute(tx);
    return Number(r.numAffectedRows ?? 0) === 1;
  }

  sealSecret(secret: string, factorId: string): Buffer { return Buffer.from(JSON.stringify(this.master.seal(secret, mfaContext(factorId)))); }
  openSecret(enc: Buffer, factorId: string): string {
    return this.master.open(JSON.parse(enc.toString()) as Sealed, mfaContext(factorId));
  }

  /** New session (one refresh-token family) and its first token pair. */
  async openSession(tenantId: string, userId: string, first: FirstFactor, mfaVerified: boolean, meta: ClientMeta): Promise<Tokens> {
    const refresh = newToken();
    const amr = mfaVerified ? [first, 'mfa'] : [first];
    const { sessionId, rst } = await this.db.tenant(tenantId, async (tx) => {
      const s = (await sql<{ id: string }>`INSERT INTO iam.session (tenant_id, user_id, ip, user_agent, mfa_verified, first_factor)
        VALUES (${tenantId}, ${userId}, ${meta.ip}, ${meta.userAgent}, ${mfaVerified}, ${first}) RETURNING id`.execute(tx)).rows[0]!;
      await sql`INSERT INTO iam.refresh_token (tenant_id, session_id, token_hash, expires_at)
        VALUES (${tenantId}, ${s.id}, ${sha256(refresh)}, now() + make_interval(days => ${this.refreshTtlDays}))`.execute(tx);
      await sql`UPDATE iam.user SET last_login_at = now() WHERE id = ${userId}`.execute(tx);
      return { sessionId: s.id, rst: await this.restriction(tx, userId, mfaVerified) };
    });
    return this.tokens(tenantId, userId, sessionId, amr, rst, refresh);
  }

  /** What a session may do until the user acts: enrol MFA, or change password. */
  private async restriction(tx: Tx, userId: string, mfaVerified: boolean): Promise<'mfa_enrolment' | 'password_change' | undefined> {
    const u = (await sql<{ mfa_required: boolean; must_change_password: boolean; has_totp: boolean }>`
      SELECT u.mfa_required, u.must_change_password,
             EXISTS (SELECT 1 FROM iam.mfa_factor f WHERE f.user_id = u.id AND f.kind = 'totp' AND f.confirmed_at IS NOT NULL) AS has_totp
        FROM iam.user u WHERE u.id = ${userId}`.execute(tx)).rows[0]!;
    if (u.must_change_password) return 'password_change';
    if (u.mfa_required && !u.has_totp && !mfaVerified) return 'mfa_enrolment';
    return undefined;
  }

  private tokens(tenantId: string, userId: string, sessionId: string, amr: string[], rst: 'mfa_enrolment' | 'password_change' | undefined, refresh: string): Tokens {
    const at = this.keys.sign({ sub: userId, tid: tenantId, typ: 'user', sid: sessionId, amr, ...(rst ? { rst } : {}) });
    return { status: 'authenticated', access_token: at.token, token_type: 'Bearer', expires_in: at.expiresIn, refresh_token: refresh, session_id: sessionId };
  }

  /** Rotate a refresh token. Presenting a used token revokes the whole session (reuse detection). */
  async refresh(refreshToken: string, meta: ClientMeta): Promise<Tokens> {
    const h = sha256(refreshToken);
    const row = await this.db.system(async (tx) => (await sql<{ id: string; tenant_id: string; session_id: string }>`
      SELECT id, tenant_id, session_id FROM iam.refresh_token WHERE token_hash = ${h}`.execute(tx)).rows[0]);
    if (!row) throw new Problem('unauthenticated', 'Session expired. Sign in again.');
    const next = newToken();
    const out = await this.db.tenant(row.tenant_id, async (tx) => {
      const t = (await sql<{ used_s: number | null; expired: boolean; revoked: boolean; user_id: string; user_ok: boolean; mfa_verified: boolean; first_factor: FirstFactor }>`
        SELECT extract(epoch FROM now() - rt.used_at)::float8 AS used_s, rt.expires_at < now() AS expired,
               s.revoked_at IS NOT NULL AS revoked, s.user_id, s.mfa_verified, s.first_factor,
               (u.status = 'active' AND tn.status = 'active') AS user_ok
          FROM iam.refresh_token rt JOIN iam.session s ON s.id = rt.session_id
          JOIN iam.user u ON u.id = s.user_id JOIN iam.tenant tn ON tn.id = u.tenant_id
         WHERE rt.id = ${row.id} FOR UPDATE OF rt, s`.execute(tx)).rows[0]!;
      if (t.revoked || t.expired || !t.user_ok) return { kind: 'denied' as const };
      if (t.used_s !== null && t.used_s >= this.reuseGraceS) {
        await sql`UPDATE iam.session SET revoked_at = now(), revoked_reason = 'reuse_detected' WHERE id = ${row.session_id}`.execute(tx);
        await this.sec(tx, row.tenant_id, t.user_id, 'auth.refresh.reuse_detected', 'denied', meta, { session_id: row.session_id, reused_after_s: Math.round(t.used_s) });
        return { kind: 'reuse' as const };
      }
      await sql`UPDATE iam.refresh_token SET used_at = coalesce(used_at, now()) WHERE id = ${row.id}`.execute(tx);
      await sql`INSERT INTO iam.refresh_token (tenant_id, session_id, token_hash, parent_id, expires_at)
        VALUES (${row.tenant_id}, ${row.session_id}, ${sha256(next)}, ${row.id}, now() + make_interval(days => ${this.refreshTtlDays}))`.execute(tx);
      await sql`UPDATE iam.session SET last_seen_at = now(), ip = coalesce(${meta.ip}::inet, ip) WHERE id = ${row.session_id}`.execute(tx);
      return { kind: 'ok' as const, userId: t.user_id, mfa: t.mfa_verified, first: t.first_factor, rst: await this.restriction(tx, t.user_id, t.mfa_verified) };
    });
    if (out.kind === 'reuse') throw new Problem('unauthenticated', 'This sign-in was ended because its refresh token was used twice. Sign in again.');
    if (out.kind === 'denied') throw new Problem('unauthenticated', 'Session expired. Sign in again.');
    return this.tokens(row.tenant_id, out.userId, row.session_id, out.mfa ? [out.first, 'mfa'] : [out.first], out.rst, next);
  }

  async revokeSession(tenantId: string, sessionId: string, reason: 'logout' | 'admin' | 'password_change', userId?: string): Promise<boolean> {
    return this.db.tenant(tenantId, async (tx) => {
      const r = await sql`UPDATE iam.session SET revoked_at = now(), revoked_reason = ${reason}
        WHERE id = ${sessionId} AND revoked_at IS NULL ${userId ? sql`AND user_id = ${userId}` : sql``}`.execute(tx);
      return Number(r.numAffectedRows ?? 0) === 1;
    });
  }

  async revokeAllSessions(tx: Tx, userId: string, reason: 'admin' | 'password_change', exceptSession?: string): Promise<string[]> {
    return (await sql<{ id: string }>`UPDATE iam.session SET revoked_at = now(), revoked_reason = ${reason}
      WHERE user_id = ${userId} AND revoked_at IS NULL ${exceptSession ? sql`AND id <> ${exceptSession}` : sql``} RETURNING id`.execute(tx)).rows.map((r) => r.id);
  }

  /** Constant-time compare of two secrets of possibly different length. */
  static same(a: string, b: string) { const x = sha256(a), y = sha256(b); return timingSafeEqual(x, y); }
}
