/**
 * Users, roles, permissions and API keys (P4 §12.1–12.2, FR-IAM-005…013).
 * Privilege-escalation rule: nobody can grant, through a role, an assignment
 * or an API key, a permission they do not hold tenant-wide themselves, and
 * nobody can reset, disable or change a user who holds more than they do.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { LIMIT_SCHEMA, page } from '../../platform/pagination.ts';
import type { IamDeps } from './deps.ts';
import { principalOf, } from './guard.ts';
import type { Principal } from './grants.ts';
import { ALL_PERMISSIONS, PERMISSIONS, isPermission, type Permission } from './permissions.ts';
import { assertPasswordOk } from './passwords.ts';
import { etag, idParams, ifMatch } from './http.ts';
import { userOnly } from './routes-auth.ts';
import { note } from '../audit/hook.ts';
import { diff } from '../audit/service.ts';

const ASSIGNMENT = { type: 'object', additionalProperties: false, properties: {
  role_id: { type: 'string', format: 'uuid' }, role_key: { type: 'string', maxLength: 63 },
  scope_type: { type: 'string', enum: ['tenant', 'site', 'olt'], default: 'tenant' }, scope_id: { type: 'string', format: 'uuid' } } } as const;
type AssignmentIn = { role_id?: string; role_key?: string; scope_type: 'tenant' | 'site' | 'olt'; scope_id?: string };

const USER_SQL = sql`
  SELECT u.id, u.email, u.display_name, u.status, u.locale, u.timezone, u.mfa_required, u.must_change_password,
         u.last_login_at, u.created_at, u.updated_at, u.version,
         EXISTS (SELECT 1 FROM iam.mfa_factor f WHERE f.user_id = u.id AND f.kind = 'totp' AND f.confirmed_at IS NOT NULL) AS mfa_enabled,
         coalesce((SELECT json_agg(json_build_object('role_id', r.id, 'role_key', r.key, 'role_name', r.name, 'scope_type', ra.scope_type, 'scope_id', ra.scope_id) ORDER BY r.key)
                     FROM iam.role_assignment ra JOIN iam.role r ON r.id = ra.role_id WHERE ra.user_id = u.id), '[]'::json) AS roles
    FROM iam.user u`;

/** Throws unless every permission is held tenant-wide by the actor. */
export function assertWithinOwn(actor: Principal, perms: Iterable<string>, what: string) {
  const own = new Set(actor.grants.tenantWide());
  const extra = [...new Set(perms)].filter((p) => !own.has(p as Permission));
  if (extra.length) throw new Problem('grant_exceeds_own', `You cannot ${what} with permissions you do not hold: ${extra.sort().join(', ')}.`, { permissions: extra.sort() });
}

export function adminRoutes(d: IamDeps) {
  /** Resolve and check role assignments in the caller's tenant. */
  async function resolveAssignments(tx: Tx, actor: Principal, list: AssignmentIn[]) {
    const out: { role_id: string; scope_type: string; scope_id: string | null; permissions: string[] }[] = [];
    for (const a of list) {
      if (!a.role_id === !a.role_key) throw new Problem('validation_failed', 'Give either role_id or role_key for each assignment.');
      const r = (await sql<{ id: string; permissions: string[] }>`SELECT id, permissions FROM iam.role WHERE ${a.role_id ? sql`id = ${a.role_id}` : sql`key = ${a.role_key}`} ORDER BY tenant_id NULLS LAST LIMIT 1`.execute(tx)).rows[0];
      if (!r) throw new Problem('validation_failed', `Unknown role ${a.role_id ?? a.role_key}.`, { errors: [{ path: '/roles', code: 'unknown_role', message: 'unknown role' }] });
      const scopeType = a.scope_type ?? 'tenant';
      if ((scopeType === 'tenant') !== !a.scope_id) throw new Problem('validation_failed', 'scope_id is required for site and OLT scopes, and not allowed for tenant scope.');
      if (scopeType !== 'tenant') {
        const exists = (await sql<{ ok: boolean }>`SELECT EXISTS (SELECT 1 FROM ${sql.table(scopeType === 'site' ? 'inv.site' : 'inv.olt')} WHERE id = ${a.scope_id}) AS ok`.execute(tx)).rows[0]!.ok;
        if (!exists) throw new Problem('validation_failed', `No ${scopeType} ${a.scope_id}.`, { errors: [{ path: '/roles', code: 'unknown_scope', message: `unknown ${scopeType}` }] });
      }
      out.push({ role_id: r.id, scope_type: scopeType, scope_id: a.scope_id ?? null, permissions: r.permissions });
    }
    assertWithinOwn(actor, out.flatMap((o) => o.permissions), 'assign roles');
    return out;
  }

  async function writeAssignments(tx: Tx, tenantId: string, userId: string, actorId: string, list: Awaited<ReturnType<typeof resolveAssignments>>) {
    await sql`DELETE FROM iam.role_assignment WHERE user_id = ${userId}`.execute(tx);
    for (const a of list) await sql`INSERT INTO iam.role_assignment (tenant_id, user_id, role_id, scope_type, scope_id, created_by)
      VALUES (${tenantId}, ${userId}, ${a.role_id}, ${a.scope_type}, ${a.scope_id}, ${actorId}) ON CONFLICT DO NOTHING`.execute(tx);
  }

  async function loadUser(tx: Tx, id: string) {
    const u = (await sql<Record<string, unknown> & { version: number }>`${USER_SQL} WHERE u.id = ${id}`.execute(tx)).rows[0];
    if (!u) throw new Problem('not_found', 'No such user.');
    return u;
  }

  /** The actor must hold everything the target user holds (no acting on stronger accounts). */
  async function assertNotStronger(actor: Principal, tenantId: string, userId: string) {
    if (userId === actor.id) return;
    await d.db.tenant(tenantId, (tx) => loadUser(tx, userId)); // 404 outside the tenant
    const target = await d.authn.userState(tenantId, userId);
    assertWithinOwn(actor, target.grants.permissions(), 'change a user who has more access than you, i.e. one');
  }

  const actorId = (req: FastifyRequest) => userOnly(principalOf(req)).id;

  return async (api: FastifyInstance) => {
    // ---------------- Users ----------------
    api.get('/users', {
      config: { permission: 'user:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: { type: 'string', enum: ['invited', 'active', 'locked', 'disabled'] }, email: { type: 'string' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; status?: string; email?: string };
      const after = d.cursors.decode<{ id: string }>(q.cursor)?.id;
      const rows = await d.db.tenant(p.tenantId, async (tx) => (await sql<{ id: string }>`${USER_SQL}
        WHERE true ${after ? sql`AND u.id > ${after}` : sql``} ${q.status ? sql`AND u.status = ${q.status}` : sql``} ${q.email ? sql`AND lower(u.email) = lower(${q.email})` : sql``}
        ORDER BY u.id LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => d.cursors.encode({ id: l.id }));
    });

    api.post('/users', {
      config: { permission: 'user:create' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['email', 'display_name', 'password'], properties: {
        email: { type: 'string', format: 'email', maxLength: 254 }, display_name: { type: 'string', minLength: 1, maxLength: 200 },
        password: { type: 'string', maxLength: 1024 }, must_change_password: { type: 'boolean', default: true }, mfa_required: { type: 'boolean', default: false },
        locale: { type: 'string', maxLength: 35 }, timezone: { type: 'string', maxLength: 64 }, roles: { type: 'array', maxItems: 50, items: ASSIGNMENT } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as { email: string; display_name: string; password: string; must_change_password: boolean; mfa_required: boolean; locale?: string; timezone?: string; roles?: AssignmentIn[] };
      assertPasswordOk(b.password, { email: b.email });
      if (b.roles?.length && !p.grants.can('user:update')) throw new Problem('permission_denied', 'Assigning roles needs the user:update permission.', { permission: 'user:update' });
      const hash = await d.hasher.hash(b.password);
      try {
        const u = await d.db.tenant(p.tenantId, async (tx) => {
          const list = await resolveAssignments(tx, p, b.roles ?? []);
          const id = (await sql<{ id: string }>`INSERT INTO iam.user (tenant_id, email, display_name, password_hash, status, must_change_password, mfa_required, locale, timezone)
            VALUES (${p.tenantId}, ${b.email}, ${b.display_name}, ${hash}, 'active', ${b.must_change_password}, ${b.mfa_required}, ${b.locale ?? null}, ${b.timezone ?? null}) RETURNING id`.execute(tx)).rows[0]!.id;
          await writeAssignments(tx, p.tenantId, id, actorId(req), list);
          return loadUser(tx, id);
        });
        return reply.code(201).header('location', `/api/v1/users/${u.id}`).header('etag', etag(u.version)).send(u);
      } catch (e) {
        if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'A user with this email already exists.', { field: 'email' });
        throw e;
      }
    });

    api.get('/users/:id', { config: { permission: 'user:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const u = await d.db.tenant(p.tenantId, (tx) => loadUser(tx, (req.params as { id: string }).id));
      return reply.header('etag', etag(u.version)).send(u);
    });

    api.patch('/users/:id', {
      config: { permission: 'user:update' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
        display_name: { type: 'string', minLength: 1, maxLength: 200 }, status: { type: 'string', enum: ['active', 'disabled'] },
        locale: { type: ['string', 'null'], maxLength: 35 }, timezone: { type: ['string', 'null'], maxLength: 64 }, mfa_required: { type: 'boolean' } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as { display_name?: string; status?: 'active' | 'disabled'; locale?: string | null; timezone?: string | null; mfa_required?: boolean };
      if (id === p.id && b.status === 'disabled') throw new Problem('conflict', 'You cannot disable your own account.');
      await assertNotStronger(p, p.tenantId, id);
      const want = ifMatch(req);
      const u = await d.db.tenant(p.tenantId, async (tx) => {
        const cur = await loadUser(tx, id);
        if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The user is at version ${cur.version}.`);
        const set: string[] = [];
        const r = await sql`UPDATE iam.user SET
            display_name = coalesce(${b.display_name ?? null}, display_name),
            status = coalesce(${b.status ?? null}, status),
            locale = ${'locale' in b ? sql`${b.locale}` : sql`locale`},
            timezone = ${'timezone' in b ? sql`${b.timezone}` : sql`timezone`},
            mfa_required = coalesce(${b.mfa_required ?? null}::boolean, mfa_required),
            failed_login_count = CASE WHEN ${b.status ?? null} = 'active' THEN 0 ELSE failed_login_count END,
            locked_until = CASE WHEN ${b.status ?? null} = 'active' THEN NULL ELSE locked_until END
          WHERE id = ${id}`.execute(tx);
        void set; void r;
        if (b.status === 'disabled') (await d.auth.revokeAllSessions(tx, id, 'admin')).forEach((s) => d.authn.invalidateSession(s));
        const after = await loadUser(tx, id);
        note(req, { changes: diff(cur, after, ['display_name', 'status', 'locale', 'timezone', 'mfa_required']) });
        return after;
      });
      d.authn.invalidateUser(id);
      return reply.header('etag', etag(u.version)).send(u);
    });

    api.put('/users/:id/roles', {
      config: { permission: 'user:update' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, required: ['roles'], properties: { roles: { type: 'array', maxItems: 50, items: ASSIGNMENT } } } },
    }, async (req) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      if (id === p.id) throw new Problem('conflict', 'You cannot change your own roles. Ask another administrator.');
      await assertNotStronger(p, p.tenantId, id);
      const u = await d.db.tenant(p.tenantId, async (tx) => {
        const before = await loadUser(tx, id);
        const list = await resolveAssignments(tx, p, (req.body as { roles: AssignmentIn[] }).roles);
        await writeAssignments(tx, p.tenantId, id, actorId(req), list);
        await sql`UPDATE iam.user SET updated_at = now() WHERE id = ${id}`.execute(tx);
        const after = await loadUser(tx, id);
        note(req, { changes: diff(before, after, ['roles']) });
        return after;
      });
      d.authn.invalidateUser(id);
      return u;
    });

    api.post('/users/:id/reset-password', {
      config: { permission: 'user:reset_password' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password: { type: 'string', maxLength: 1024 } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      if (id === p.id) throw new Problem('conflict', 'Use /auth/password to change your own password.');
      await assertNotStronger(p, p.tenantId, id);
      const pw = (req.body as { password: string }).password;
      const email = await d.db.tenant(p.tenantId, async (tx) => String((await loadUser(tx, id)).email));
      assertPasswordOk(pw, { email });
      const hash = await d.hasher.hash(pw);
      await d.db.tenant(p.tenantId, async (tx) => {
        await sql`UPDATE iam.user SET password_hash = ${hash}, must_change_password = true, password_changed_at = now(), failed_login_count = 0, locked_until = NULL WHERE id = ${id}`.execute(tx);
        (await d.auth.revokeAllSessions(tx, id, 'admin')).forEach((s) => d.authn.invalidateSession(s));
      });
      d.authn.invalidateUser(id);
      return reply.code(204).send();
    });

    api.delete('/users/:id/sessions', { config: { permission: 'session:revoke' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      await assertNotStronger(p, p.tenantId, id);
      const ended = await d.db.tenant(p.tenantId, async (tx) => { await loadUser(tx, id); return d.auth.revokeAllSessions(tx, id, 'admin'); });
      ended.forEach((s) => d.authn.invalidateSession(s));
      return reply.code(204).send();
    });

    api.delete('/users/:id/mfa', { config: { permission: 'user:update' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      await assertNotStronger(p, p.tenantId, id);
      await d.db.tenant(p.tenantId, async (tx) => {
        await loadUser(tx, id);
        await sql`DELETE FROM iam.mfa_factor WHERE user_id = ${id}`.execute(tx);
        await sql`DELETE FROM iam.mfa_recovery_code WHERE user_id = ${id}`.execute(tx);
      });
      return reply.code(204).send();
    });

    // ---------------- Roles and permissions ----------------
    api.get('/permissions', { config: { permission: 'role:read' } }, async () =>
      ({ data: ALL_PERMISSIONS.map((k) => ({ key: k, description: PERMISSIONS[k] })), page: { has_more: false, next_cursor: null } }));

    const ROLE_SQL = sql`SELECT id, key, name, description, permissions, is_builtin, created_at, updated_at, version FROM iam.role`;
    api.get('/roles', { config: { permission: 'role:read' } }, async (req) => {
      const p = principalOf(req);
      const rows = await d.db.tenant(p.tenantId, async (tx) => (await sql`${ROLE_SQL} ORDER BY is_builtin DESC, key`.execute(tx)).rows);
      return { data: rows, page: { has_more: false, next_cursor: null } };
    });
    api.get('/roles/:id', { config: { permission: 'role:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      const r = await d.db.tenant(p.tenantId, async (tx) => (await sql`${ROLE_SQL} WHERE id = ${(req.params as { id: string }).id}`.execute(tx)).rows[0]);
      if (!r) throw new Problem('not_found', 'No such role.');
      return r;
    });

    const roleBody = (required: string[]) => ({ type: 'object', additionalProperties: false, required, minProperties: 1, properties: {
      key: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,62}$' }, name: { type: 'string', minLength: 1, maxLength: 100 }, description: { type: ['string', 'null'], maxLength: 500 },
      permissions: { type: 'array', maxItems: 200, uniqueItems: true, items: { type: 'string', maxLength: 64 } } } });
    const checkPerms = (p: Principal, perms: string[]) => {
      const bad = perms.filter((x) => !isPermission(x));
      if (bad.length) throw new Problem('validation_failed', `Unknown permissions: ${bad.join(', ')}.`, { errors: bad.map((b) => ({ path: '/permissions', code: 'unknown_permission', message: b })) });
      assertWithinOwn(p, perms, 'create or change a role');
    };

    api.post('/roles', { config: { permission: 'role:write' }, schema: { body: roleBody(['key', 'name', 'permissions']) } }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as { key: string; name: string; description?: string | null; permissions: string[] };
      checkPerms(p, b.permissions);
      try {
        const r = await d.db.tenant(p.tenantId, async (tx) => (await sql<{ id: string }>`INSERT INTO iam.role (tenant_id, key, name, description, permissions)
          VALUES (${p.tenantId}, ${b.key}, ${b.name}, ${b.description ?? null}, ${b.permissions}::text[]) RETURNING *`.execute(tx)).rows[0]!);
        return reply.code(201).header('location', `/api/v1/roles/${r.id}`).send(r);
      } catch (e) {
        if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'A role with this key already exists.', { field: 'key' });
        throw e;
      }
    });

    api.patch('/roles/:id', { config: { permission: 'role:write' }, schema: { params: idParams(), body: roleBody([]) } }, async (req) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as { name?: string; description?: string | null; permissions?: string[]; key?: string };
      if (b.key) throw new Problem('validation_failed', 'A role key cannot be changed.');
      const want = ifMatch(req);
      const r = await d.db.tenant(p.tenantId, async (tx) => {
        const cur = (await sql<{ is_builtin: boolean; version: number; permissions: string[] }>`SELECT is_builtin, version, permissions FROM iam.role WHERE id = ${id}`.execute(tx)).rows[0];
        if (!cur) throw new Problem('not_found', 'No such role.');
        if (cur.is_builtin) throw new Problem('conflict', 'Built-in roles cannot be changed. Create a custom role instead.');
        if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The role is at version ${cur.version}.`);
        assertWithinOwn(p, cur.permissions, 'change a role that has');
        if (b.permissions) checkPerms(p, b.permissions);
        const before = (await sql<Record<string, unknown>>`SELECT name, description, permissions FROM iam.role WHERE id = ${id}`.execute(tx)).rows[0]!;
        note(req, { changes: diff(before, { name: b.name ?? before.name, description: 'description' in b ? b.description : before.description, permissions: b.permissions ?? before.permissions }) });
        return (await sql`UPDATE iam.role SET name = coalesce(${b.name ?? null}, name),
            description = ${'description' in b ? sql`${b.description}` : sql`description`},
            permissions = coalesce(${b.permissions ?? null}::text[], permissions)
          WHERE id = ${id} AND version = ${cur.version} RETURNING id, key, name, description, permissions, is_builtin, created_at, updated_at, version`.execute(tx)).rows[0]
          ?? (() => { throw new Problem('version_mismatch', 'The role changed while you were editing it. Reload and retry.'); })();
      });
      d.authn.invalidateAll();
      return r;
    });

    api.delete('/roles/:id', { config: { permission: 'role:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      await d.db.tenant(p.tenantId, async (tx) => {
        const cur = (await sql<{ is_builtin: boolean; used: boolean; permissions: string[] }>`SELECT is_builtin, permissions, EXISTS (SELECT 1 FROM iam.role_assignment WHERE role_id = ${id}) AS used FROM iam.role WHERE id = ${id}`.execute(tx)).rows[0];
        if (!cur) throw new Problem('not_found', 'No such role.');
        if (cur.is_builtin) throw new Problem('conflict', 'Built-in roles cannot be deleted.');
        if (cur.used) throw new Problem('conflict', 'The role is still assigned to users. Remove those assignments first.');
        assertWithinOwn(p, cur.permissions, 'delete a role that has');
        await sql`DELETE FROM iam.role WHERE id = ${id}`.execute(tx);
      });
      return reply.code(204).send();
    });

    // ---------------- API keys (FR-IAM-007) ----------------
    const KEY_SQL = sql`SELECT id, name, prefix, scopes, allowed_cidrs::text[] AS allowed_cidrs, expires_at, last_used_at, created_by, created_at, revoked_at FROM iam.api_key`;
    api.get('/api-keys', {
      config: { permission: 'api_key:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, include_revoked: { type: 'boolean', default: false } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; include_revoked: boolean };
      const after = d.cursors.decode<{ id: string }>(q.cursor)?.id;
      const rows = await d.db.tenant(p.tenantId, async (tx) => (await sql<{ id: string }>`${KEY_SQL} WHERE true
        ${q.include_revoked ? sql`` : sql`AND revoked_at IS NULL`} ${after ? sql`AND id > ${after}` : sql``} ORDER BY id LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => d.cursors.encode({ id: l.id }));
    });

    api.post('/api-keys', {
      config: { permission: 'api_key:create' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'scopes'], properties: {
        name: { type: 'string', minLength: 1, maxLength: 100 }, scopes: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', pattern: '^[a-z_]+:[a-z_*]+$' } },
        allowed_cidrs: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 50 } }, expires_at: { type: 'string', format: 'date-time' }, environment: { type: 'string', enum: ['live', 'test'], default: 'live' } } } },
    }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      const b = req.body as { name: string; scopes: string[]; allowed_cidrs?: string[]; expires_at?: string; environment: 'live' | 'test' };
      const expanded = new Set<string>();
      for (const s of b.scopes) {
        const m = s.endsWith(':*') ? ALL_PERMISSIONS.filter((x) => x.startsWith(s.slice(0, -1))) : isPermission(s) ? [s] : [];
        if (!m.length) throw new Problem('validation_failed', `Unknown scope ${s}.`, { errors: [{ path: '/scopes', code: 'unknown_permission', message: s }] });
        m.forEach((x) => expanded.add(x));
      }
      assertWithinOwn(p, expanded, 'create an API key');
      if (b.expires_at && Date.parse(b.expires_at) <= Date.now()) throw new Problem('validation_failed', 'expires_at must be in the future.');
      const prefix = `fc_${b.environment}_${randomBytes(6).toString('hex').slice(0, 8)}`;
      const secret = randomBytes(32).toString('base64url');
      const row = await d.db.tenant(p.tenantId, async (tx) => {
        if (b.allowed_cidrs?.length) {
          try { await sql`SELECT ${b.allowed_cidrs}::cidr[]`.execute(tx); } catch { throw new Problem('validation_failed', 'allowed_cidrs must be CIDR blocks such as 203.0.113.0/24 or 2001:db8::/32.'); }
        }
        return (await sql<Record<string, unknown>>`INSERT INTO iam.api_key (tenant_id, name, prefix, secret_hash, scopes, allowed_cidrs, expires_at, created_by)
          VALUES (${p.tenantId}, ${b.name}, ${prefix}, ${createHash('sha256').update(secret).digest('hex')}, ${b.scopes}::text[],
                  ${b.allowed_cidrs?.length ? sql`${b.allowed_cidrs}::cidr[]` : sql`NULL`}, ${b.expires_at ?? null}, ${p.id})
          RETURNING id, name, prefix, scopes, allowed_cidrs::text[] AS allowed_cidrs, expires_at, last_used_at, created_by, created_at`.execute(tx)).rows[0]!;
      });
      note(req, { metadata: { name: b.name, prefix, scopes: b.scopes, allowed_cidrs: b.allowed_cidrs ?? null, expires_at: b.expires_at ?? null } });
      return reply.code(201).header('location', `/api/v1/api-keys/${row.id}`).send({ ...row, secret: `${prefix}_${secret}` });
    });

    api.delete('/api-keys/:id', { config: { permission: 'api_key:revoke' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const n = await d.db.tenant(p.tenantId, async (tx) => Number((await sql`UPDATE iam.api_key SET revoked_at = now() WHERE id = ${id} AND revoked_at IS NULL`.execute(tx)).numAffectedRows ?? 0));
      if (!n) throw new Problem('not_found', 'No such active API key.');
      d.authn.invalidateApiKey(id);
      return reply.code(204).send();
    });
  };
}
