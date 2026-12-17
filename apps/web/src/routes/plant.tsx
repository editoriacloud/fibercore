/**
 * Physical plant (FC-P10-002 §6), a tab of the Network page: the patch-panel
 * ports of an ODF or cabinet with the fibre and OLT port on each, the splices
 * in a closure, and the trace of a fibre through splices to its ends.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { dateTime, num } from '../lib/format.ts';
import { t, tk } from '../lib/i18n.ts';
import { fiberName, PANEL_KINDS, type FiberRef, type FiberTrace, type OdfPort, type Splice, type Technician } from '../lib/stock.ts';
import type { Olt } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, toast } from '../components/ui.tsx';

interface Node { id: string; kind: string; code: string; name: string | null }
interface Cable { id: string; code: string; a_node_id: string | null; b_node_id: string | null; fiber_list?: FiberRef[] }
const CONNECTORS = ['sc_apc', 'sc_upc', 'lc_apc', 'lc_upc', 'fc_upc', 'other'];
const connectorName = (c: string) => c.replace('_', '/').toUpperCase();

export function Plant({ nodeId, onNode }: { nodeId?: string | undefined; onNode: (id: string) => void }) {
  const nodes = useQuery({ queryKey: ['odn', 'nodes', 'all'], queryFn: () => api.get<Page<Node>>('/odn/nodes', { limit: 500 }), staleTime: 30_000 });
  const list = (nodes.data?.data ?? []).filter((n) => PANEL_KINDS.has(n.kind) || n.kind === 'closure');
  const node = list.find((n) => n.id === nodeId) ?? list[0];
  if (nodes.isPending) return <Loading />;
  if (nodes.isError) return <ErrorBox error={nodes.error} />;
  if (!node) return <Empty>{t('No ODFs, cabinets or closures yet. Add them on the map, then document their ports and splices here.')}</Empty>;
  return (
    <>
      <div className="toolbar card" style={{ marginBottom: 16 }}>
        <label htmlFor="pl-node">{t('Node')}</label>
        <select id="pl-node" className="input" value={node.id} onChange={(e) => onNode(e.target.value)}>
          {list.map((n) => <option key={n.id} value={n.id}>{n.code}{n.name ? ` · ${n.name}` : ''} ({n.kind.toUpperCase()})</option>)}
        </select>
      </div>
      <NodePlant node={node} />
    </>
  );
}

/** Fibres of every cable that ends at the node: the only ones a port or splice here can use. */
function useNodeFibres(nodeId: string) {
  return useQuery({
    queryKey: ['odn', 'node-fibres', nodeId],
    queryFn: async () => {
      const cables = (await api.get<Page<Cable>>('/odn/cables', { node_id: nodeId, limit: 500 })).data;
      return Promise.all(cables.map((c) => api.get<Cable>(`/odn/cables/${c.id}`)));
    },
  });
}

function NodePlant({ node }: { node: Node }) {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const write = canAny('odn:write');
  const panels = PANEL_KINDS.has(node.kind);
  const ports = useQuery({ queryKey: ['odn', 'ports', node.id], enabled: panels, queryFn: () => api.get<{ data: OdfPort[] }>('/odn/odf-ports', { node_id: node.id }) });
  const splices = useQuery({ queryKey: ['odn', 'splices', node.id], queryFn: () => api.get<{ data: Splice[] }>('/odn/splices', { node_id: node.id }) });
  const fibres = useNodeFibres(node.id);
  const [adding, setAdding] = useState(false);
  const [port, setPort] = useState<OdfPort | null>(null);
  const [splicing, setSplicing] = useState(false);
  const [trace, setTrace] = useState<string | null>(null);
  const [del, setDel] = useState<Splice | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['odn'] });
  // Fibre ends already used here (D144): spliced or terminated once per node.
  const usedHere = new Set([...(splices.data?.data ?? []).flatMap((s) => [s.fiber_a.id, s.fiber_b.id]), ...(ports.data?.data ?? []).flatMap((p) => (p.fiber_id ? [p.fiber_id] : []))]);
  const byPanel = new Map<string, OdfPort[]>();
  for (const p of ports.data?.data ?? []) byPanel.set(p.panel, [...(byPanel.get(p.panel) ?? []), p]);

  return (
    <div className="grid" style={{ gap: 16 }}>
      {panels && (
        <Card title={t('Patch panels')} tools={write && <Button size="sm" kind="primary" onClick={() => setAdding(true)}>{t('Add ports')}</Button>}>
          {ports.isPending ? <Loading /> : ports.isError ? <ErrorBox error={ports.error} /> : !byPanel.size ? <Empty>{t('No ports documented. Add the panel ports, then record what is connected to each.')}</Empty>
            : [...byPanel].map(([panel, ps]) => (
              <section key={panel} aria-label={t('Panel {name}', { name: panel })} style={{ marginBottom: 16 }}>
                <h3 className="panel-h">{t('Panel {name}', { name: panel })} <span className="muted">· {t('{used} of {n} used', { used: ps.filter((p) => p.status === 'used').length, n: ps.length })}</span></h3>
                <div className="port-grid">{ps.map((p) => (
                  <button key={p.id} type="button" className="port" data-status={p.status} onClick={() => setPort(p)}
                    aria-label={`${t('Port {n}', { n: p.port_no })}: ${p.olt_port ? p.olt_port.name : ''} ${p.fiber ? fiberName(p.fiber) : ''} ${p.label ?? ''}`.trim()}>
                    <span className="pn">{p.port_no}</span>
                    {p.olt_port && <span className="pl">{p.olt_port.name}</span>}
                    {p.fiber && <span className="pl">{p.fiber.cable_code}/{p.fiber.fiber_no}</span>}
                    {p.label && <span className="pl">{p.label}</span>}
                  </button>))}
                </div>
              </section>))}
        </Card>
      )}
      <Card title={t('Splices')} body={false} tools={write && <Button size="sm" kind="primary" onClick={() => setSplicing(true)}
        reason={fibres.data && fibres.data.length === 0 ? t('No cable ends at this node yet.') : null}>{t('Record splice')}</Button>}>
        {splices.isPending ? <Loading /> : splices.isError ? <ErrorBox error={splices.error} /> : !splices.data.data.length ? <div className="card-body"><Empty>{t('No splices recorded here.')}</Empty></div> : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Splices')}>
            <table className="t">
              <thead><tr><th>{t('Fibre')}</th><th>{t('Spliced to')}</th><th className="r">{t('Loss')}</th><th>{t('Technician')}</th><th>{t('Date')}</th><th><span className="sr-only">{t('Actions')}</span></th></tr></thead>
              <tbody>{splices.data.data.map((s) => (
                <tr key={s.id}>
                  <td>{fiberName(s.fiber_a)}</td><td>{fiberName(s.fiber_b)}</td>
                  <td className="r">{s.loss_db == null ? <span className="muted">—</span> : <span className="num">{num(s.loss_db, 2)} dB</span>}</td>
                  <td>{s.technician_name ?? <span className="muted">—</span>}</td><td>{s.spliced_at ? dateTime(s.spliced_at) : <span className="muted">—</span>}</td>
                  <td className="r"><Button size="sm" kind="ghost" onClick={() => setTrace(s.fiber_a.id)}>{t('Trace')}</Button>
                    {write && <Button size="sm" kind="ghost" onClick={() => setDel(s)} aria-label={t('Delete splice {name}', { name: fiberName(s.fiber_a) })}>{t('Delete')}</Button>}</td>
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {adding && <AddPorts node={node} existing={[...byPanel.keys()]} onClose={() => setAdding(false)} onDone={refresh} />}
      {port && <PortDrawer port={port} cables={fibres.data ?? []} usedHere={usedHere} write={write} onTrace={(id) => { setPort(null); setTrace(id); }} onClose={() => setPort(null)} onDone={refresh} />}
      {splicing && <SpliceDrawer node={node} cables={fibres.data ?? []} usedHere={usedHere} onClose={() => setSplicing(false)} onDone={refresh} />}
      {trace && <TraceDrawer fiberId={trace} onClose={() => setTrace(null)} />}
      <Confirm open={!!del} title={t('Delete this splice?')} action={t('Delete')} danger body={del ? `${fiberName(del.fiber_a)} ↔ ${fiberName(del.fiber_b)}` : ''}
        onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/odn/splices/${del!.id}`); refresh(); toast('good', t('Deleted.')); }} />
    </div>
  );
}

function AddPorts({ node, existing, onClose, onDone }: { node: Node; existing: string[]; onClose: () => void; onDone: () => void }) {
  const [panel, setPanel] = useState(existing.length ? String(existing.length + 1) : '1');
  const [count, setCount] = useState('24');
  const [first, setFirst] = useState('1');
  const [connector, setConnector] = useState('sc_apc');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.post('/odn/odf-ports', { node_id: node.id, panel: panel.trim(), count: Number(count), first_port_no: Number(first), connector });
      toast('good', t('{n} ports added.', { n: Number(count) })); onDone(); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={t('Add ports to {node}', { node: node.code })} onClose={onClose} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button kind="primary" type="submit" form="ports-form" busy={busy}>{t('Add ports')}</Button></>}>
      <form id="ports-form" onSubmit={submit}>
        <div className="form-grid">
          <div className="field"><label htmlFor="pp-panel">{t('Panel')}</label><input id="pp-panel" className="input" required maxLength={32} value={panel} onChange={(e) => setPanel(e.target.value)} /></div>
          <div className="field"><label htmlFor="pp-conn">{t('Connector')}</label>
            <select id="pp-conn" className="input" value={connector} onChange={(e) => setConnector(e.target.value)}>{CONNECTORS.map((c) => <option key={c} value={c}>{connectorName(c)}</option>)}</select></div>
          <div className="field"><label htmlFor="pp-count">{t('Number of ports')}</label><input id="pp-count" className="input" type="number" min={1} max={288} required value={count} onChange={(e) => setCount(e.target.value)} /></div>
          <div className="field"><label htmlFor="pp-first">{t('First port number')}</label><input id="pp-first" className="input" type="number" min={1} max={1000} required value={first} onChange={(e) => setFirst(e.target.value)} /></div>
        </div>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

/** Fibre choices: fibres of cables ending here whose end at this node is still free (plus the one already chosen). */
function FibreSelect({ id, cables, usedHere, value, onChange, keep }: { id: string; cables: Cable[]; usedHere: Set<string>; value: string; onChange: (v: string) => void; keep?: string | null }) {
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('None')}</option>
      {cables.map((c) => <optgroup key={c.id} label={c.code}>
        {(c.fiber_list ?? []).filter((f) => !usedHere.has(f.id) || f.id === keep || f.id === value).map((f) => <option key={f.id} value={f.id}>{fiberName({ ...f, cable_code: c.code })}{f.status !== 'free' ? ` · ${f.status}` : ''}</option>)}
      </optgroup>)}
    </select>
  );
}

function PortDrawer({ port, cables, usedHere, write, onTrace, onClose, onDone }: { port: OdfPort; cables: Cable[]; usedHere: Set<string>; write: boolean; onTrace: (fiberId: string) => void; onClose: () => void; onDone: () => void }) {
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }), staleTime: 60_000 });
  const [olt, setOlt] = useState(port.olt_port?.olt_id ?? '');
  const ponPorts = useQuery({ queryKey: ['olt', olt, 'ports', 'pon'], enabled: !!olt, queryFn: () => api.get<{ data: { id: string; name: string; removed_at: string | null }[] }>(`/olts/${olt}/ports`, { kind: 'pon' }) });
  const [oltPort, setOltPort] = useState(port.olt_port_id ?? '');
  const [fibre, setFibre] = useState(port.fiber_id ?? '');
  const [label, setLabel] = useState(port.label ?? '');
  const [connector, setConnector] = useState(port.connector ?? '');
  const [status, setStatus] = useState(port.status);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const body: Record<string, unknown> = {};
      if ((fibre || null) !== port.fiber_id) body.fiber_id = fibre || null;
      if ((oltPort || null) !== port.olt_port_id) body.olt_port_id = oltPort || null;
      if ((label.trim() || null) !== port.label) body.label = label.trim() || null;
      if ((connector || null) !== port.connector) body.connector = connector || null;
      if (status !== port.status) body.status = status;
      if (Object.keys(body).length) await api.patch(`/odn/odf-ports/${port.id}`, body);
      toast('good', t('Saved.')); onDone(); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={t('Panel {panel}, port {n}', { panel: port.panel, n: port.port_no })} onClose={onClose}
      footer={<>{port.fiber_id && <Button onClick={() => onTrace(port.fiber_id!)}>{t('Trace fibre')}</Button>}<Button onClick={onClose}>{t('Cancel')}</Button>{write && <Button kind="primary" type="submit" form="port-form" busy={busy}>{t('Save')}</Button>}</>}>
      <form id="port-form" onSubmit={submit}>
        <fieldset className="plain" disabled={!write}>
          <div className="field"><label htmlFor="po-fibre">{t('Outside-plant fibre')}</label><span className="hint" id="po-fibre-h">{t('Fibres of cables that end at this node.')}</span>
            <FibreSelect id="po-fibre" cables={cables} usedHere={usedHere} value={fibre} onChange={setFibre} keep={port.fiber_id} /></div>
          <div className="form-grid">
            <div className="field"><label htmlFor="po-olt">{t('Patched to OLT')}</label>
              <select id="po-olt" className="input" value={olt} onChange={(e) => { setOlt(e.target.value); setOltPort(''); }}><option value="">{t('None')}</option>{olts.data?.data.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
            <div className="field"><label htmlFor="po-pon">{t('PON port')}</label>
              <select id="po-pon" className="input" value={oltPort} disabled={!olt} onChange={(e) => setOltPort(e.target.value)}><option value="">{t('None')}</option>
                {ponPorts.data?.data.filter((p) => !p.removed_at).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
            <div className="field"><label htmlFor="po-label">{t('Label')}</label><input id="po-label" className="input" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></div>
            <div className="field"><label htmlFor="po-conn">{t('Connector')}</label>
              <select id="po-conn" className="input" value={connector} onChange={(e) => setConnector(e.target.value)}><option value="">—</option>{CONNECTORS.map((c) => <option key={c} value={c}>{connectorName(c)}</option>)}</select></div>
            <div className="field"><label htmlFor="po-status">{t('Status')}</label>
              <select id="po-status" className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
                {[['free', t('Free')], ['used', t('Used')], ['reserved', t('Reserved')], ['damaged', t('Damaged')]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          </div>
        </fieldset>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

function SpliceDrawer({ node, cables, usedHere, onClose, onDone }: { node: Node; cables: Cable[]; usedHere: Set<string>; onClose: () => void; onDone: () => void }) {
  const { canAny } = useSession();
  const techs = useQuery({ queryKey: ['stock', 'technicians'], enabled: canAny('stock:read'), queryFn: () => api.get<Page<Technician>>('/technicians', { limit: 500 }) });
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [loss, setLoss] = useState('');
  const [tech, setTech] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const reason = !a || !b ? t('Choose both fibres.') : a === b ? t('Choose two different fibres.') : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.post('/odn/splices', { node_id: node.id, fiber_a_id: a, fiber_b_id: b, ...(loss.trim() ? { loss_db: Number(loss) } : {}), ...(tech ? { technician_id: tech } : {}), ...(date ? { spliced_at: new Date(`${date}T12:00:00`).toISOString() } : {}) });
      toast('good', t('Splice recorded.')); onDone(); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={t('Record splice in {node}', { node: node.code })} onClose={onClose} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button kind="primary" type="submit" form="splice-form" busy={busy} reason={reason}>{t('Save')}</Button></>}>
      <form id="splice-form" onSubmit={submit}>
        <div className="field"><label htmlFor="sp-a">{t('Fibre')}</label><FibreSelect id="sp-a" cables={cables} usedHere={usedHere} value={a} onChange={setA} /></div>
        <div className="field"><label htmlFor="sp-b">{t('Spliced to')}</label><FibreSelect id="sp-b" cables={cables} usedHere={new Set([...usedHere, a])} value={b} onChange={setB} /></div>
        <div className="form-grid">
          <div className="field"><label htmlFor="sp-loss">{t('Measured loss (dB)')} <span className="muted">({t('optional')})</span></label><input id="sp-loss" className="input" type="number" min={0} max={10} step={0.01} value={loss} onChange={(e) => setLoss(e.target.value)} placeholder="0.05" /></div>
          <div className="field"><label htmlFor="sp-date">{t('Date')}</label><input id="sp-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          {canAny('stock:read') && <div className="field"><label htmlFor="sp-tech">{t('Technician')} <span className="muted">({t('optional')})</span></label>
            <select id="sp-tech" className="input" value={tech} onChange={(e) => setTech(e.target.value)}><option value="">{t('None')}</option>{techs.data?.data.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>}
        </div>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

const END_LABEL: Record<string, string> = { open: tk('Open end'), unplaced: tk('Cable end not placed'), loop: tk('Loop'), limit: tk('Trace stopped') };

export function TraceDrawer({ fiberId, onClose }: { fiberId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['odn', 'trace', fiberId], queryFn: () => api.get<FiberTrace>(`/odn/fibers/${fiberId}/trace`) });
  return (
    <Drawer open title={q.data ? t('Trace of {fibre}', { fibre: fiberName(q.data.fiber) }) : t('Fibre trace')} onClose={onClose} footer={<Button onClick={onClose}>{t('Close')}</Button>}>
      {q.isPending ? <Loading /> : q.isError ? <ErrorBox error={q.error} /> : (
        <>
          <p className="muted" style={{ marginTop: 0 }}>{q.data.splices === 1 ? t('{km} km, 1 splice, about {db} dB of loss.', { km: num(q.data.length_m / 1000, 2), db: num(q.data.estimated_loss_db, 2) }) : t('{km} km, {n} splices, about {db} dB of loss.', { km: num(q.data.length_m / 1000, 2), n: q.data.splices, db: num(q.data.estimated_loss_db, 2) })}</p>
          <ol className="trace">{q.data.path.map((s, i) => (
            <li key={i}>
              {s.kind === 'fiber' ? <><span className="k">{t('Fibre')}</span><span>{fiberName(s.fiber)}{s.fiber.length_m != null && <span className="muted"> · {num(s.fiber.length_m)} m</span>}</span></>
                : s.kind === 'splice' ? <><span className="k">{t('Splice')}</span><span>{s.node_code}{s.loss_db != null && <span className="muted"> · <span className="num">{num(s.loss_db, 2)} dB</span></span>}</span></>
                : s.kind === 'odf_port' ? <><span className="k">{t('Panel port')}</span><span>{s.node_code} · {t('Panel {panel}, port {n}', { panel: s.port.panel, n: s.port.port_no })}{s.port.olt_port && <> · <strong>{s.port.olt_port.olt_name} {s.port.olt_port.name}</strong></>}{s.port.label && <span className="muted"> · {s.port.label}</span>}</span></>
                : <><span className="k">{t('End')}</span><span>{s.node_code ?? '—'} · <Badge level={s.reason === 'open' ? 'neutral' : 'warning'} label={t(END_LABEL[s.reason]!)} plain /></span></>}
            </li>))}
          </ol>
        </>
      )}
    </Drawer>
  );
}
