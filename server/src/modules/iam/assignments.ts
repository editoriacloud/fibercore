/**
 * Role assignments (FR-IAM-005/006): resolving and checking them, and writing
 * a user's full set. Used by the user administration routes and by single
 * sign-on, which sets roles from the identity provider's groups (D197).
 */
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import type { Principal } from './grants.ts';
import type { Permission } from './permissions.ts';

export const ASSIGNMENT = { type: 'object', additionalProperties: false, properties: {
  role_id: { type: 'string', format: 'uuid' }, role_key: { type: 'string', maxLength: 63 },
  scope_type: { type: 'string', enum: ['tenant', 'site', 'olt'], default: 'tenant' }, scope_id: { type: 'string', format: 'uuid' } } } as const;
export type AssignmentIn = { role_id?: string; role_key?: string; scope_type: 'tenant' | 'site' | 'olt'; scope_id?: string };

/** Throws unless every permission is held tenant-wide by the actor. */
export function assertWithinOwn(actor: Principal, perms: Iterable<string>, what: string) {
  const own = new Set(actor.grants.tenantWide());
  const extra = [...new Set(perms)].filter((p) => !own.has(p as Permission));
  if (extra.length) throw new Problem('grant_exceeds_own', `You cannot ${what} with permissions you do not hold: ${extra.sort().join(', ')}.`, { permissions: extra.sort() });
}

/** A checked assignment, with the role's permissions. */
export interface Resolved { role_id: string; scope_type: string; scope_id: string | null; permissions: string[] }

/** Resolve and check role assignments in the caller's tenant. */
export async function resolveAssignments(tx: Tx, actor: Principal, list: AssignmentIn[]): Promise<Resolved[]> {
  const out: Resolved[] = [];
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

export async function writeAssignments(tx: Tx, tenantId: string, userId: string, actorId: string | null, list: Resolved[]) {
  await sql`DELETE FROM iam.role_assignment WHERE user_id = ${userId}`.execute(tx);
  for (const a of list) await sql`INSERT INTO iam.role_assignment (tenant_id, user_id, role_id, scope_type, scope_id, created_by)
    VALUES (${tenantId}, ${userId}, ${a.role_id}, ${a.scope_type}, ${a.scope_id}, ${actorId}) ON CONFLICT DO NOTHING`.execute(tx);
}

