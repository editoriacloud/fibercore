/**
 * ONU list (FC-P6-001 §6.2): filters in the URL (D39), server-side filtering and
 * cursor paging (100 per page, next page prefetched while scrolling), and
 * virtualised rows: only the visible rows exist in the DOM. Rows can be
 * picked for bulk actions (FC-P9-002 §6, D119): one job per ONU.
 */
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, type Page } from '../lib/api.ts';
import { ago, dbm, num, onuState, signalLevel, SIGNAL } from '../lib/format.ts';
import type { Olt, Onu } from '../lib/types.ts';
import { Badge, Button, Confirm, Drawer, ErrorBox, PageHead, toast } from '../components/ui.tsx';
import { useSession } from '../lib/session.tsx';
import { runPool, with429Retry, type BulkResult } from '../lib/bulk.ts';
import { t, tk } from '../lib/i18n.ts';
import { colsParam, gridColumns, move, parseCols, searchFor, viewMatches, type ColumnDef, type SavedView } from '../lib/views.ts';

const route = getRouteApi('/onus');

export interface OnuSearch { q?: string; oper_state?: string; signal_level?: string; olt_id?: string; admin_state?: string; cols?: string }

/** Columns the ONU list can show (FC-P9-004 §5); the first six are the default. */
export const ONU_COLUMNS: ColumnDef[] = [
  { key: 'status', label: tk('Status'), width: '128px' },
  { key: 'customer', label: tk('Customer'), width: 'minmax(150px, 1.4fr)', always: true },
  { key: 'serial', label: tk('Serial'), width: '140px' },
  { key: 'location', label: tk('OLT · PON:ID'), width: 'minmax(170px, 1.3fr)' },
  { key: 'model', label: tk('Model'), width: '120px' },
  { key: 'rx', label: tk('Rx power'), width: '120px' },
  { key: 'changed', label: tk('Last change'), width: '110px' },
  { key: 'olt_rx', label: tk('OLT Rx'), width: '100px' },
  { key: 'distance', label: tk('Distance'), width: '96px' },
  { key: 'firmware', label: tk('Firmware'), width: '130px' },
  { key: 'provisioning', label: tk('Provisioning'), width: '120px' },
  { key: 'address', label: tk('Address'), width: 'minmax(140px, 1fr)' },
  { key: 'tags', label: tk('Tags'), width: 'minmax(110px, 1fr)' },
];
export const ONU_DEFAULT_COLS = ['status', 'customer', 'serial', 'location', 'model', 'rx', 'changed'];
const CELL_CLASS: Record<string, string> = { status: 'c-st', customer: 'c-name', serial: 'c-sn mono', location: 'c-loc', model: 'c-model', rx: 'c-rx', changed: 'c-when muted' };

function cell(key: string, o: Onu) {
  switch (key) {
    case 'status': { const st = onuState(o.admin_state !== 'enabled' ? 'disabled' : o.oper_state); return <Badge level={st.level} label={st.label} />; }
    case 'customer': return <><Link to="/onus/$onuId" params={{ onuId: o.id }} onClick={(e) => e.stopPropagation()}>{o.external_ref ?? o.description ?? o.serial_number ?? o.id.slice(0, 8)}</Link>{o.external_ref && o.description ? <div className="sub">{o.description}</div> : null}</>;
    case 'serial': return o.serial_number ?? '—';
    case 'location': return `${o.olt_name} · ${o.pon_port_name}:${o.onu_index}`;
    case 'model': return o.model ?? o.equipment_id ?? '—';
    case 'rx': { const sig = SIGNAL[signalLevel(o.latest?.onu_rx_dbm, o.latest?.signal_level)]!; return <Badge level={sig.level} label={o.latest?.onu_rx_dbm != null ? dbm(o.latest.onu_rx_dbm) : sig.label} plain />; }
    case 'changed': return ago(o.oper_state_changed_at ?? o.updated_at);
    case 'olt_rx': return dbm(o.latest?.olt_rx_dbm);
    case 'distance': return o.latest?.distance_m != null ? `${num(o.latest.distance_m)} m` : '—';
    case 'firmware': return o.firmware_version ?? '—';
    case 'provisioning': return o.provisioning_status.replace(/_/g, ' ');
    case 'address': return o.address ?? '—';
    case 'tags': return o.tags.length ? o.tags.join(', ') : '—';
    default: return null;
  }
}

const VIEWS: { label: string; s: OnuSearch }[] = [
  { label: tk('All'), s: {} },
  { label: tk('Offline / LOS'), s: { oper_state: 'los,offline,dying_gasp,power_off' } },
  { label: tk('Weak signal'), s: { signal_level: 'warning,critical' } },
  { label: tk('Online'), s: { oper_state: 'online' } },
];
/** The API filters: everything in the URL except the column choice. */
const filtersOf = ({ cols: _cols, ...f }: OnuSearch) => f;
const same = (a: OnuSearch, b: OnuSearch) => (a.oper_state ?? '') === (b.oper_state ?? '') && (a.signal_level ?? '') === (b.signal_level ?? '');

export function OnuList() {
  const s = route.useSearch();
  const nav = useNavigate();
  const [text, setText] = useState(s.q ?? '');
  useEffect(() => { setText(s.q ?? ''); }, [s.q]);
  useEffect(() => {
    const t = setTimeout(() => { const q = text.trim(); if ((q.length >= 2 ? q : undefined) !== s.q) void nav({ to: '/onus', search: { ...s, q: q.length >= 2 ? q : undefined }, replace: true }); }, 300);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: OnuSearch) => void nav({ to: '/onus', search: { ...s, ...patch }, replace: true });

  const cols = parseCols(s.cols, ONU_COLUMNS, ONU_DEFAULT_COLS);
  const grid = { '--cols': gridColumns(cols, ONU_COLUMNS, ['36px']) } as React.CSSProperties;
  const [colsOpen, setColsOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const { me } = useSession();
  const views = useQuery({ queryKey: ['views', 'onus'], enabled: me?.type === 'user', queryFn: () => api.get<Page<SavedView>>('/auth/views', { page: 'onus' }), staleTime: 60_000 });
  const activeView = views.data?.data.find((v) => viewMatches(s, v, ONU_DEFAULT_COLS));
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }), staleTime: 60_000 });
  const list = useInfiniteQuery({
    queryKey: ['onus', filtersOf(s)],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<Page<Onu>>('/onus', { ...filtersOf(s), limit: 100, cursor: pageParam }, signal),
    getNextPageParam: (p) => (p.page.has_more ? p.page.next_cursor : null),
    placeholderData: (prev) => prev,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const more = !!list.hasNextPage;

  const scroller = useRef<HTMLDivElement>(null);
  const rowH = matchMedia('(max-width: 900px)').matches ? 76 : 44;
  const v = useVirtualizer({ count: rows.length + (more ? 1 : 0), getScrollElement: () => scroller.current, estimateSize: () => rowH, overscan: 10 });
  const items = v.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? 0;
  useEffect(() => { if (more && !list.isFetchingNextPage && lastIndex >= rows.length - 30) void list.fetchNextPage(); }, [lastIndex, more, rows.length, list]);

  const [picked, setPicked] = useState<Map<string, Onu>>(new Map());
  const toggle = (o: Onu) => setPicked((m) => { const n = new Map(m); if (n.has(o.id)) n.delete(o.id); else n.set(o.id, o); return n; });
  const allPicked = rows.length > 0 && rows.every((o) => picked.has(o.id));
  const [cursor, setCursor] = useState(0);
  const [focused, setFocused] = useState(false);
  const open = (o: Onu) => void nav({ to: '/onus/$onuId', params: { onuId: o.id } });
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); const n = Math.min(rows.length - 1, cursor + 1); setCursor(n); v.scrollToIndex(n); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); const n = Math.max(0, cursor - 1); setCursor(n); v.scrollToIndex(n); }
    else if (e.key === 'Enter' && rows[cursor]) open(rows[cursor]!);
    else if ((e.key === 'x' || e.key === ' ') && rows[cursor]) { e.preventDefault(); toggle(rows[cursor]!); }
  };

  return (
    <>
      <PageHead title={t('ONUs')} sub={list.data ? t('{n} shown', { n: `${rows.length}${more ? '+' : ''}` }) : undefined}
        actions={<>
          <Button onClick={() => setColsOpen(true)}>{t('Columns')}</Button>
          {me?.type === 'user' && <Button onClick={() => setSaveOpen(true)}>{activeView?.mine ? t('Edit view') : t('Save view')}</Button>}
        </>} />
      <div className="tabs" role="tablist" aria-label={t('Saved views')}>
        {VIEWS.map((vw) => <button key={vw.label} type="button" role="tab" aria-selected={!activeView && same(s, vw.s)} onClick={() => set({ oper_state: vw.s.oper_state, signal_level: vw.s.signal_level })}>{t(vw.label)}</button>)}
        {views.data?.data.map((v) => <button key={v.id} type="button" role="tab" aria-selected={activeView?.id === v.id} title={v.mine ? undefined : t('Shared by {name}', { name: v.owner_name ?? '' })}
          onClick={() => void nav({ to: '/onus', search: searchFor(v, ONU_DEFAULT_COLS), replace: true })}>{v.name}{v.shared && <span className="n" aria-label={v.mine ? t('shared') : t('shared with you')}>{v.mine ? '⇄' : '↓'}</span>}</button>)}
      </div>
      {colsOpen && <ColumnsDrawer cols={cols} onChange={(c) => set({ cols: colsParam(c, ONU_DEFAULT_COLS) })} onClose={() => setColsOpen(false)} />}
      {saveOpen && <SaveView search={s} cols={cols} active={activeView?.mine ? activeView : undefined} onClose={() => setSaveOpen(false)} />}

      <section className="card" aria-label="ONU list">
        {picked.size > 0 && <BulkBar picked={picked} clear={() => setPicked(new Map())} />}
        <div className="toolbar" role="search">
          <label className="sr-only" htmlFor="onu-q">{t('Filter by serial, customer reference or description')}</label>
          <input id="onu-q" className="input" type="search" placeholder={t('Serial, customer ref, description…')} value={text} onChange={(e) => setText(e.target.value)} />
          <label className="sr-only" htmlFor="onu-olt">OLT</label>
          <select id="onu-olt" className="input" value={s.olt_id ?? ''} onChange={(e) => set({ olt_id: e.target.value || undefined })}>
            <option value="">{t('All OLTs')}</option>
            {olts.data?.data.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <label className="sr-only" htmlFor="onu-st">{t('Status')}</label>
          <select id="onu-st" className="input" value={s.oper_state ?? ''} onChange={(e) => set({ oper_state: e.target.value || undefined })}>
            <option value="">{t('Any status')}</option>
            <option value="online">{t('Online')}</option><option value="los">LOS</option><option value="offline">{t('Offline')}</option>
            <option value="dying_gasp,power_off">{t('Power off')}</option><option value="los,offline,dying_gasp,power_off">{t('Any down')}</option><option value="unknown">{t('Unknown')}</option>
          </select>
          <label className="sr-only" htmlFor="onu-sig">{t('Signal')}</label>
          <select id="onu-sig" className="input" value={s.signal_level ?? ''} onChange={(e) => set({ signal_level: e.target.value || undefined })}>
            <option value="">{t('Any signal')}</option>
            {Object.entries(SIGNAL).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}
            <option value="warning,critical">{t('Weak or critical')}</option>
          </select>
          {(s.q || s.oper_state || s.signal_level || s.olt_id) && <button type="button" className="btn ghost sm" onClick={() => { setText(''); void nav({ to: '/onus', search: { cols: s.cols }, replace: true }); }}>{t('Clear filters')}</button>}
        </div>
        {list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : (
          <div role="table" aria-label={t('ONUs')} style={grid} aria-rowcount={more ? -1 : rows.length + 1} className={`vt onu-vt${list.isFetching && !list.isFetchingNextPage && list.data ? ' loading' : ''}`}>
            <div role="rowgroup"><div role="row" className="vt-head" aria-rowindex={1}>
              <div role="columnheader" className="c-chk"><input type="checkbox" aria-label={allPicked ? 'Clear the selection' : `Select all ${rows.length} loaded ONUs`} checked={allPicked}
                ref={(el) => { if (el) el.indeterminate = picked.size > 0 && !allPicked; }}
                onChange={() => setPicked(allPicked ? new Map() : new Map(rows.map((o) => [o.id, o])))} disabled={!rows.length} /></div>
              {cols.map((k) => <div key={k} role="columnheader">{t(ONU_COLUMNS.find((c) => c.key === k)!.label)}</div>)}
            </div></div>
            <div className="vt-body" ref={scroller} tabIndex={0} onKeyDown={onKey} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} aria-label={t('ONU rows; j and k move, Enter opens, x selects')} role="rowgroup">
              {list.isPending ? <div role="row"><div role="cell" className="empty"><span role="status">{t('Loading…')}</span></div></div> : rows.length === 0 ? (
                <div role="row"><div role="cell" className="empty">{t('No ONUs match these filters.')} {(s.q || s.oper_state || s.signal_level || s.olt_id) ? t('Clear a filter to see more.') : t('Add an OLT and run a sync to import its ONUs.')}</div></div>
              ) : (
                <div className="vt-spacer" style={{ height: v.getTotalSize() }}>
                  {items.map((it) => {
                    const o = rows[it.index];
                    if (!o) return <div key="more" role="row" className="vt-row" style={{ transform: `translateY(${it.start}px)` }}><div role="cell" className="muted">{t('Loading more…')}</div></div>;
                    return (
                      <div key={o.id} role="row" aria-rowindex={it.index + 2} className={`vt-row${focused && it.index === cursor ? ' sel' : ''}${picked.has(o.id) ? ' picked' : ''}`} style={{ transform: `translateY(${it.start}px)`, height: it.size }}
                        onClick={() => open(o)}>
                        <div role="cell" className="c-chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" tabIndex={-1} checked={picked.has(o.id)} onChange={() => toggle(o)}
                          aria-label={`Select ${o.external_ref ?? o.serial_number ?? 'ONU'}`} /></div>
                        {cols.map((k) => <div key={k} role="cell" className={CELL_CLASS[k] ?? 'c-opt'}>{cell(k, o)}</div>)}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="vt-foot">{t('{n} loaded', { n: rows.length })}{more ? ` · ${t('more load as you scroll')}` : ''}{list.isFetchingNextPage ? ` · ${t('Loading…')}` : ''}</div>
          </div>
        )}
      </section>
    </>
  );
}

type BulkAction = { key: string; label: string; perm: string; path: string; danger?: boolean; applies: (o: Onu) => boolean; why: string };
const BULK: BulkAction[] = [
  { key: 'reboot', label: 'Reboot', perm: 'onu:reboot', path: 'reboot', applies: (o) => o.provisioning_status === 'provisioned', why: 'not provisioned' },
  { key: 'disable', label: 'Disable', perm: 'onu:suspend', path: 'disable', danger: true, applies: (o) => o.provisioning_status === 'provisioned' && o.admin_state === 'enabled', why: 'already disabled or not provisioned' },
  { key: 'enable', label: 'Enable', perm: 'onu:suspend', path: 'enable', applies: (o) => o.provisioning_status === 'provisioned' && o.admin_state !== 'enabled', why: 'already enabled or not provisioned' },
];
/** Above this many ONUs the confirm asks the operator to type the count (D119). */
const TYPE_ABOVE = 50;

/** Bulk bar: one job per ONU, four requests at a time; the result lists every failure with its reason. */
function BulkBar({ picked, clear }: { picked: Map<string, Onu>; clear: () => void }) {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const [pending, setPending] = useState<BulkAction | null>(null);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ label: string; skipped: number; res: BulkResult<Onu>[] } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const all = [...picked.values()];
  const targets = (a: BulkAction) => all.filter(a.applies);
  const run = async (a: BulkAction) => {
    const t = targets(a);
    abort.current = new AbortController();
    setResult(null); setProgress({ label: a.label, done: 0, total: t.length });
    const res = await runPool(t, 4, (o) => with429Retry(() => api.post(`/onus/${o.id}/${a.path}`)), (done, total) => setProgress({ label: a.label, done, total }), abort.current.signal);
    setProgress(null);
    setResult({ label: a.label, skipped: all.length - t.length, res });
    const ok = res.filter((r) => r.ok).length;
    toast(ok === res.length ? 'good' : 'warning', `${a.label}: ${ok} of ${res.length} queued.`, <Link to="/jobs">Open jobs</Link>);
    void qc.invalidateQueries({ queryKey: ['onus'] });
    if (ok === res.length) clear();
  };
  const failed = result?.res.filter((r) => !r.ok) ?? [];
  return (
    <div className="bulk-bar" role="region" aria-label="Bulk actions">
      <strong>{picked.size} selected</strong>
      {progress ? <>
        <progress max={progress.total} value={progress.done} aria-label={`${progress.label} progress`} />
        <span aria-live="polite">{progress.label}: {progress.done} of {progress.total}</span>
        <Button size="sm" onClick={() => abort.current?.abort()}>Stop</Button>
      </> : <>
        {BULK.filter((a) => canAny(a.perm)).map((a) => { const n = targets(a).length; return (
          <Button key={a.key} size="sm" kind={a.danger ? 'danger' : undefined} reason={n ? null : `None of the selected ONUs can be changed this way (${a.why}).`}
            onClick={() => setPending(a)}>{a.label}{n !== picked.size && n ? ` (${n})` : ''}</Button>); })}
        <Button size="sm" kind="ghost" onClick={() => { clear(); setResult(null); }}>Clear selection</Button>
      </>}
      {result && <span aria-live="polite" className={failed.length ? '' : 'ok-line'}>
        {result.label}: {result.res.length - failed.length} queued{result.skipped ? `, ${result.skipped} skipped` : ''}{failed.length ? `, ${failed.length} failed` : ''}.
        {failed.length > 0 && <details><summary>Show failures</summary><ul className="warn-list">{failed.map((f) => <li key={f.item.id}><span className="mono">{f.item.serial_number ?? f.item.id}</span>: {f.error}</li>)}</ul></details>}
      </span>}
      <Confirm open={!!pending} title={pending ? `${pending.label} ${targets(pending).length} ONUs?` : ''} action={pending?.label ?? ''} danger={pending?.key !== 'enable'}
        body={pending && <>
          {pending.key === 'reboot' ? 'Each customer loses service for about a minute.' : pending.key === 'disable' ? 'Each customer loses service until the ONU is enabled again.' : 'Service is restored on each ONU.'}
          {' '}One job is queued per ONU, four at a time.{all.length - targets(pending).length ? ` ${all.length - targets(pending).length} selected ONUs are skipped (${pending.why}).` : ''}
        </>}
        typeToConfirm={pending && targets(pending).length > TYPE_ABOVE ? String(targets(pending).length) : undefined}
        onConfirm={() => { const a = pending!; setPending(null); void run(a); }} onClose={() => setPending(null)} />
    </div>
  );
}

/** Choose and order the visible columns; the choice lives in the URL and in saved views. */
function ColumnsDrawer({ cols, onChange, onClose }: { cols: string[]; onChange: (c: string[]) => void; onClose: () => void }) {
  const hidden = ONU_COLUMNS.filter((c) => !cols.includes(c.key));
  const label = (k: string) => t(ONU_COLUMNS.find((c) => c.key === k)!.label);
  return (
    <Drawer open title={t('Columns')} onClose={onClose} footer={<><Button onClick={() => onChange(ONU_DEFAULT_COLS)}>{t('Reset to default')}</Button><Button kind="primary" onClick={onClose}>{t('Done')}</Button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{t('Shown, in order. Narrow screens show the main columns only.')}</p>
      <ol className="col-list">
        {cols.map((k, i) => {
          const always = ONU_COLUMNS.find((c) => c.key === k)?.always;
          return (
            <li key={k}>
              <span>{label(k)}</span>
              <button type="button" className="btn sm ghost" disabled={i === 0} onClick={() => onChange(move(cols, i, i - 1))} aria-label={t('Move {name} up', { name: label(k) })}>↑</button>
              <button type="button" className="btn sm ghost" disabled={i === cols.length - 1} onClick={() => onChange(move(cols, i, i + 1))} aria-label={t('Move {name} down', { name: label(k) })}>↓</button>
              <button type="button" className="btn sm ghost" disabled={!!always} onClick={() => onChange(cols.filter((x) => x !== k))} aria-label={t('Hide {name}', { name: label(k) })}>{t('Hide')}</button>
            </li>
          );
        })}
      </ol>
      {hidden.length > 0 && <>
        <h3 className="drawer-h">{t('Hidden')}</h3>
        <ul className="col-list">
          {hidden.map((c) => <li key={c.key}><span>{t(c.label)}</span><button type="button" className="btn sm" onClick={() => onChange([...cols, c.key])} aria-label={t('Show {name}', { name: t(c.label) })}>{t('Show')}</button></li>)}
        </ul>
      </>}
    </Drawer>
  );
}

/** Save the current filters and columns under a name (stored on the server for this user), optionally shared with everyone in the organisation. */
function SaveView({ search, cols, active, onClose }: { search: OnuSearch; cols: string[]; active?: SavedView; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(active?.name ?? '');
  const [shared, setShared] = useState(active?.shared ?? false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [del, setDel] = useState(false);
  const query = Object.fromEntries(Object.entries(filtersOf(search)).filter(([, v]) => v));
  const columns = cols.join(',') === ONU_DEFAULT_COLS.join(',') ? null : cols;
  const done = (msg: string) => { void qc.invalidateQueries({ queryKey: ['views', 'onus'] }); toast('good', msg); onClose(); };
  const save = async (asNew: boolean) => {
    setBusy(true); setErr(null);
    try {
      if (active && !asNew) await api.patch(`/auth/views/${active.id}`, { name: name.trim(), query, columns, shared });
      else await api.post('/auth/views', { page: 'onus', name: name.trim(), query, columns, shared });
      done(t('View “{name}” saved.', { name: name.trim() }));
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={active ? t('Edit view “{name}”', { name: active.name }) : t('Save view')} onClose={onClose}
      footer={<>
        {active && <Button kind="danger" onClick={() => setDel(true)}>{t('Delete')}</Button>}
        <Button onClick={onClose}>{t('Cancel')}</Button>
        {active && <Button onClick={() => void save(true)} busy={busy} reason={name.trim() && name.trim() !== active.name ? null : t('Give the copy a different name.')}>{t('Save as new')}</Button>}
        <Button kind="primary" type="submit" form="view-form" busy={busy}>{t('Save')}</Button>
      </>}>
      <form id="view-form" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        {err != null && <ErrorBox error={err} />}
        <div className="field"><label htmlFor="v-name">{t('Name')}</label>
          <input id="v-name" className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Weak signal on Harbour')} /></div>
        <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> {t('Share with everyone in the organisation (they can use it, not change it)')}</label>
        <p className="muted">{t('Saves the current filters and columns: {what}.', { what: Object.keys(query).length ? Object.entries(query).map(([k, v]) => `${k}=${String(v)}`).join(', ') : t('no filters') })}</p>
      </form>
      <Confirm open={del} title={t('Delete view “{name}”?', { name: active?.name ?? '' })} action={t('Delete')} danger
        body={active?.shared ? t('Others who use this shared view lose it too.') : undefined}
        onConfirm={async () => { await api.del(`/auth/views/${active!.id}`); done(t('View deleted.')); }} onClose={() => setDel(false)} />
    </Drawer>
  );
}
