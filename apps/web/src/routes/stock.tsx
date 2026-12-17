/**
 * Stock (FC-P10-002 §5): items by place and status, receiving deliveries,
 * moving items along the ledger (transfer, issue, return, install, RMA,
 * scrap) with each item's history, warehouses, technicians, and the SFP
 * modules seen in OLT ports. Writes need stock:write granted tenant-wide.
 */
import { useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { dateTime, num } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import {
  ITEM_TYPE_LABEL, ITEM_TYPES, MOVEMENT_LABEL, movesFor, needs, parseSerials, STOCK_STATUS, whereIs,
  type Movement, type MovementType, type StockItem, type StockStatus, type Technician, type Warehouse,
} from '../lib/stock.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, KV, Loading, PageHead, toast } from '../components/ui.tsx';

const route = getRouteApi('/stock');
export interface StockSearch { tab?: string; q?: string; status?: string; item_type?: string; warehouse_id?: string; item?: string }

const useWarehouses = () => useQuery({ queryKey: ['stock', 'warehouses'], queryFn: () => api.get<Page<Warehouse>>('/warehouses', { limit: 500 }), staleTime: 30_000 });
const useTechnicians = () => useQuery({ queryKey: ['stock', 'technicians'], queryFn: () => api.get<Page<Technician>>('/technicians', { limit: 500 }), staleTime: 30_000 });
const statusBadge = (s: StockStatus) => <Badge level={STOCK_STATUS[s].level} label={STOCK_STATUS[s].label} plain />;
const typeLabel = (x: string) => t(ITEM_TYPE_LABEL[x] ?? x);

export function Stock() {
  const s = route.useSearch();
  const nav = useNavigate();
  const { canAny } = useSession();
  const set = (patch: StockSearch) => void nav({ to: '/stock', search: { ...s, ...patch }, replace: true });
  const tab = s.tab ?? 'items';
  const tabs: [string, string][] = [['items', t('Items')], ['movements', t('Movements')], ['warehouses', t('Warehouses')], ['technicians', t('Technicians')], ...(canAny('olt:read') ? [['sfp', t('SFP modules')] as [string, string]] : [])];
  return (
    <>
      <PageHead title={t('Stock')} sub={t('Spare ONUs, SFPs and materials: where each item is and how it got there')} />
      <div className="tabs" role="tablist" aria-label={t('Stock sections')}>
        {tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => set({ tab: k === 'items' ? undefined : k, item: undefined })}>{l}</button>)}
      </div>
      {tab === 'items' ? <Items s={s} set={set} /> : tab === 'movements' ? <Ledger /> : tab === 'warehouses' ? <Warehouses /> : tab === 'technicians' ? <Technicians /> : <SfpModules />}
    </>
  );
}

function Items({ s, set }: { s: StockSearch; set: (p: StockSearch) => void }) {
  const { canAny } = useSession();
  const write = canAny('stock:write');
  const wh = useWarehouses();
  const [q, setQ] = useState(s.q ?? '');
  const query = { q: s.q, status: s.status, item_type: s.item_type, warehouse_id: s.warehouse_id };
  const list = useInfiniteQuery({
    queryKey: ['stock', 'items', query], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<Page<StockItem>>('/stock-items', { ...query, limit: 100, cursor: pageParam }, signal),
    getNextPageParam: (p) => (p.page.has_more ? p.page.next_cursor : null),
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const [receiving, setReceiving] = useState(false);
  const [moving, setMoving] = useState<StockItem | null>(null);
  return (
    <>
      <form className="toolbar card" style={{ marginBottom: 16 }} role="search" onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() || undefined }); }}>
        <label className="sr-only" htmlFor="st-q">{t('Serial or SKU')}</label>
        <input id="st-q" className="input" type="search" placeholder={t('Serial or SKU')} value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => set({ q: q.trim() || undefined })} />
        <label className="sr-only" htmlFor="st-type">{t('Type')}</label>
        <select id="st-type" className="input" value={s.item_type ?? ''} onChange={(e) => set({ item_type: e.target.value || undefined })}>
          <option value="">{t('All types')}</option>{ITEM_TYPES.map((x) => <option key={x} value={x}>{typeLabel(x)}</option>)}
        </select>
        <label className="sr-only" htmlFor="st-status">{t('Status')}</label>
        <select id="st-status" className="input" value={s.status ?? ''} onChange={(e) => set({ status: e.target.value || undefined })}>
          <option value="">{t('Any status')}</option>{(Object.keys(STOCK_STATUS) as StockStatus[]).map((x) => <option key={x} value={x}>{t(STOCK_STATUS[x].label)}</option>)}
        </select>
        <label className="sr-only" htmlFor="st-wh">{t('Warehouse')}</label>
        <select id="st-wh" className="input" value={s.warehouse_id ?? ''} onChange={(e) => set({ warehouse_id: e.target.value || undefined })}>
          <option value="">{t('All warehouses')}</option>{wh.data?.data.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        {write && <span style={{ marginInlineStart: 'auto' }}><Button kind="primary" onClick={() => setReceiving(true)} reason={wh.data && !wh.data.data.length ? t('Add a warehouse first.') : null}>{t('Receive stock')}</Button></span>}
      </form>
      <Card title={t('Items')} body={false}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !rows.length ? (
          <div className="card-body"><Empty>{s.q || s.status || s.item_type || s.warehouse_id ? t('No items match these filters.') : t('No stock yet. Receive a delivery into a warehouse to start.')}</Empty></div>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Stock items')}>
            <table className="t">
              <thead><tr><th>{t('Item')}</th><th>{t('Serial')}</th><th className="r">{t('Quantity')}</th><th>{t('Status')}</th><th>{t('Where')}</th><th>{t('Changed')}</th><th><span className="sr-only">{t('Actions')}</span></th></tr></thead>
              <tbody>{rows.map((i) => (
                <tr key={i.id}>
                  <td><button type="button" className="linkish" onClick={() => set({ item: i.id })}>{i.sku}</button><div className="muted" style={{ fontSize: 12 }}>{typeLabel(i.item_type)}{i.onu_model ? ` · ${i.onu_model}` : ''}</div></td>
                  <td className="mono">{i.serial_number ?? <span className="muted">—</span>}</td>
                  <td className="r"><span className="num">{num(i.quantity)}</span></td>
                  <td>{statusBadge(i.status)}</td>
                  <td>{i.installed_on?.type === 'onu' ? <Link to="/onus/$onuId" params={{ onuId: i.installed_on.id }}>{whereIs(i)}</Link> : whereIs(i) || <span className="muted">—</span>}</td>
                  <td>{dateTime(i.updated_at)}</td>
                  <td className="r">{write && movesFor(i).length > 0 && <Button size="sm" onClick={() => setMoving(i)} aria-label={t('Move {name}', { name: i.serial_number ?? i.sku })}>{t('Move')}</Button>}</td>
                </tr>))}
              </tbody>
            </table>
            {list.hasNextPage && <div className="vt-foot"><Button size="sm" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('Load more')}</Button></div>}
          </div>
        )}
      </Card>
      {receiving && <ReceiveDrawer warehouses={wh.data?.data ?? []} defaultWarehouse={s.warehouse_id} onClose={() => setReceiving(false)} />}
      {moving && <MoveDrawer item={moving} onClose={() => setMoving(null)} />}
      {s.item && <ItemDrawer id={s.item} onMove={write ? setMoving : undefined} onClose={() => set({ item: undefined })} />}
    </>
  );
}

/** A delivery: one warehouse, one reference, lines of serialised items (scanned serials) or quantities. */
function ReceiveDrawer({ warehouses, defaultWarehouse, onClose }: { warehouses: Warehouse[]; defaultWarehouse?: string | undefined; onClose: () => void }) {
  const qc = useQueryClient();
  const [warehouse, setWarehouse] = useState(defaultWarehouse ?? warehouses[0]?.id ?? '');
  const [type, setType] = useState('onu');
  const [sku, setSku] = useState('');
  const [mode, setMode] = useState<'serial' | 'quantity'>('serial');
  const [serials, setSerials] = useState('');
  const [qty, setQty] = useState('1');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const parsed = parseSerials(serials);
  const reason = !warehouse ? t('Choose a warehouse.') : !sku.trim() ? t('Enter the SKU.') : mode === 'serial' && !parsed.serials.length ? t('Scan or type at least one serial number.')
    : mode === 'serial' && parsed.duplicates.length ? t('Listed twice: {list}', { list: parsed.duplicates.join(', ') }) : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const items = mode === 'serial' ? parsed.serials.map((sn) => ({ item_type: type, sku: sku.trim(), serial_number: sn })) : [{ item_type: type, sku: sku.trim(), quantity: Number(qty) }];
      const r = await api.post<{ data: Movement[] }>('/stock-movements', { type: 'receive', warehouse_id: warehouse, items, ...(reference.trim() ? { reference: reference.trim() } : {}) });
      toast('good', r.data.length === 1 ? t('1 item received.') : t('{n} items received.', { n: r.data.length }));
      void qc.invalidateQueries({ queryKey: ['stock'] });
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={t('Receive stock')} onClose={onClose} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button kind="primary" type="submit" form="rcv-form" busy={busy} reason={reason}>{t('Receive')}</Button></>}>
      <form id="rcv-form" onSubmit={submit}>
        <div className="form-grid">
          <div className="field"><label htmlFor="rcv-wh">{t('Warehouse')}</label>
            <select id="rcv-wh" className="input" value={warehouse} onChange={(e) => setWarehouse(e.target.value)} required>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
          <div className="field"><label htmlFor="rcv-ref">{t('Delivery note or PO')} <span className="muted">({t('optional')})</span></label>
            <input id="rcv-ref" className="input" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></div>
          <div className="field"><label htmlFor="rcv-type">{t('Type')}</label>
            <select id="rcv-type" className="input" value={type} onChange={(e) => { setType(e.target.value); setMode(['onu', 'sfp'].includes(e.target.value) ? 'serial' : 'quantity'); }}>
              {ITEM_TYPES.map((x) => <option key={x} value={x}>{typeLabel(x)}</option>)}</select></div>
          <div className="field"><label htmlFor="rcv-sku">{t('SKU')}</label>
            <input id="rcv-sku" className="input" required maxLength={64} value={sku} onChange={(e) => setSku(e.target.value)} placeholder={type === 'onu' ? 'HG8546M' : type === 'sfp' ? 'GPON-C+' : 'SC-APC'} /></div>
        </div>
        <fieldset className="plain"><legend>{t('Counted by')}</legend>
          <label className="check"><input type="radio" name="rcv-mode" checked={mode === 'serial'} onChange={() => setMode('serial')} /> {t('Serial number (one item each)')}</label>
          <label className="check"><input type="radio" name="rcv-mode" checked={mode === 'quantity'} onChange={() => setMode('quantity')} /> {t('Quantity')}</label>
        </fieldset>
        {mode === 'serial' ? (
          <div className="field"><label htmlFor="rcv-sn">{t('Serial numbers')}</label><span className="hint" id="rcv-sn-h">{t('One per line; a barcode scanner types them here.')}</span>
            <textarea id="rcv-sn" className="input mono" rows={8} aria-describedby="rcv-sn-h" value={serials} onChange={(e) => setSerials(e.target.value)} />
            <span className="hint">{parsed.serials.length === 1 ? t('1 item') : t('{n} items', { n: parsed.serials.length })}</span></div>
        ) : (
          <div className="field"><label htmlFor="rcv-qty">{t('Quantity')}</label><input id="rcv-qty" className="input" type="number" min={1} max={1000000} required value={qty} onChange={(e) => setQty(e.target.value)} /></div>
        )}
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

/** One movement of one item; only the movements its status allows are offered. */
function MoveDrawer({ item, onClose }: { item: StockItem; onClose: () => void }) {
  const qc = useQueryClient();
  const options = movesFor(item);
  const [type, setType] = useState<Exclude<MovementType, 'receive'>>(options[0]!);
  const wh = useWarehouses(), tech = useTechnicians();
  const [warehouse, setWarehouse] = useState('');
  const [technician, setTechnician] = useState('');
  const [qty, setQty] = useState(String(item.quantity));
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const n = needs(type);
  const warehouses = (wh.data?.data ?? []).filter((w) => type !== 'transfer' || w.id !== item.warehouse_id);
  const techs = (tech.data?.data ?? []).filter((x) => x.active);
  const whId = warehouse || warehouses[0]?.id || '';
  const techId = technician || techs[0]?.id || '';
  const reason = n.warehouse && !whId ? t('Add another warehouse first.') : n.technician && !techId ? t('Add a technician first.') : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.post('/stock-movements', { type, stock_item_id: item.id, ...(n.warehouse ? { warehouse_id: whId } : {}), ...(n.technician ? { technician_id: techId } : {}),
        ...(item.serial_number === null ? { quantity: Number(qty) } : {}), ...(reference.trim() ? { reference: reference.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
      toast('good', t('{what}: done.', { what: t(MOVEMENT_LABEL[type]) }));
      void qc.invalidateQueries({ queryKey: ['stock'] });
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={t('Move {name}', { name: item.serial_number ?? item.sku })} onClose={onClose}
      footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button kind={type === 'scrap' ? 'danger' : 'primary'} type="submit" form="mv-form" busy={busy} reason={reason}>{t(MOVEMENT_LABEL[type])}</Button></>}>
      <form id="mv-form" onSubmit={submit}>
        <KV items={[[t('Item'), `${item.sku} · ${typeLabel(item.item_type)}`], [t('Status'), statusBadge(item.status)], [t('Where'), whereIs(item) || '—']]} />
        <fieldset className="plain"><legend>{t('Movement')}</legend>
          {options.map((o) => <label key={o} className="check"><input type="radio" name="mv-type" checked={type === o} onChange={() => setType(o)} /> {t(MOVEMENT_LABEL[o])}</label>)}
        </fieldset>
        {n.warehouse && <div className="field"><label htmlFor="mv-wh">{t('To warehouse')}</label>
          <select id="mv-wh" className="input" value={whId} onChange={(e) => setWarehouse(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>}
        {n.technician && <div className="field"><label htmlFor="mv-tech">{t('Technician')}</label>
          <select id="mv-tech" className="input" value={techId} onChange={(e) => setTechnician(e.target.value)}>{techs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>}
        {type === 'install' && item.item_type === 'onu' && <p className="muted">{t('Provisioning an ONU with this serial installs it automatically; use this when the ONU is not managed here.')}</p>}
        {item.serial_number === null && <div className="field"><label htmlFor="mv-qty">{t('Quantity')}</label><span className="hint" id="mv-qty-h">{t('{n} available', { n: item.quantity })}</span>
          <input id="mv-qty" className="input" type="number" min={1} max={item.quantity} required aria-describedby="mv-qty-h" value={qty} onChange={(e) => setQty(e.target.value)} /></div>}
        <div className="form-grid">
          <div className="field"><label htmlFor="mv-ref">{type === 'rma' ? t('RMA number') : t('Reference')} <span className="muted">({t('optional')})</span></label><input id="mv-ref" className="input" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></div>
          <div className="field"><label htmlFor="mv-note">{t('Note')} <span className="muted">({t('optional')})</span></label><input id="mv-note" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
        </div>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

function ItemDrawer({ id, onMove, onClose }: { id: string; onMove?: ((i: StockItem) => void) | undefined; onClose: () => void }) {
  const q = useQuery({ queryKey: ['stock', 'item', id], queryFn: () => api.get<StockItem & { movements: Movement[] }>(`/stock-items/${id}`) });
  const i = q.data;
  return (
    <Drawer open title={i ? (i.serial_number ?? i.sku) : t('Stock item')} onClose={onClose}
      footer={<>{i && onMove && movesFor(i).length > 0 && <Button kind="primary" onClick={() => { onClose(); onMove(i); }}>{t('Move')}</Button>}<Button onClick={onClose}>{t('Close')}</Button></>}>
      {q.isPending ? <Loading /> : q.isError ? <ErrorBox error={q.error} /> : i && <>
        <KV items={[[t('SKU'), i.sku], [t('Type'), typeLabel(i.item_type)], [t('Quantity'), <span className="num">{num(i.quantity)}</span>], [t('Status'), statusBadge(i.status)], [t('Where'), whereIs(i) || '—'], ...(i.notes ? [[t('Notes'), i.notes] as [string, string]] : [])]} />
        <h3 className="drawer-h">{t('History')}</h3>
        <ol className="timeline">{i.movements.map((m) => (
          <li key={m.id}>
            <strong>{t(MOVEMENT_LABEL[m.type])}</strong>{m.quantity > 1 && <> · <span className="num">{num(m.quantity)}</span></>}{m.automatic && <> · <Badge level="neutral" label={t('automatic')} plain /></>}
            <div className="muted">{movementPlaces(m)}</div>
            {(m.reference || m.note) && <div>{[m.reference, m.note].filter(Boolean).join(' · ')}</div>}
            <time className="muted" dateTime={m.occurred_at}>{dateTime(m.occurred_at)}</time>
          </li>))}
        </ol>
      </>}
    </Drawer>
  );
}

const movementPlaces = (m: Movement) => {
  const from = m.from_warehouse_name ?? m.from_technician_name ?? (m.from_status ? t(STOCK_STATUS[m.from_status].label) : null);
  const to = m.to_warehouse_name ?? m.to_technician_name ?? t(STOCK_STATUS[m.to_status].label);
  return from ? `${from} → ${to}` : to;
};

function Ledger() {
  const [type, setType] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['stock', 'movements', type], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<Page<Movement>>('/stock-movements', { type: type || undefined, limit: 100, cursor: pageParam }, signal),
    getNextPageParam: (p) => (p.page.has_more ? p.page.next_cursor : null),
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <Card title={t('Movements')} body={false} tools={<><label className="sr-only" htmlFor="mv-filter">{t('Movement')}</label>
      <select id="mv-filter" className="input sm" value={type} onChange={(e) => setType(e.target.value)}><option value="">{t('All movements')}</option>
        {(Object.keys(MOVEMENT_LABEL) as MovementType[]).map((k) => <option key={k} value={k}>{t(MOVEMENT_LABEL[k])}</option>)}</select></>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : !rows.length ? <div className="card-body"><Empty>{t('No movements yet.')}</Empty></div> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Movements')}>
          <table className="t">
            <thead><tr><th>{t('When')}</th><th>{t('Movement')}</th><th>{t('Item')}</th><th className="r">{t('Quantity')}</th><th>{t('From → to')}</th><th>{t('Reference')}</th></tr></thead>
            <tbody>{rows.map((m) => (
              <tr key={m.id}>
                <td>{dateTime(m.occurred_at)}</td>
                <td>{t(MOVEMENT_LABEL[m.type])}{m.automatic && <span className="muted"> · {t('automatic')}</span>}</td>
                <td><Link to="/stock" search={{ item: m.stock_item_id }}>{m.serial_number ?? m.sku}</Link></td>
                <td className="r"><span className="num">{num(m.quantity)}</span></td>
                <td>{movementPlaces(m)}</td>
                <td>{m.reference ?? <span className="muted">—</span>}</td>
              </tr>))}
            </tbody>
          </table>
          {list.hasNextPage && <div className="vt-foot"><Button size="sm" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('Load more')}</Button></div>}
        </div>
      )}
    </Card>
  );
}

function Warehouses() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const wh = useWarehouses();
  const [edit, setEdit] = useState<Warehouse | 'new' | null>(null);
  const [del, setDel] = useState<Warehouse | null>(null);
  return (
    <Card title={t('Warehouses')} body={false} tools={canAny('stock:write') && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>{t('Add warehouse')}</Button>}>
      {wh.isPending ? <Loading /> : wh.isError ? <ErrorBox error={wh.error} /> : !wh.data.data.length ? <div className="card-body"><Empty>{t('No warehouses. A warehouse can be a store room, a depot or a van.')}</Empty></div> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Warehouses')}>
          <table className="t">
            <thead><tr><th>{t('Name')}</th><th>{t('Site')}</th><th className="r">{t('Serialised items')}</th><th className="r">{t('Total quantity')}</th><th><span className="sr-only">{t('Actions')}</span></th></tr></thead>
            <tbody>{wh.data.data.map((w) => (
              <tr key={w.id}>
                <td><Link to="/stock" search={{ warehouse_id: w.id }}>{w.name}</Link></td><td>{w.site_name ?? <span className="muted">—</span>}</td>
                <td className="r"><span className="num">{num(w.stock.serialised)}</span></td><td className="r"><span className="num">{num(w.stock.quantity)}</span></td>
                <td className="r">{canAny('stock:write') && <><Button size="sm" kind="ghost" onClick={() => setEdit(w)}>{t('Rename')}</Button>
                  {w.stock.items === 0 && <Button size="sm" kind="ghost" onClick={() => setDel(w)} aria-label={t('Delete {name}', { name: w.name })}>{t('Delete')}</Button>}</>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <NameDrawer title={edit === 'new' ? t('Add warehouse') : t('Rename warehouse')} initial={edit === 'new' ? '' : edit.name} onClose={() => setEdit(null)}
        onSave={async (name) => { if (edit === 'new') await api.post('/warehouses', { name }); else await api.patch(`/warehouses/${edit.id}`, { name }); void qc.invalidateQueries({ queryKey: ['stock'] }); }} />}
      <Confirm open={!!del} title={t('Delete {name}?', { name: del?.name ?? '' })} action={t('Delete')} danger body={t('A warehouse that ever held stock is kept for its history.')}
        onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/warehouses/${del!.id}`); void qc.invalidateQueries({ queryKey: ['stock'] }); toast('good', t('Deleted.')); }} />
    </Card>
  );
}

function NameDrawer({ title, initial, onSave, onClose, extra }: { title: string; initial: string; onSave: (name: string, phone: string) => Promise<void>; onClose: () => void; extra?: { phone: string } }) {
  const [name, setName] = useState(initial);
  const [phone, setPhone] = useState(extra?.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await onSave(name.trim(), phone.trim()); toast('good', t('Saved.')); onClose(); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={title} onClose={onClose} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button kind="primary" type="submit" form="name-form" busy={busy} reason={name.trim() ? null : t('Enter a name.')}>{t('Save')}</Button></>}>
      <form id="name-form" onSubmit={submit}>
        <div className="field"><label htmlFor="nm-name">{t('Name')}</label><input id="nm-name" className="input" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></div>
        {extra && <div className="field"><label htmlFor="nm-phone">{t('Phone')} <span className="muted">({t('optional')})</span></label><input id="nm-phone" className="input" type="tel" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} /></div>}
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

function Technicians() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useTechnicians();
  const [edit, setEdit] = useState<Technician | 'new' | null>(null);
  const write = canAny('stock:write');
  const toggle = async (x: Technician) => {
    try { await api.patch(`/technicians/${x.id}`, { active: !x.active }); void qc.invalidateQueries({ queryKey: ['stock'] }); toast('good', x.active ? t('{name} deactivated.', { name: x.name }) : t('{name} reactivated.', { name: x.name })); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  return (
    <Card title={t('Technicians')} body={false} tools={write && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>{t('Add technician')}</Button>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : !list.data.data.length ? <div className="card-body"><Empty>{t('No technicians yet. Stock issued to a technician, and splices, name them.')}</Empty></div> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Technicians')}>
          <table className="t">
            <thead><tr><th>{t('Name')}</th><th>{t('Phone')}</th><th>{t('Status')}</th><th className="r">{t('Items held')}</th><th><span className="sr-only">{t('Actions')}</span></th></tr></thead>
            <tbody>{list.data.data.map((x) => (
              <tr key={x.id}>
                <td>{x.name}{x.user_name && <div className="muted" style={{ fontSize: 12 }}>{x.user_name}</div>}</td><td>{x.phone ?? <span className="muted">—</span>}</td>
                <td>{x.active ? <Badge level="good" label={t('Active')} plain /> : <Badge level="neutral" label={t('Inactive')} plain />}</td>
                <td className="r"><span className="num">{num(x.items_held)}</span></td>
                <td className="r">{write && <><Button size="sm" kind="ghost" onClick={() => setEdit(x)}>{t('Edit')}</Button>
                  <Button size="sm" kind="ghost" onClick={() => void toggle(x)} reason={x.active && x.items_held > 0 ? t('Return their stock first.') : null}>{x.active ? t('Deactivate') : t('Reactivate')}</Button></>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <NameDrawer title={edit === 'new' ? t('Add technician') : t('Edit technician')} initial={edit === 'new' ? '' : edit.name} extra={{ phone: edit === 'new' ? '' : edit.phone ?? '' }} onClose={() => setEdit(null)}
        onSave={async (name, phone) => { const b = { name, phone: phone || null }; if (edit === 'new') await api.post('/technicians', b); else await api.patch(`/technicians/${edit.id}`, b); void qc.invalidateQueries({ queryKey: ['stock'] }); }} />}
    </Card>
  );
}

interface Sfp { id: string; vendor: string | null; part_number: string | null; serial_number: string | null; module_type: string | null; wavelength_nm: number | null; installed_at: string; olt_id: string | null; olt_name: string | null; port_name: string | null; stock_item_id: string | null }
function SfpModules() {
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['stock', 'sfp', q], queryFn: () => api.get<Page<Sfp>>('/sfp-modules', { q: q || undefined, limit: 500 }) });
  return (
    <Card title={t('SFP modules in OLT ports')} body={false} tools={<><label className="sr-only" htmlFor="sfp-q">{t('Serial or part number')}</label>
      <input id="sfp-q" className="input sm" type="search" placeholder={t('Serial or part number')} value={q} onChange={(e) => setQ(e.target.value.trim())} /></>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : !list.data.data.length ? <div className="card-body"><Empty>{t('No SFP modules reported. An OLT inventory sync records them.')}</Empty></div> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('SFP modules')}>
          <table className="t">
            <thead><tr><th>{t('OLT')}</th><th>{t('Port')}</th><th>{t('Module')}</th><th>{t('Serial')}</th><th>{t('Since')}</th><th>{t('Stock item')}</th></tr></thead>
            <tbody>{list.data.data.map((m) => (
              <tr key={m.id}>
                <td>{m.olt_id ? <Link to="/olts/$oltId" params={{ oltId: m.olt_id }}>{m.olt_name}</Link> : '—'}</td><td>{m.port_name ?? '—'}</td>
                <td>{[m.vendor, m.part_number, m.module_type].filter(Boolean).join(' · ') || <span className="muted">—</span>}</td>
                <td className="mono">{m.serial_number ?? <span className="muted">—</span>}</td><td>{dateTime(m.installed_at)}</td>
                <td>{m.stock_item_id ? <Link to="/stock" search={{ item: m.stock_item_id }}>{t('Linked')}</Link> : <span className="muted">{t('Not in stock records')}</span>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
