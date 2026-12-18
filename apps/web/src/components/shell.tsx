/** Application shell (FC-P6-001 §4): sidebar grouped by intent, top bar with search, live status, theme, user. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { useLive } from '../lib/realtime.tsx';
import { initials, onuState } from '../lib/format.ts';
import type { SearchHit, UnauthorizedOnu } from '../lib/types.ts';
import { Icon, Shape, Toasts } from './ui.tsx';
import { t, tk } from '../lib/i18n.ts';

interface NavItem { to: string; label: string; icon: string; perm: string; count?: number; alert?: boolean }

function useCounts(enabled: { disc: boolean; alarm: boolean }) {
  const unconf = useQuery({ queryKey: ['unauthorized', 'count'], enabled: enabled.disc, refetchInterval: 60_000,
    queryFn: () => api.get<Page<UnauthorizedOnu>>('/discovery/unauthorized-onus', { limit: 100 }) });
  const alarms = useQuery({ queryKey: ['alarm-summary'], enabled: enabled.alarm, refetchInterval: 60_000,
    queryFn: () => api.get<{ active: Record<string, number>; open_incidents: number }>('/alarms/summary') });
  return {
    unconfigured: unconf.data ? unconf.data.data.length + (unconf.data.page.has_more ? 1 : 0) : undefined,
    urgent: alarms.data ? (alarms.data.active.critical ?? 0) + (alarms.data.active.major ?? 0) : undefined,
  };
}

export function Shell({ children }: { children: ReactNode }) {
  const { me, canAny, logout } = useSession();
  const live = useLive();
  const nav = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('fc.nav') === 'collapsed');
  const [navOpen, setNavOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [theme, setTheme] = useState<string | null>(() => localStorage.getItem('fc.theme'));
  const counts = useCounts({ disc: canAny('discovery:read'), alarm: canAny('alarm:read') });
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => { localStorage.setItem('fc.nav', collapsed ? 'collapsed' : 'open'); }, [collapsed]);
  useEffect(() => {
    if (theme) { document.documentElement.dataset.theme = theme; localStorage.setItem('fc.theme', theme); }
    else { delete document.documentElement.dataset.theme; localStorage.removeItem('fc.theme'); }
  }, [theme]);
  // Route change: close the phone drawer and move focus to main (§10).
  useEffect(() => { setNavOpen(false); mainRef.current?.focus({ preventScroll: true }); window.scrollTo(0, 0); }, [path]);

  // Keyboard (§8.5): Ctrl/⌘ K or / opens search; g then d/o/a/j/u/l navigates.
  useEffect(() => {
    let g = 0;
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); return; }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); setPalette(true); return; }
      if (e.key === 'g') { g = Date.now(); return; }
      if (Date.now() - g < 1200) {
        const to = { d: '/', o: '/onus', a: '/alarms', j: '/jobs', u: '/unconfigured', l: '/olts' }[e.key];
        if (to) { e.preventDefault(); g = 0; void nav({ to }); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [nav]);

  const groups: { label: string | null; items: NavItem[] }[] = [
    { label: null, items: [{ to: '/', label: tk('Dashboard'), icon: 'dashboard', perm: 'onu:read' }] },
    { label: tk('Network'), items: [
      { to: '/olts', label: tk('OLTs'), icon: 'olt', perm: 'olt:read' },
      { to: '/onus', label: tk('ONUs'), icon: 'onu', perm: 'onu:read' },
      { to: '/unconfigured', label: tk('Unconfigured'), icon: 'plus', perm: 'discovery:read', count: counts.unconfigured },
      { to: '/network', label: tk('Fibre network'), icon: 'tree', perm: 'odn:read' },
      { to: '/map', label: tk('Map'), icon: 'map', perm: 'onu:read' },
      { to: '/field', label: tk('Field'), icon: 'phone', perm: 'onu:read' },
      { to: '/stock', label: tk('Stock'), icon: 'box', perm: 'stock:read' },
    ] },
    { label: tk('Service'), items: [
      { to: '/templates', label: tk('Service templates'), icon: 'template', perm: 'template:read' },
    ] },
    { label: tk('Operations'), items: [
      { to: '/alarms', label: tk('Alarms'), icon: 'alarm', perm: 'alarm:read', count: counts.urgent, alert: true },
      { to: '/jobs', label: tk('Jobs'), icon: 'jobs', perm: 'job:read' },
    ] },
    { label: tk('Administration'), items: [
      { to: '/admin/users', label: tk('Users and roles'), icon: 'users', perm: 'user:read' },
      { to: '/admin/api-keys', label: tk('API keys'), icon: 'key', perm: 'api_key:read' },
      { to: '/admin/webhooks', label: tk('Webhooks'), icon: 'webhook', perm: 'webhook:read' },
      { to: '/admin/collectors', label: tk('Collectors'), icon: 'antenna', perm: 'platform:status' },
      { to: '/admin/sso', label: tk('Single sign-on'), icon: 'signin', perm: 'sso:manage' },
      { to: '/admin/audit', label: tk('Audit log'), icon: 'audit', perm: 'audit:read' },
      { to: '/settings/alarms', label: tk('Alarm settings'), icon: 'settings', perm: 'alarm:read' },
    ] },
  ];
  const isActive = (to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`));
  const liveLabel = { live: tk('Live'), connecting: tk('Connecting'), reconnecting: tk('Reconnecting'), paused: tk('Paused'), offline: tk('Offline') }[live.status];
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;

  return (
    <>
      <a className="skip" href="#main">{t('Skip to content')}</a>
      <div id="app-shell" className={`app${collapsed ? ' collapsed' : ''}${navOpen ? ' nav-open' : ''}`}>
        <aside className="sidebar" aria-label={t('Main')}>
          <div className="brand"><span className="brand-mark" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round"><path d="M5 17c3-8 11-8 14 0M8 17c2-4.5 6-4.5 8 0" /></svg></span><span>FiberCore</span></div>
          <nav className="nav" aria-label={t('Sections')}>
            {groups.map((g, gi) => {
              const items = g.items.filter((i) => canAny(i.perm));
              if (!items.length) return null;
              return (
                <div className="nav-group" key={gi}>
                  {g.label && <span>{t(g.label)}</span>}
                  {items.map((i) => (
                    <Link key={i.to} to={i.to} aria-current={isActive(i.to) ? 'page' : undefined} title={collapsed ? t(i.label) : undefined}>
                      <Icon name={i.icon} /><span>{t(i.label)}</span>
                      {i.count ? <em className={`count${i.alert ? ' alert' : ''}`} aria-label={i.alert ? t('{n} urgent', { n: i.count }) : t('{n} waiting', { n: i.count })}>{i.count > 99 ? '99+' : i.count}</em> : null}
                    </Link>
                  ))}
                </div>
              );
            })}
          </nav>
          <div className="sidebar-foot"><span>{me?.tenant.name}</span><a href="/api/docs/" target="_blank" rel="noopener">{t('API reference')}</a></div>
        </aside>
        <div className="main">
          <header className="topbar">
            <button type="button" className="icon-btn menu-btn" aria-label={t('Open navigation')} aria-expanded={navOpen} onClick={() => setNavOpen((v) => !v)}><Icon name="menu" /></button>
            <button type="button" className="icon-btn collapse-btn" aria-label={collapsed ? t('Expand navigation') : t('Collapse navigation')} aria-pressed={collapsed} onClick={() => setCollapsed((v) => !v)}><Icon name="menu" /></button>
            <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-keyshortcuts="Control+K /">
              <Icon name="search" size={16} /><span>{t('Search ONUs, OLTs, pages')}</span><kbd>Ctrl K</kbd>
            </button>
            <span className="spacer" />
            <button type="button" className={`live${live.status === 'live' ? '' : ' paused'}`} onClick={() => live.setPaused(!live.paused)}
              aria-pressed={live.paused} title={live.paused ? t('Resume live updates') : t('Pause live updates')}>
              <span className="live-dot" aria-hidden="true" /><span className="lbl">{t(liveLabel)}</span><span className="sr-only">{live.paused ? t(', press to resume') : t(', press to pause')}</span>
            </button>
            <button type="button" className="icon-btn" aria-label={dark ? t('Use light theme') : t('Use dark theme')} onClick={() => setTheme(dark ? 'light' : 'dark')}><Icon name={dark ? 'sun' : 'moon'} /></button>
            <Link to="/account" className="me-link" title={t('My account')}>
              <span className="tenant" aria-hidden="true">{me?.display_name}</span>
              <span className="sr-only">{t('{name}, my account', { name: me?.display_name ?? '' })}</span>
              <span className="avatar" aria-hidden="true">{initials(me?.display_name ?? '?')}</span>
            </Link>
            <button type="button" className="icon-btn" aria-label={t('Sign out')} title={t('Sign out')} onClick={() => void logout()}><Icon name="logout" /></button>
          </header>
          <main id="main" className="content" tabIndex={-1} ref={mainRef}>{children}</main>
        </div>
        {navOpen && <div className="scrim on nav-scrim" onClick={() => setNavOpen(false)} />}
      </div>
      {palette && <Palette onClose={() => setPalette(false)} />}
      <Toasts />
    </>
  );
}

const PAGES: { label: string; to: string; perm: string; search?: Record<string, string> }[] = [
  { label: tk('Dashboard'), to: '/', perm: 'onu:read' }, { label: tk('OLTs'), to: '/olts', perm: 'olt:read' }, { label: tk('ONUs'), to: '/onus', perm: 'onu:read' },
  { label: tk('Unconfigured ONUs'), to: '/unconfigured', perm: 'discovery:read' }, { label: tk('Alarms and incidents'), to: '/alarms', perm: 'alarm:read' }, { label: tk('Jobs'), to: '/jobs', perm: 'job:read' },
  { label: tk('Service templates'), to: '/templates', perm: 'template:read' }, { label: tk('Auto-authorization rules'), to: '/templates', search: { tab: 'rules' }, perm: 'onu:provision' }, { label: tk('Add OLT'), to: '/olts/new', perm: 'olt:write' },
  { label: tk('Users and roles'), to: '/admin/users', perm: 'user:read' }, { label: tk('Roles'), to: '/admin/users', search: { tab: 'roles' }, perm: 'role:read' },
  { label: tk('API keys'), to: '/admin/api-keys', perm: 'api_key:read' }, { label: tk('Webhooks'), to: '/admin/webhooks', perm: 'webhook:read' },
  { label: tk('Collectors'), to: '/admin/collectors', perm: 'platform:status' },
  { label: tk('Single sign-on'), to: '/admin/sso', perm: 'sso:manage' },
  { label: tk('Audit log'), to: '/admin/audit', perm: 'audit:read' }, { label: tk('Alarm settings and maintenance windows'), to: '/settings/alarms', perm: 'alarm:read' },
  { label: tk('My account, password and two-step sign-in'), to: '/account', perm: '' }, { label: tk('Language'), to: '/account', perm: '' },
  { label: tk('Fibre network: PON trees and splitters'), to: '/network', perm: 'odn:read' }, { label: tk('Fibre network mismatches'), to: '/network', search: { tab: 'mismatches' }, perm: 'odn:read' },
  { label: tk('Map'), to: '/map', perm: 'onu:read' }, { label: tk('Field view for technicians'), to: '/field', perm: 'onu:read' },
];

/** Command palette (§4.2): combobox + listbox, grouped results, keyboard navigation. */
function Palette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const nav = useNavigate();
  const { canAny } = useSession();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sel, setSel] = useState(0);
  const id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 150); return () => clearTimeout(t); }, [q]);
  const hits = useQuery({ queryKey: ['search', debounced], enabled: debounced.length >= 2, queryFn: ({ signal }) => api.get<{ data: SearchHit[] }>('/search', { q: debounced, limit: 12 }, signal), placeholderData: (p) => p });
  const pages = PAGES.filter((p) => (!p.perm || canAny(p.perm)) && (t(p.label).toLowerCase().includes(q.trim().toLowerCase()) || p.label.toLowerCase().includes(q.trim().toLowerCase())));
  const items: { key: string; group: string; label: string; sub?: string | null; status?: string | null; go: () => void }[] = [
    ...(debounced.length >= 2 ? hits.data?.data ?? [] : []).map((h) => ({
      key: `${h.type}:${h.id}`, group: h.type === 'onu' ? t('ONUs') : h.type === 'olt' ? t('OLTs') : t('Other'), label: h.label, sub: h.sublabel, status: h.type === 'onu' ? h.status : null,
      go: () => void (h.type === 'onu' ? nav({ to: '/onus/$onuId', params: { onuId: h.id } }) : h.type === 'olt' ? nav({ to: '/olts/$oltId', params: { oltId: h.id } }) : undefined),
    })),
    ...pages.map((p) => ({ key: `page:${p.to}:${p.label}`, group: t('Pages'), label: t(p.label), go: () => void nav({ to: p.to, search: (p as { search?: Record<string, string> }).search ?? {} }) })),
  ];
  useEffect(() => { setSel(0); }, [debounced, q]);
  const pick = (i: number) => { const it = items[i]; if (it) { onClose(); it.go(); } };
  let lastGroup = '';
  return (
    <dialog ref={ref} className="palette" aria-label={t('Search')} onClose={onClose} onCancel={onClose} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <input role="combobox" aria-expanded="true" aria-controls={`${id}-l`} aria-autocomplete="list" aria-activedescendant={items[sel] ? `${id}-${sel}` : undefined}
        aria-label={t('Search ONUs by serial, customer reference or name; OLTs by name; pages')} placeholder={t('Serial, customer reference, name, OLT…')} value={q} autoFocus
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
        }} />
      <ul role="listbox" id={`${id}-l`} aria-label={t('Results')}>
        {items.map((it, i) => {
          const head = it.group !== lastGroup ? (lastGroup = it.group) : null;
          const st = it.status ? onuState(it.status) : null;
          return [
            head && <li key={`g-${head}`} className="grp" role="presentation">{head}</li>,
            <li key={it.key} id={`${id}-${i}`} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => pick(i)}>
              {st && <Shape level={st.level} />}<span>{it.label}</span>{it.sub && <span className="muted">{it.sub}</span>}
              {st && <span className="muted" style={{ marginInlineStart: 'auto' }}>{st.label}</span>}
            </li>,
          ];
        })}
        {debounced.length >= 2 && hits.isSuccess && !hits.data.data.length && !pages.length && <li className="grp" role="presentation">{t('Nothing found for “{q}”.', { q: debounced })}</li>}
        {debounced.length < 2 && <li className="grp" role="presentation">{t('Type at least 2 characters to search ONUs and OLTs.')}</li>}
      </ul>
    </dialog>
  );
}
