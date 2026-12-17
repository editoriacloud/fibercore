/**
 * ONU list (FC-P6-001 §6.2): filters in the URL (D39), server-side filtering and
 * cursor paging (100 per page, next page prefetched while scrolling), and
 * virtualised rows: only the visible rows exist in the DOM.
 */
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, type Page } from '../lib/api.ts';
import { ago, dbm, onuState, signalLevel, SIGNAL } from '../lib/format.ts';
import type { Olt, Onu } from '../lib/types.ts';
import { Badge, ErrorBox, PageHead } from '../components/ui.tsx';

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

  const [cursor, setCursor] = useState(0);
  const [focused, setFocused] = useState(false);
  const open = (o: Onu) => void nav({ to: '/onus/$onuId', params: { onuId: o.id } });
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); const n = Math.min(rows.length - 1, cursor + 1); setCursor(n); v.scrollToIndex(n); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); const n = Math.max(0, cursor - 1); setCursor(n); v.scrollToIndex(n); }
    else if (e.key === 'Enter' && rows[cursor]) open(rows[cursor]!);
  };

  return (
    <>
      <PageHead title="ONUs" sub={list.data ? `${rows.length}${more ? '+' : ''} shown` : undefined} />
      <div className="tabs" role="tablist" aria-label="Saved views">
        {VIEWS.map((vw) => <button key={vw.label} type="button" role="tab" aria-selected={same(s, vw.s)} onClick={() => set({ oper_state: vw.s.oper_state, signal_level: vw.s.signal_level })}>{vw.label}</button>)}
      </div>
      <section className="card" aria-label="ONU list">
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
              <div role="columnheader">Status</div><div role="columnheader">Customer</div><div role="columnheader">Serial</div>
              <div role="columnheader">OLT · PON:ID</div><div role="columnheader">Model</div><div role="columnheader">Rx power</div><div role="columnheader">Last change</div>
            </div></div>
            <div className="vt-body" ref={scroller} tabIndex={0} onKeyDown={onKey} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} aria-label="ONU rows; j and k move, Enter opens" role="rowgroup">
              {list.isPending ? <div className="empty" role="status">Loading…</div> : rows.length === 0 ? (
                <div className="empty">No ONUs match these filters.{(s.q || s.oper_state || s.signal_level || s.olt_id) ? ' Clear a filter to see more.' : ' Add an OLT and run a sync to import its ONUs.'}</div>
              ) : (
                <div className="vt-spacer" style={{ height: v.getTotalSize() }}>
                  {items.map((it) => {
                    const o = rows[it.index];
                    if (!o) return <div key="more" role="row" className="vt-row" style={{ transform: `translateY(${it.start}px)` }}><div role="cell" className="muted">Loading more…</div></div>;
                    const st = onuState(o.admin_state !== 'enabled' ? 'disabled' : o.oper_state);
                    const sig = SIGNAL[signalLevel(o.latest?.onu_rx_dbm, o.latest?.signal_level)]!;
                    return (
                      <div key={o.id} role="row" aria-rowindex={it.index + 2} className={`vt-row${focused && it.index === cursor ? ' sel' : ''}`} style={{ transform: `translateY(${it.start}px)`, height: it.size }}
                        onClick={() => open(o)}>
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
