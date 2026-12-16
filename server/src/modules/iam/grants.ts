/**
 * Effective permissions of a principal, with scope (FR-IAM-006, P4 §4.3).
 * A grant is tenant-wide or limited to sets of sites and OLTs. Route guards
 * ask can(); list endpoints in later modules ask scope() and filter.
 */
import { isPermission, type Permission } from './permissions.ts';

export interface Grant { readonly tenant: boolean; readonly sites: ReadonlySet<string>; readonly olts: ReadonlySet<string> }
export type Scope = 'all' | { readonly sites: readonly string[]; readonly olts: readonly string[] };
export interface AssignmentRow { readonly permissions: readonly string[]; readonly scope_type: 'tenant' | 'site' | 'olt'; readonly scope_id: string | null }
export interface GrantView { permission: Permission; scope_type: 'tenant' | 'site' | 'olt'; scope_ids?: string[] }

export class Grants {
  private readonly m: ReadonlyMap<Permission, Grant>;
  constructor(m: ReadonlyMap<Permission, Grant>) { this.m = m; }

  static empty() { return new Grants(new Map()); }

  static fromAssignments(rows: readonly AssignmentRow[]): Grants {
    const acc = new Map<Permission, { tenant: boolean; sites: Set<string>; olts: Set<string> }>();
    for (const r of rows) {
      for (const p of r.permissions) {
        if (!isPermission(p)) continue; // a permission removed from the catalogue grants nothing
        const g = acc.get(p) ?? { tenant: false, sites: new Set<string>(), olts: new Set<string>() };
        if (r.scope_type === 'tenant') g.tenant = true;
        else if (r.scope_type === 'site' && r.scope_id) g.sites.add(r.scope_id);
        else if (r.scope_type === 'olt' && r.scope_id) g.olts.add(r.scope_id);
        acc.set(p, g);
      }
    }
    return new Grants(acc);
  }

  /** Has the permission at any scope (route-level check). */
  can(p: Permission): boolean { return this.m.has(p); }
  canTenantWide(p: Permission): boolean { return this.m.get(p)?.tenant === true; }

  scope(p: Permission): Scope | null {
    const g = this.m.get(p);
    if (!g) return null;
    return g.tenant ? 'all' : { sites: [...g.sites], olts: [...g.olts] };
  }

  /** Permissions held tenant-wide (used to cap API-key scopes and role grants). */
  tenantWide(): Permission[] { return [...this.m].filter(([, g]) => g.tenant).map(([p]) => p); }
  permissions(): Permission[] { return [...this.m.keys()]; }

  /** Restrict to a list of permissions (API keys: key scopes ∩ creator's grants). Supports `resource:*`. */
  restrict(scopes: readonly string[]): Grants {
    const ok = (p: Permission) => scopes.some((s) => s === p || (s.endsWith(':*') && p.startsWith(s.slice(0, -1))));
    return new Grants(new Map([...this.m].filter(([p]) => ok(p))));
  }

  /** The `permissions` array of the Principal schema (P4 openapi). */
  view(): GrantView[] {
    const out: GrantView[] = [];
    for (const [p, g] of [...this.m].sort(([a], [b]) => a.localeCompare(b))) {
      if (g.tenant) { out.push({ permission: p, scope_type: 'tenant' }); continue; }
      if (g.sites.size) out.push({ permission: p, scope_type: 'site', scope_ids: [...g.sites] });
      if (g.olts.size) out.push({ permission: p, scope_type: 'olt', scope_ids: [...g.olts] });
    }
    return out;
  }
}

/** Who is calling. Attached to every authenticated request as req.principal. */
export interface Principal {
  readonly type: 'user' | 'api_key';
  readonly id: string;
  readonly tenantId: string;
  readonly sessionId: string | null;
  readonly grants: Grants;
  /** Authentication methods: pwd, mfa, key. */
  readonly amr: readonly string[];
  /** Set when the user may only finish MFA enrolment or change their password. */
  readonly restrict: 'mfa_enrolment' | 'password_change' | null;
}
