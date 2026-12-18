/**
 * The permission catalogue (FR-IAM-005, P4 §4.3). Code is the source of
 * truth: a permission is `resource:action`, every route declares exactly one
 * (or `public` / `authenticated`), and built-in roles are rebuilt from this
 * file at start-up, so upgrades extend them automatically.
 * Later modules add their permissions here as they land; the keys for the
 * whole MVP are fixed now so roles and API-key scopes are stable.
 */

export const PERMISSIONS = {
  // Tenant and access administration (this module)
  'tenant:read': 'View tenant settings',
  'tenant:update': 'Change tenant settings and branding',
  'user:read': 'List and view users',
  'user:create': 'Create users',
  'user:update': 'Change users, their roles and status',
  'user:reset_password': 'Set a new password for another user',
  'session:revoke': 'Sign out any user of the tenant',
  'role:read': 'View roles and the permission catalogue',
  'role:write': 'Create, change and delete custom roles',
  'api_key:read': 'List API keys',
  'api_key:create': 'Create API keys',
  'api_key:revoke': 'Revoke API keys',
  'sso:manage': 'Configure single sign-on (identity providers)',
  // Audit (module 3)
  'audit:read': 'Read the audit log',
  // Inventory (module 4)
  'site:read': 'View sites', 'site:write': 'Create and change sites',
  'olt:read': 'View OLTs, ports and capabilities', 'olt:write': 'Add and change OLTs and credentials', 'olt:delete': 'Remove OLTs',
  'olt:sync': 'Synchronise an OLT', 'olt:cli': 'Run raw CLI commands (audited, D32)', 'olt:backup': 'Back up and view OLT configuration',
  'config:restore': 'Restore OLT configuration',
  'onu:read': 'View ONUs and their status',
  'onu:provision': 'Provision and authorise ONUs', 'onu:update': 'Change ONU details and services', 'onu:delete': 'Delete ONUs',
  'onu:reboot': 'Reboot ONUs', 'onu:suspend': 'Enable, disable, suspend and resume ONUs', 'onu:factory_reset': 'Factory-reset ONUs',
  'onu:diagnose': 'Run live diagnostics on ONUs',
  'discovery:read': 'View unconfigured ONUs', 'discovery:authorize': 'Authorise or ignore discovered ONUs',
  'template:read': 'View service templates and profiles', 'template:write': 'Change service templates and profiles',
  // ODN (later module)
  'odn:read': 'View the fibre network map, ODF ports and splices', 'odn:write': 'Edit the fibre network map, ODF ports and splices',
  // Stock (Phase 10, D146: granted tenant-wide)
  'stock:read': 'View warehouses, technicians, stock items and movements', 'stock:write': 'Receive, move, install and scrap stock; manage warehouses and technicians',
  // Faults
  'alarm:read': 'View alarms and incidents', 'alarm:ack': 'Acknowledge alarms and incidents', 'alarm:clear': 'Clear alarms',
  // Jobs
  'job:read': 'View jobs', 'job:cancel': 'Cancel jobs',
  // Integrations
  'webhook:read': 'View webhooks and deliveries', 'webhook:write': 'Create and change webhooks',
  'report:read': 'View reports', 'report:write': 'Create report definitions',
  // Platform
  'platform:status': 'View platform status (nodes, queues, collectors)',
  'collector:manage': 'Register, re-key and revoke remote collectors',
  'driver:manage': 'Install and enable drivers (platform administrators)',
} as const;

export type Permission = keyof typeof PERMISSIONS;
/** Route-level markers: no credential needed, or any valid credential. */
export type RouteAccess = Permission | 'public' | 'authenticated';

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];
export const isPermission = (s: string): s is Permission => Object.hasOwn(PERMISSIONS, s);

const pick = (pred: (p: Permission) => boolean) => ALL_PERMISSIONS.filter(pred);
const reads = pick((p) => p.endsWith(':read') && p !== 'audit:read');
const PLATFORM_ONLY: readonly Permission[] = ['driver:manage'];

/** Built-in roles (SRS Appendix C). tenant_id NULL, is_builtin = true. */
export const BUILTIN_ROLES: readonly { key: string; name: string; description: string; permissions: readonly Permission[] }[] = [
  { key: 'platform_admin', name: 'Platform administrator', description: 'Everything, including platform-level operations.', permissions: ALL_PERMISSIONS },
  { key: 'tenant_admin', name: 'Tenant administrator', description: 'Everything within the tenant.', permissions: pick((p) => !PLATFORM_ONLY.includes(p)) },
  { key: 'network_engineer', name: 'Network engineer', description: 'OLTs, profiles, templates, configuration, ODN and the ONU lifecycle.', permissions: [
    ...reads, 'site:write', 'olt:write', 'olt:sync', 'olt:cli', 'olt:backup', 'config:restore',
    'onu:provision', 'onu:update', 'onu:delete', 'onu:reboot', 'onu:suspend', 'onu:factory_reset', 'onu:diagnose',
    'discovery:authorize', 'template:write', 'odn:write', 'stock:write', 'alarm:ack', 'alarm:clear', 'job:cancel'] },
  { key: 'noc_operator', name: 'NOC operator', description: 'Read everything; act on alarms and incidents; diagnostics; ONU reboot.', permissions: [
    ...reads, 'alarm:ack', 'alarm:clear', 'onu:diagnose', 'onu:reboot', 'olt:sync'] },
  { key: 'provisioning_agent', name: 'Provisioning agent', description: 'Discover, authorise and manage ONUs; read inventory.', permissions: [
    'site:read', 'olt:read', 'onu:read', 'template:read', 'job:read', 'alarm:read', 'discovery:read', 'discovery:authorize',
    'onu:provision', 'onu:update', 'onu:reboot', 'onu:suspend', 'onu:diagnose'] },
  { key: 'field_technician', name: 'Field technician', description: 'ONU read and authorise within scope; ODN edit.', permissions: [
    'site:read', 'olt:read', 'onu:read', 'onu:diagnose', 'onu:reboot', 'discovery:read', 'discovery:authorize', 'onu:provision',
    'template:read', 'odn:read', 'odn:write', 'stock:read', 'alarm:read', 'job:read'] },
  { key: 'storekeeper', name: 'Storekeeper', description: 'Warehouses, technicians and stock movements.', permissions: [
    'site:read', 'olt:read', 'onu:read', 'odn:read', 'stock:read', 'stock:write'] },
  { key: 'planner', name: 'Planner', description: 'ODN/GIS editing and reports.', permissions: [
    'site:read', 'olt:read', 'onu:read', 'odn:read', 'odn:write', 'stock:read', 'report:read', 'report:write', 'alarm:read'] },
  { key: 'auditor', name: 'Auditor', description: 'Read-only access plus the audit log.', permissions: [...reads, 'audit:read'] },
  { key: 'reseller', name: 'Reseller', description: 'ONU lifecycle within delegated resources.', permissions: [
    'onu:read', 'onu:provision', 'onu:update', 'onu:suspend', 'onu:reboot', 'onu:diagnose', 'discovery:read', 'discovery:authorize', 'template:read', 'job:read', 'alarm:read'] },
  { key: 'integration', name: 'Integration', description: 'Template for API keys: ONU lifecycle, read access and webhooks.', permissions: [
    ...reads, 'onu:provision', 'onu:update', 'onu:delete', 'onu:suspend', 'onu:reboot', 'discovery:authorize', 'webhook:write'] },
];
