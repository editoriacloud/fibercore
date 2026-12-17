/**
 * Network (FC-P9-004 §2): the documented PON tree of one PON port (splitters,
 * their ports and the ONUs behind them), placing and moving ONUs and
 * splitters, and the ONUs whose reported PON port disagrees with the
 * documentation, and the physical plant: patch-panel ports, splices and
 * fibre traces (routes/plant.tsx). Writes need odn:write on the PON port's OLT.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { t } from '../lib/i18n.ts';
import type { Olt, Onu } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';
import { Plant } from './plant.tsx';
import { documentedOnus, OdnTreeView, splitters, SPLITTER_LOSS_DB, type PonTree, type TreeNode } from '../components/odn.tsx';

const route = getRouteApi('/network');
export interface NetworkSearch { olt?: string; port?: string; tab?: string; node?: string }

interface Port { id: string; kind: string; name: string; onu_count: number; onus_online: number; max_onus: number | null; removed_at: string | null }
interface Mismatch { onu_id: string; serial_number: string | null; external_ref: string | null; reported_pon_port: string | null; documented_pon_port: string | null }

/** Where a placement goes: the PON port itself, or a splitter and one of its free output ports. */
type Placing = { what: 'onu'; onu?: Onu | TreeNode; parent: TreeNode | null } | { what: 'splitter'; node?: TreeNode; parent: TreeNode | null };

export function Network() {
  const s = route.useSearch();
  const nav = useNavigate();
  const set = (patch: NetworkSearch) => void nav({ to: '/network', search: { ...s, ...patch }, replace: true });
  const tab = s.tab ?? 'tree';
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }), staleTime: 60_000 });
  const oltId = s.olt ?? olts.data?.data[0]?.id;
  const ports = useQuery({ queryKey: ['olt', oltId, 'ports', 'pon'], enabled: !!oltId, queryFn: () => api.get<{ data: Port[] }>(`/olts/${oltId}/ports`, { kind: 'pon' }) });
  const portId = s.port ?? ports.data?.data.find((p) => p.onu_count > 0)?.id ?? ports.data?.data[0]?.id;
  const mism = useQuery({ queryKey: ['odn', 'mismatches'], queryFn: () => api.get<{ data: Mismatch[] }>('/odn/mismatches', { limit: 500 }) });

  return (
    <>
      <PageHead title={t('Network')} sub={t('Documented fibre: PON ports, splitters and the ONUs behind them')} actions={<Link className="btn" to="/map">{t('Open map')}</Link>} />
      <div className="tabs" role="tablist" aria-label={t('Network sections')}>
        <button type="button" role="tab" aria-selected={tab === 'tree'} onClick={() => set({ tab: undefined })}>{t('PON tree')}</button>
        <button type="button" role="tab" aria-selected={tab === 'plant'} onClick={() => set({ tab: 'plant' })}>{t('Panels and splices')}</button>
        <button type="button" role="tab" aria-selected={tab === 'mismatches'} onClick={() => set({ tab: 'mismatches' })}>{t('Mismatches')}{mism.data?.data.length ? <span className="n">{mism.data.data.length}</span> : null}</button>
      </div>
      {tab === 'plant' ? <Plant nodeId={s.node} onNode={(node) => set({ node })} /> : tab === 'mismatches' ? <Mismatches q={mism} /> : (
        <>
          <div className="toolbar card" style={{ marginBottom: 16 }}>
            <label htmlFor="net-olt">{t('OLT')}</label>
            <select id="net-olt" className="input" value={oltId ?? ''} onChange={(e) => set({ olt: e.target.value, port: undefined })}>
              {olts.data?.data.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <label htmlFor="net-port">{t('PON port')}</label>
            <select id="net-port" className="input" value={portId ?? ''} onChange={(e) => set({ olt: oltId, port: e.target.value })}>
              {ports.data?.data.filter((p) => !p.removed_at).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.onu_count === 1 ? t('{n} ONU', { n: p.onu_count }) : t('{n} ONUs', { n: p.onu_count })}</option>)}
            </select>
          </div>
          {olts.isError ? <ErrorBox error={olts.error} /> : olts.data && !olts.data.data.length ? <Empty>{t('Add an OLT first; its PON ports appear here.')}</Empty>
            : portId ? <Tree portId={portId} /> : ports.isPending || olts.isPending ? <Loading /> : <Empty>{t('This OLT has no PON ports yet. Run an inventory sync.')}</Empty>}
        </>
      )}
    </>
  );
}

function Tree({ portId }: { portId: string }) {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const tree = useQuery({ queryKey: ['odn', 'tree', portId], queryFn: () => api.get<PonTree>('/odn/tree', { pon_port_id: portId }) });
  const onus = useQuery({ queryKey: ['onus', { pon_port_id: portId }], queryFn: () => api.get<Page<Onu>>('/onus', { pon_port_id: portId, limit: 500 }) });
  const [placing, setPlacing] = useState<Placing | null>(null);
  const [detach, setDetach] = useState<TreeNode | null>(null);
  if (tree.isPending) return <Loading />;
  if (tree.isError) return <ErrorBox error={tree.error} retry={() => void tree.refetch()} />;
  const write = canAny('odn:write');
  const inTree = documentedOnus(tree.data.tree);
  const loose = (onus.data?.data ?? []).filter((o) => !inTree.has(o.id));
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['odn'] }); };
  const name = (n: TreeNode) => n.splitter?.code ?? n.onu?.external_ref ?? n.onu?.serial_number ?? '';
  const doDetach = async () => {
    const n = detach!;
    await api.del(`/odn/tree/${n.kind === 'onu' ? 'onus' : 'splitters'}/${n.kind === 'onu' ? n.onu!.id : n.splitter!.id}`);
    toast('good', t('{name} removed from the tree.', { name: name(n) }));
    refresh();
  };

  return (
    <div className="grid g-main" style={{ alignItems: 'start' }}>
      <Card title={t('PON tree')} tools={tree.data.undocumented_onus > 0 ? <Badge level="warning" label={tree.data.undocumented_onus === 1 ? t('{n} ONU not placed', { n: 1 }) : t('{n} ONUs not placed', { n: tree.data.undocumented_onus })} /> : tree.data.tree ? <Badge level="good" label={t('All ONUs placed')} /> : undefined}>
        {!tree.data.tree?.children.length && <p className="muted" style={{ marginTop: 0 }}>{t('Nothing is documented on this PON port yet. Add the first splitter, then place the ONUs on its ports.')}</p>}
        <OdnTreeView tree={tree.data} actions={write ? {
          onAddSplitter: (parent) => setPlacing({ what: 'splitter', parent }),
          onPlaceOnu: (parent) => setPlacing({ what: 'onu', parent }),
          onMove: (n) => setPlacing(n.kind === 'onu' ? { what: 'onu', onu: n, parent: null } : { what: 'splitter', node: n, parent: null }),
          onDetach: (n) => setDetach(n),
        } : {}} />
      </Card>
      <Card title={t('Not placed yet')} body={false}>
        {onus.isPending ? <Loading /> : !loose.length ? <div className="card-body"><Empty>{t('Every ONU on this PON port is in the tree.')}</Empty></div> : (
          <ul className="plain-list">
            {loose.map((o) => (
              <li key={o.id}>
                <Link to="/onus/$onuId" params={{ onuId: o.id }}>{o.external_ref ?? o.serial_number}</Link>
                <span className="mono muted">{o.serial_number}</span>
                {write && <button type="button" className="btn sm" style={{ marginInlineStart: 'auto' }} onClick={() => setPlacing({ what: 'onu', onu: o, parent: null })}
                  aria-label={t('Place {name}', { name: o.external_ref ?? o.serial_number ?? '' })}>{t('Place')}</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {placing && <PlaceDrawer placing={placing} tree={tree.data} loose={loose} onClose={() => setPlacing(null)} onDone={() => { setPlacing(null); refresh(); }} />}
      <Confirm open={!!detach} title={detach ? t('Remove {name} from the tree?', { name: name(detach) }) : ''} action={t('Remove')}
        body={t('Only the documentation changes; nothing is sent to the OLT.')} onConfirm={doDetach} onClose={() => setDetach(null)} />
    </div>
  );
}

/** Place or move an ONU or a splitter: pick the parent (PON port or splitter) and a free output port. */
function PlaceDrawer({ placing, tree, loose, onClose, onDone }: { placing: Placing; tree: PonTree; loose: Onu[]; onClose: () => void; onDone: () => void }) {
  const all = splitters(tree.tree);
  const self = placing.what === 'splitter' ? placing.node?.id : undefined;
  // A splitter cannot move under itself or its own descendants.
  const below = new Set<string>();
  const mark = (n: TreeNode) => { below.add(n.id); n.children.forEach(mark); };
  if (placing.what === 'splitter' && placing.node) mark(placing.node);
  const choices = all.filter((x) => !below.has(x.node.id));
  const initialParent = placing.parent && placing.parent.kind === 'splitter' ? placing.parent.id : 'root';
  const [parent, setParent] = useState(initialParent);
  const chosen = choices.find((c) => c.node.id === parent);
  const [port, setPort] = useState<string>(chosen?.free[0] != null ? String(chosen.free[0]) : '');
  const [onuId, setOnuId] = useState(placing.what === 'onu' ? (placing.onu && 'kind' in placing.onu ? placing.onu.onu!.id : placing.onu?.id ?? loose[0]?.id ?? '') : '');
  const [code, setCode] = useState('');
  const [ratio, setRatio] = useState('8');
  const [lossDb, setLossDb] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const moving = placing.what === 'onu' ? !!placing.onu && 'kind' in placing.onu : !!placing.node;
  const title = placing.what === 'onu' ? (moving ? t('Move ONU') : t('Place ONU')) : moving ? t('Move splitter') : t('Add splitter');
  const pick = (v: string) => { setParent(v); const c = choices.find((x) => x.node.id === v); setPort(c?.free[0] != null ? String(c.free[0]) : ''); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const body = { parent: parent === 'root' ? { type: 'pon_port', id: tree.pon_port.id } : { type: 'splitter', id: chosen!.node.splitter!.id }, parent_port_no: parent === 'root' || !port ? null : Number(port) };
    try {
      if (placing.what === 'onu') {
        if (!onuId) throw new Error(t('Choose an ONU.'));
        await api.put(`/odn/tree/onus/${onuId}`, body);
      } else {
        let id = placing.node?.splitter?.id;
        if (!id) {
          const r = Number(ratio);
          const made = await api.post<{ id: string }>('/odn/splitters', { code: code.trim(), ratio_out: r, ...(lossDb.trim() ? { insertion_loss_db: Number(lossDb) } : {}) });
          id = made.id;
        }
        await api.put(`/odn/tree/splitters/${id}`, body);
      }
      toast('good', moving ? t('Moved.') : t('Saved to the tree.'));
      onDone();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };

  return (
    <Drawer open title={title} onClose={onClose} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button kind="primary" type="submit" form="place-form" busy={busy}>{t('Save')}</Button></>}>
      <form id="place-form" onSubmit={submit}>
        {placing.what === 'onu' && !moving && (
          <div className="field"><label htmlFor="pl-onu">{t('ONU')}</label>
            <select id="pl-onu" className="input" value={onuId} onChange={(e) => setOnuId(e.target.value)} required>
              {!loose.length && <option value="">{t('Every ONU on this PON port is in the tree.')}</option>}
              {loose.map((o) => <option key={o.id} value={o.id}>{o.external_ref ? `${o.external_ref} · ` : ''}{o.serial_number}</option>)}
            </select></div>
        )}
        {placing.what === 'splitter' && !moving && <>
          <div className="field"><label htmlFor="pl-code">{t('Splitter code')}</label>
            <input id="pl-code" className="input" required maxLength={64} value={code} onChange={(e) => setCode(e.target.value)} placeholder="FDT-12/S1" /></div>
          <div className="form-grid">
            <div className="field"><label htmlFor="pl-ratio">{t('Ratio')}</label>
              <select id="pl-ratio" className="input" value={ratio} onChange={(e) => setRatio(e.target.value)}>
                {[2, 4, 8, 16, 32, 64].map((r) => <option key={r} value={r}>1:{r}</option>)}
              </select></div>
            <div className="field"><label htmlFor="pl-loss">{t('Measured loss (dB)')}</label>
              <input id="pl-loss" className="input" type="number" min={0} max={40} step={0.1} value={lossDb} onChange={(e) => setLossDb(e.target.value)} placeholder={String(SPLITTER_LOSS_DB[Number(ratio)])} aria-describedby="pl-loss-h" />
              <span className="hint" id="pl-loss-h">{t('Leave empty to use the typical loss for the ratio.')}</span></div>
          </div>
        </>}
        <div className="field"><label htmlFor="pl-parent">{t('Connected to')}</label>
          <select id="pl-parent" className="input" value={parent} onChange={(e) => pick(e.target.value)}>
            <option value="root">{t('PON port {name} directly', { name: tree.pon_port.name })}</option>
            {choices.filter((c) => c.node.id !== self).map((c) => <option key={c.node.id} value={c.node.id} disabled={!c.free.length}>
              {c.path ? `${c.path.slice(3)} › ` : ''}{c.node.splitter!.code} (1:{c.node.splitter!.ratio_out}){c.free.length ? '' : ` · ${t('full')}`}</option>)}
          </select></div>
        {parent !== 'root' && chosen && (
          <div className="field"><label htmlFor="pl-port">{t('Splitter output port')}</label>
            <select id="pl-port" className="input" value={port} onChange={(e) => setPort(e.target.value)}>
              {chosen.free.map((p) => <option key={p} value={p}>{t('port {n}', { n: p })}</option>)}
              <option value="">{t('Not recorded')}</option>
            </select></div>
        )}
        <p className="muted">{t('Only the documentation changes; nothing is sent to the OLT.')}</p>
        {err && <p className="err-line" role="alert">{err}</p>}
      </form>
    </Drawer>
  );
}

function Mismatches({ q }: { q: ReturnType<typeof useQuery<{ data: Mismatch[] }>> }) {
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;
  return (
    <Card title={t('ONUs reported on a different PON port than documented')} body={false}>
      {!q.data.data.length ? <div className="card-body"><Empty>{t('No mismatches: every placed ONU reports from its documented PON port.')}</Empty></div> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Mismatches')}>
          <table className="t">
            <thead><tr><th>{t('ONU')}</th><th>{t('Serial')}</th><th>{t('Documented on')}</th><th>{t('Reported on')}</th></tr></thead>
            <tbody>{q.data.data.map((m) => (
              <tr key={m.onu_id}>
                <td><Link to="/onus/$onuId" params={{ onuId: m.onu_id }}>{m.external_ref ?? m.serial_number}</Link></td>
                <td className="mono">{m.serial_number}</td><td>{m.documented_pon_port ?? '—'}</td><td>{m.reported_pon_port ?? '—'}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
