/**
 * Site and OLT scopes (FR-IAM-005). A grant may cover the tenant, some sites
 * (and every OLT in them) or some OLTs. Lists are filtered in SQL; a single
 * object outside the caller's scope answers 404, like another tenant's.
 */
import { sql, type RawBuilder } from 'kysely';
import { Problem } from '../../platform/errors.ts';
import type { Principal } from '../iam/grants.ts';
import type { Permission } from '../iam/permissions.ts';

const NONE = '00000000-0000-0000-0000-000000000000';

/** SQL condition on an OLT row (alias.id, alias.site_id). */
export function oltScope(p: Principal, perm: Permission, alias = 'o'): RawBuilder<unknown> {
  const s = p.grants.scope(perm);
  if (s === 'all') return sql`true`;
  if (!s) return sql`false`;
  const olts = s.olts.length ? s.olts : [NONE];
  const sites = s.sites.length ? s.sites : [NONE];
  return sql`(${sql.ref(`${alias}.id`)} = ANY(${olts}::uuid[]) OR ${sql.ref(`${alias}.site_id`)} = ANY(${sites}::uuid[]))`;
}

/** SQL condition on a site row: sites granted directly, or holding an OLT granted directly. */
export function siteScope(p: Principal, perm: Permission, alias = 's'): RawBuilder<unknown> {
  const s = p.grants.scope(perm);
  if (s === 'all') return sql`true`;
  if (!s) return sql`false`;
  return sql`(${sql.ref(`${alias}.id`)} = ANY(${s.sites.length ? s.sites : [NONE]}::uuid[])
    OR EXISTS (SELECT 1 FROM inv.olt so WHERE so.site_id = ${sql.ref(`${alias}.id`)} AND so.id = ANY(${s.olts.length ? s.olts : [NONE]}::uuid[])))`;
}

export function canOnOlt(p: Principal, perm: Permission, olt: { id: string; site_id: string | null }): boolean {
  const s = p.grants.scope(perm);
  if (s === 'all') return true;
  if (!s) return false;
  return s.olts.includes(olt.id) || (olt.site_id !== null && s.sites.includes(olt.site_id));
}

/** For creating something under a site: tenant-wide, or that site granted. */
export function assertOnSite(p: Principal, perm: Permission, siteId: string | null) {
  const s = p.grants.scope(perm);
  if (s === 'all') return;
  if (s && siteId && s.sites.includes(siteId)) return;
  throw new Problem('permission_denied', siteId ? `This needs the ${perm} permission for that site.` : `This needs the ${perm} permission for the whole tenant.`, { permission: perm });
}

export function assertTenantWide(p: Principal, perm: Permission) {
  if (!p.grants.canTenantWide(perm)) throw new Problem('permission_denied', `This needs the ${perm} permission for the whole tenant.`, { permission: perm });
}

export const isFkViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23503';
