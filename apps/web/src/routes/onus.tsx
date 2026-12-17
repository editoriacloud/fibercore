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
import { ago, dbm, onuState, signalLevel, SIGNAL } from '../lib/format.ts';
import type { Olt, Onu } from '../lib/types.ts';
import { Badge, Button, Confirm, ErrorBox, PageHead, toast } from '../components/ui.tsx';
import { useSession } from '../lib/session.tsx';
import { runPool, with429Retry, type BulkResult } from '../lib/bulk.ts';

const route = getRouteApi('/onus');

export interface OnuSearch { q?: string; oper_state?: string; signal_level?: string; olt_id?: string; admin_state?: string }

const VIEWS: { label: string; s: OnuSearch }[] = [
  { label: 'All', s: {} },
  { label: 'Offline / LOS', s: { oper_state: 'los,offline,dying_gasp,power_off' } },
  { label: 'Weak signal', s: { signal_level: 'warning,critical' } },
  { label: 'Online', s: { oper_state: 'online' } },
];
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

  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }), staleTime: 60_000 });
  const list = useInfiniteQuery({
    queryKey: ['onus', s],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<Page<Onu>>('/onus', { ...s, limit: 100, cursor: pageParam }, signal),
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
      <PageHead title="ONUs" sub={list.data ? `${rows.length}${more ? '+' : ''} shown` : undefined} />
      <div className="tabs" role="tablist" aria-label="Saved views">
        {VIEWS.map((vw) => <button key={vw.label} type="button" role="tab" aria-selected={same(s, vw.s)} onClick={() => set({ oper_state: vw.s.oper_state, signal_level: vw.s.signal_level })}>{vw.label}</button>)}
      </div>
      <section className="card" aria-label="ONU list">
        {picked.size > 0 && <BulkBar picked={picked} clear={() => setPicked(new Map())} />}
        <div className="toolbar" role="search">
          <label className="sr-only" htmlFor="onu-q">Filter by serial, customer reference or description</label>
          <input id="onu-q" className="input" type="search" placeholder="Serial, customer ref, description…" value={text} onChange={(e) => setText(e.target.value)} />
          <label className="sr-only" htmlFor="onu-olt">OLT</label>
          <select id="onu-olt" className="input" value={s.olt_id ?? ''} onChange={(e) => set({ olt_id: e.target.value || undefined })}>
            <option value="">All OLTs</option>
            {olts.data?.data.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <label className="sr-only" htmlFor="onu-st">Status</label>
          <select id="onu-st" className="input" value={s.oper_state ?? ''} onChange={(e) => set({ oper_state: e.target.value || undefined })}>
            <option value="">Any status</option>
            <option value="online">Online</option><option value="los">LOS</option><option value="offline">Offline</option>
            <option value="dying_gasp,power_off">Power off</option><option value="los,offline,dying_gasp,power_off">Any down</option><option value="unknown">Unknown</option>
          </select>
          <label className="sr-only" htmlFor="onu-sig">Signal</label>
          <select id="onu-sig" className="input" value={s.signal_level ?? ''} onChange={(e) => set({ signal_level: e.target.value || undefined })}>
            <option value="">Any signal</option>
            {Object.entries(SIGNAL).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}
            <option value="warning,critical">Weak or critical</option>
          </select>
          {(s.q || s.oper_state || s.signal_level || s.olt_id) && <button type="button" className="btn ghost sm" onClick={() => { setText(''); void nav({ to: '/onus', search: {}, replace: true }); }}>Clear filters</button>}
        </div>
        {list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : (
          <div role="table" aria-label="ONUs" aria-rowcount={more ? -1 : rows.length + 1} className={`vt onu-vt${list.isFetching && !list.isFetchingNextPage && list.data ? ' loading' : ''}`}>
            <div role="rowgroup"><div role="row" className="vt-head" aria-rowindex={1}>
              <div role="columnheader" className="c-chk"><input type="checkbox" aria-label={allPicked ? 'Clear the selection' : `Select all ${rows.length} loaded ONUs`} checked={allPicked}
                ref={(el) => { if (el) el.indeterminate = picked.size > 0 && !allPicked; }}
                onChange={() => setPicked(allPicked ? new Map() : new Map(rows.map((o) => [o.id, o])))} disabled={!rows.length} /></div>
              <div role="columnheader">Status</div><div role="columnheader">Customer</div><div role="columnheader">Serial</div>
              <div role="columnheader">OLT · PON:ID</div><div role="columnheader">Model</div><div role="columnheader">Rx power</div><div role="columnheader">Last change</div>
            </div></div>
            <div className="vt-body" ref={scroller} tabIndex={0} onKeyDown={onKey} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} aria-label="ONU rows; j and k move, Enter opens, x selects" role="rowgroup">
              {list.isPending ? <div role="row"><div role="cell" className="empty"><span role="status">Loading…</span></div></div> : rows.length === 0 ? (
                <div role="row"><div role="cell" className="empty">No ONUs match these filters.{(s.q || s.oper_state || s.signal_level || s.olt_id) ? ' Clear a filter to see more.' : ' Add an OLT and run a sync to import its ONUs.'}</div></div>
              ) : (
                <div className="vt-spacer" style={{ height: v.getTotalSize() }}>
                  {items.map((it) => {
                    const o = rows[it.index];
                    if (!o) return <div key="more" role="row" className="vt-row" style={{ transform: `translateY(${it.start}px)` }}><div role="cell" className="muted">Loading more…</div></div>;
                    const st = onuState(o.admin_state !== 'enabled' ? 'disabled' : o.oper_state);
                    const sig = SIGNAL[signalLevel(o.latest?.onu_rx_dbm, o.latest?.signal_level)]!;
                    return (
                      <div key={o.id} role="row" aria-rowindex={it.index + 2} className={`vt-row${focused && it.index === cursor ? ' sel' : ''}${picked.has(o.id) ? ' picked' : ''}`} style={{ transform: `translateY(${it.start}px)`, height: it.size }}
                        onClick={() => open(o)}>
                        <div role="cell" className="c-chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" tabIndex={-1} checked={picked.has(o.id)} onChange={() => toggle(o)}
                          aria-label={`Select ${o.external_ref ?? o.serial_number ?? 'ONU'}`} /></div>
                        <div role="cell" className="c-st"><Badge level={st.level} label={st.label} /></div>
                        <div role="cell" className="c-name"><Link to="/onus/$onuId" params={{ onuId: o.id }} onClick={(e) => e.stopPropagation()}>{o.external_ref ?? o.description ?? o.serial_number ?? o.id.slice(0, 8)}</Link>{o.external_ref && o.description ? <div className="sub">{o.description}</div> : null}</div>
                        <div role="cell" className="c-sn mono">{o.serial_number ?? '—'}</div>
                        <div role="cell" className="c-loc">{o.olt_name} · {o.pon_port_name}:{o.onu_index}</div>
                        <div role="cell" className="c-model">{o.model ?? o.equipment_id ?? '—'}</div>
                        <div role="cell" className="c-rx"><Badge level={sig.level} label={o.latest?.onu_rx_dbm != null ? dbm(o.latest.onu_rx_dbm) : sig.label} plain /></div>
                        <div role="cell" className="c-when muted">{ago(o.oper_state_changed_at ?? o.updated_at)}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="vt-foot">{rows.length} loaded{more ? ', more load as you scroll' : ''}{list.isFetchingNextPage ? ' · loading…' : ''}</div>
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
