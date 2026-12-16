/**
 * Turns a request credential into a Principal (P4 §4.1, §4.3).
 *   Authorization: Bearer <JWT>            UI users
 *   Authorization: Bearer fc_live_…        API keys (also X-API-Key)
 * Permissions are not in the token: they are loaded per user and cached for
 * 30 s, so removing a role, disabling a user or revoking a session takes
 * effect within seconds everywhere, and immediately in the process that made
 * the change.
 */
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { Grants, type AssignmentRow, type Principal } from './grants.ts';
import { TokenError, type SigningKeys } from './tokens.ts';
import { sha256 } from './auth.ts';
import { timingSafeEqual } from 'node:crypto';

const TTL_MS = 30_000;
export const API_KEY_RE = /^(fc_(?:live|test)_[a-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

interface UserState { ok: boolean; grants: Grants; at: number }
interface KeyState { principal: Principal | null; at: number; keyId: string | null; lastTouch: number }

export class Authenticator {
  private readonly db: Database;
  private readonly keys: SigningKeys;
  private readonly users = new Map<string, UserState>();
  private readonly sessions = new Map<string, { ok: boolean; at: number }>();
  private readonly apiKeys = new Map<string, KeyState>();
  private readonly touched = new Map<string, number>();

  constructor(db: Database, keys: SigningKeys) { this.db = db; this.keys = keys; }

  /** Drop cached state after a change in this process. */
  invalidateUser(userId: string) { for (const k of this.users.keys()) if (k.endsWith(`:${userId}`)) this.users.delete(k); for (const [k, v] of this.apiKeys) if (v.principal && (v.principal as Principal & { creator?: string }).creator === userId) this.apiKeys.delete(k); }
  invalidateSession(sessionId: string) { this.sessions.delete(sessionId); }
  invalidateApiKey(keyId: string) { for (const [k, v] of this.apiKeys) if (v.keyId === keyId) this.apiKeys.delete(k); }
  invalidateAll() { this.users.clear(); this.sessions.clear(); this.apiKeys.clear(); }

  /** Credential from headers, or null when none was sent. */
  static credential(h: Record<string, string | string[] | undefined>): string | null {
    const a = h.authorization;
    if (typeof a === 'string') { const m = /^Bearer\s+(\S+)$/i.exec(a.trim()); if (m) return m[1]!; }
    const k = h['x-api-key'];
    return typeof k === 'string' && k ? k.trim() : null;
  }

  async authenticate(credential: string, ip: string | null): Promise<Principal> {
    return credential.startsWith('fc_') ? this.fromApiKey(credential, ip) : this.fromJwt(credential);
  }

  async fromJwt(token: string): Promise<Principal> {
    let c;
    try { c = await this.keys.verify(token); } catch (e) {
      if (e instanceof TokenError && e.expired) throw new Problem('token_expired', 'The access token expired. Refresh it and retry.');
      throw new Problem('unauthenticated', 'The access token is not valid.');
    }
    const [state, sessionOk] = await Promise.all([this.userState(c.tid, c.sub), this.sessionOk(c.tid, c.sid)]);
    if (!state.ok || !sessionOk) throw new Problem('unauthenticated', 'This sign-in is no longer valid. Sign in again.');
    return { type: 'user', id: c.sub, tenantId: c.tid, sessionId: c.sid, grants: state.grants, amr: c.amr ?? ['pwd'], restrict: c.rst ?? null };
  }

  private async sessionOk(tenantId: string, sid: string): Promise<boolean> {
    const hit = this.sessions.get(sid);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.ok;
    const ok = await this.db.tenant(tenantId, async (tx) => (await sql<{ ok: boolean }>`SELECT EXISTS (SELECT 1 FROM iam.session WHERE id = ${sid} AND revoked_at IS NULL) AS ok`.execute(tx)).rows[0]!.ok);
    this.sessions.set(sid, { ok, at: Date.now() });
    return ok;
  }

  /** Active user + tenant and the user's grants (cached 30 s). */
  async userState(tenantId: string, userId: string): Promise<UserState> {
    const ck = `${tenantId}:${userId}`;
    const hit = this.users.get(ck);
    if (hit && Date.now() - hit.at < TTL_MS) return hit;
    const st = await this.db.tenant(tenantId, async (tx) => {
      const u = (await sql<{ ok: boolean }>`SELECT (u.status = 'active' AND t.status = 'active') AS ok FROM iam.user u JOIN iam.tenant t ON t.id = u.tenant_id WHERE u.id = ${userId}`.execute(tx)).rows[0];
      if (!u?.ok) return { ok: false, grants: Grants.empty(), at: Date.now() };
      const rows = (await sql<AssignmentRow>`SELECT r.permissions, ra.scope_type, ra.scope_id FROM iam.role_assignment ra JOIN iam.role r ON r.id = ra.role_id WHERE ra.user_id = ${userId}`.execute(tx)).rows;
      return { ok: true, grants: Grants.fromAssignments(rows), at: Date.now() };
    });
    this.users.set(ck, st);
    if (this.users.size > 50_000) this.users.clear();
    return st;
  }

  /** API key: prefix lookup, constant-time secret check, expiry, CIDR allow-list, creator still active. */
  async fromApiKey(key: string, ip: string | null): Promise<Principal> {
    const m = API_KEY_RE.exec(key);
    const bad = new Problem('unauthenticated', 'The API key is not valid.');
    if (!m) throw bad;
    const cacheKey = sha256(key).toString('hex');
    const hit = this.apiKeys.get(cacheKey);
    let st: KeyState;
    if (hit && Date.now() - hit.at < TTL_MS) st = hit;
    else {
      const row = await this.db.system(async (tx) => (await sql<{ id: string; tenant_id: string; secret_hash: string; scopes: string[]; created_by: string | null; usable: boolean; allowed_cidrs: string[] | null }>`
        SELECT id, tenant_id, secret_hash, scopes, created_by, allowed_cidrs::text[] AS allowed_cidrs,
               (revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS usable
          FROM iam.api_key WHERE prefix = ${m[1]!}`.execute(tx)).rows[0]);
      let principal: Principal | null = null;
      if (row && row.usable && timingSafeEqual(Buffer.from(sha256(m[2]!).toString('hex')), Buffer.from(row.secret_hash.padEnd(64).slice(0, 64))) && row.created_by) {
        const creator = await this.userState(row.tenant_id, row.created_by);
        if (creator.ok) principal = Object.assign({ type: 'api_key' as const, id: row.id, tenantId: row.tenant_id, sessionId: null, grants: creator.grants.restrict(row.scopes), amr: ['key'], restrict: null }, { creator: row.created_by, cidrs: row.allowed_cidrs });
      }
      st = { principal, at: Date.now(), keyId: row?.id ?? null, lastTouch: 0 };
      this.apiKeys.set(cacheKey, st);
      if (this.apiKeys.size > 50_000) this.apiKeys.clear();
    }
    if (!st.principal) throw bad;
    const cidrs = (st.principal as Principal & { cidrs?: string[] | null }).cidrs;
    if (cidrs?.length && !(ip && (await this.ipAllowed(ip, cidrs)))) throw new Problem('unauthenticated', 'This API key may not be used from this address.');
    this.touch(st.principal.id, st.principal.tenantId, ip);
    return st.principal;
  }

  private async ipAllowed(ip: string, cidrs: string[]): Promise<boolean> {
    return this.db.system(async (tx) => (await sql<{ ok: boolean }>`SELECT ${ip}::inet <<= ANY(${cidrs}::cidr[]) AS ok`.execute(tx)).rows[0]!.ok).catch(() => false);
  }

  /** last_used_at, at most once a minute per key, off the request path. */
  private touch(keyId: string, tenantId: string, ip: string | null) {
    const now = Date.now();
    if (now - (this.touched.get(keyId) ?? 0) < 60_000) return;
    this.touched.set(keyId, now);
    void this.db.tenant(tenantId, (tx) => sql`UPDATE iam.api_key SET last_used_at = now(), last_used_ip = ${ip}::inet WHERE id = ${keyId}`.execute(tx)).catch(() => undefined);
  }
}
