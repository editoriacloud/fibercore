/**
 * Realtime visibility (FC-P4-001 §10.4, FC-P8-008): a socket only receives
 * events its principal could read through the API. The event family names
 * the permission; scoped grants are checked against the event's OLT.
 */
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import type { CloudEvent } from '../../platform/outbox.ts';
import type { Principal } from './grants.ts';
import type { Permission } from './permissions.ts';

const FAMILY: Readonly<Record<string, Permission>> = {
  onu: 'onu:read', olt: 'olt:read', alarm: 'alarm:read', incident: 'alarm:read', job: 'job:read', configuration: 'olt:backup',
  site: 'site:read', odn: 'odn:read', webhook: 'webhook:read', template: 'template:read', credential_set: 'olt:read',
};

export function permissionFor(type: string): Permission | null { return FAMILY[type.split('.')[0]!] ?? null; }

export async function realtimeFilter(db: Database, p: Principal): Promise<(e: CloudEvent) => boolean> {
  const scoped = p.grants.permissions().some((x) => !p.grants.canTenantWide(x));
  const sites = new Map<string, string | null>();
  if (scoped) for (const r of await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; site_id: string | null }>`SELECT id, site_id FROM inv.olt`.execute(tx)).rows)) sites.set(r.id, r.site_id);
  return (e) => {
    if (e.type === 'fibercore.ping') return true;
    const perm = permissionFor(e.type);
    if (!perm) return p.grants.canTenantWide('tenant:read');
    if (p.grants.canTenantWide(perm)) return true;
    const s = p.grants.scope(perm);
    if (!s || s === 'all') return s === 'all';
    const d = (e.data ?? {}) as { olt_id?: unknown };
    const olt = typeof d.olt_id === 'string' ? d.olt_id : e.subject.startsWith('olts/') ? e.subject.slice(5) : null;
    if (!olt) return false;
    const site = sites.get(olt) ?? null;
    return s.olts.includes(olt) || (site !== null && s.sites.includes(site));
  };
}
