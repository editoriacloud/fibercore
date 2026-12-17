/** Routes mirror the API paths; all view state lives in the URL (D39). */
import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Link, Outlet } from '@tanstack/react-router';
import { Shell } from './components/shell.tsx';
import { PageHead } from './components/ui.tsx';
import { Dashboard } from './routes/dashboard.tsx';
import { OnuList, type OnuSearch } from './routes/onus.tsx';
import { OnuDetail } from './routes/onu-detail.tsx';
import { Unconfigured } from './routes/unconfigured.tsx';
import { OltDetail, OltList } from './routes/olts.tsx';
import { Alarms } from './routes/alarms.tsx';
import { Jobs } from './routes/jobs.tsx';
import { OltWizard } from './routes/olt-wizard.tsx';
import { Templates } from './routes/templates.tsx';
import type { AuditSearch } from './lib/admin.ts';
import { pick } from './lib/search.ts';

const TITLES: Record<string, string> = { '/': 'Dashboard', '/onus': 'ONUs', '/olts': 'OLTs', '/unconfigured': 'Unconfigured ONUs', '/alarms': 'Alarms', '/jobs': 'Jobs', '/olts/new': 'Add OLT', '/templates': 'Service templates',
  '/admin/users': 'Users and roles', '/admin/api-keys': 'API keys', '/admin/webhooks': 'Webhooks', '/admin/audit': 'Audit log', '/settings/alarms': 'Alarm settings', '/account': 'My account' };

const root = createRootRoute({
  component: () => <Shell><Outlet /></Shell>,
  notFoundComponent: () => <><PageHead title="Page not found" /><p>There is nothing at this address. <Link to="/">Go to the dashboard</Link>.</p></>,
});
const r = <P extends string>(path: P, component: () => React.ReactNode) => createRoute({ getParentRoute: () => root, path, component });

const dashboard = r('/', Dashboard);
const onus = createRoute({ getParentRoute: () => root, path: '/onus', component: OnuList,
  validateSearch: (s: Record<string, unknown>): OnuSearch => pick(s, ['q', 'oper_state', 'signal_level', 'olt_id', 'admin_state'] as const) });
const onu = createRoute({ getParentRoute: () => root, path: '/onus/$onuId', component: OnuDetail,
  validateSearch: (s: Record<string, unknown>): { tab?: string } => pick(s, ['tab'] as const, 20) });
const unconfigured = r('/unconfigured', Unconfigured);
const olts = r('/olts', OltList);
const oltNew = r('/olts/new', OltWizard);
const olt = createRoute({ getParentRoute: () => root, path: '/olts/$oltId', component: OltDetail,
  validateSearch: (s: Record<string, unknown>): { tab?: string } => pick(s, ['tab'] as const, 20) });
const templates = createRoute({ getParentRoute: () => root, path: '/templates', component: Templates,
  validateSearch: (s: Record<string, unknown>): { tab?: string } => pick(s, ['tab'] as const, 20) });
const adminUsers = createRoute({ getParentRoute: () => root, path: '/admin/users', component: lazyRouteComponent(() => import('./routes/admin-users.tsx'), 'AdminUsers'),
  validateSearch: (s: Record<string, unknown>): { tab?: string } => pick(s, ['tab'] as const, 20) });
const adminKeys = createRoute({ getParentRoute: () => root, path: '/admin/api-keys', component: lazyRouteComponent(() => import('./routes/admin-keys.tsx'), 'AdminKeys') });
const adminWebhooks = createRoute({ getParentRoute: () => root, path: '/admin/webhooks', component: lazyRouteComponent(() => import('./routes/admin-webhooks.tsx'), 'AdminWebhooks'),
  validateSearch: (s: Record<string, unknown>): { id?: string } => pick(s, ['id'] as const, 40) });
const adminAudit = createRoute({ getParentRoute: () => root, path: '/admin/audit', component: lazyRouteComponent(() => import('./routes/admin-audit.tsx'), 'AdminAudit'),
  validateSearch: (s: Record<string, unknown>): AuditSearch => pick(s, ['action', 'outcome', 'actor_type', 'from', 'to'] as const, 100) });
const settingsAlarms = createRoute({ getParentRoute: () => root, path: '/settings/alarms', component: lazyRouteComponent(() => import('./routes/settings-alarms.tsx'), 'SettingsAlarms') });
const account = createRoute({ getParentRoute: () => root, path: '/account', component: lazyRouteComponent(() => import('./routes/account.tsx'), 'Account') });
const alarms = createRoute({ getParentRoute: () => root, path: '/alarms', component: Alarms,
  validateSearch: (s: Record<string, unknown>): { tab?: string; severity?: string } => pick(s, ['tab', 'severity'] as const, 40) });
const jobs = createRoute({ getParentRoute: () => root, path: '/jobs', component: Jobs,
  validateSearch: (s: Record<string, unknown>): { job?: string; status?: string } => pick(s, ['job', 'status'] as const, 40) });

export const router = createRouter({
  routeTree: root.addChildren([dashboard, onus, onu, unconfigured, olts, oltNew, olt, templates, alarms, jobs, adminUsers, adminKeys, adminWebhooks, adminAudit, settingsAlarms, account]),
  defaultPreload: 'intent',
  scrollRestoration: true,
});

router.subscribe('onResolved', ({ toLocation }) => {
  const base = '/' + (toLocation.pathname.split('/')[1] ?? '');
  document.title = `${TITLES[toLocation.pathname] ?? TITLES[base] ?? 'FiberCore'} · FiberCore`;
});

declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
}
