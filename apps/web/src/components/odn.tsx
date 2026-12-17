/**
 * Fibre network (ODN) pieces shared by the Network page, the ONU detail and
 * the field view (FC-P9-004 §2–3): the documented PON tree and an ONU's
 * optical path with its loss budget.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api } from '../lib/api.ts';
import { dbm, onuState, signalLevel, SIGNAL } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { Badge, Card, ErrorBox, KV, Loading } from './ui.tsx';
import { pathVerdict, SPLITTER_LOSS_DB, type OpticalPath, type PonTree, type TreeNode } from '../lib/odn.ts';

export { documentedOnus, splitters, SPLITTER_LOSS_DB, type PonTree, type TreeNode } from '../lib/odn.ts';





export interface TreeActions {
  onAddSplitter?: (parent: TreeNode) => void;
  onPlaceOnu?: (parent: TreeNode) => void;
  onMove?: (node: TreeNode) => void;
  onDetach?: (node: TreeNode) => void;
}

/** The PON tree as nested lists: splitters with ratio, loss, used ports and down counts; ONUs with state and Rx. */
export function OdnTreeView({ tree, actions }: { tree: PonTree; actions: TreeActions }) {
  const root = tree.tree;
  return (
    <ul className="odn-tree" aria-label={t('PON tree of {port}', { port: tree.pon_port.name })}>
      <li>
        <div className="odn-row root">
          <span className="odn-kind">PON</span>
          <strong>{tree.pon_port.olt_name} · {tree.pon_port.name}</strong>
          {root?.summary && <Summary s={root.summary} />}
          <span className="odn-actions">
            {actions.onAddSplitter && <button type="button" className="btn sm ghost" onClick={() => actions.onAddSplitter!(root ?? virtualRoot(tree))}>{t('Add splitter')}</button>}
            {actions.onPlaceOnu && <button type="button" className="btn sm ghost" onClick={() => actions.onPlaceOnu!(root ?? virtualRoot(tree))}>{t('Place ONU')}</button>}
          </span>
        </div>
        {root && root.children.length > 0 && <Children nodes={root.children} actions={actions} />}
      </li>
    </ul>
  );
}

const virtualRoot = (_tree: PonTree): TreeNode => ({ id: '', kind: 'pon_port', parent_id: null, parent_port_no: null, depth: 0, splitter: null, onu: null, children: [] });

function Summary({ s }: { s: { onus: number; down: number } }) {
  return <span className="odn-sum">{s.onus === 1 ? t('{n} ONU', { n: s.onus }) : t('{n} ONUs', { n: s.onus })}{s.down > 0 && <> · <Badge level="critical" label={t('{n} down', { n: s.down })} plain /></>}</span>;
}

function Children({ nodes, actions }: { nodes: TreeNode[]; actions: TreeActions }) {
  return <ul>{nodes.map((n) => <li key={n.id}>{n.kind === 'splitter' ? <SplitterRow n={n} actions={actions} /> : <OnuRow n={n} actions={actions} />}</li>)}</ul>;
}

function SplitterRow({ n, actions }: { n: TreeNode; actions: TreeActions }) {
  const s = n.splitter!;
  const used = n.children.length;
  const loss = s.insertion_loss_db ?? SPLITTER_LOSS_DB[s.ratio_out];
  return (
    <>
      <div className="odn-row">
        <span className="odn-kind spl">1:{s.ratio_out}</span>
        <strong>{s.code}</strong>
        {n.parent_port_no != null && <span className="muted">{t('port {n}', { n: n.parent_port_no })}</span>}
        <span className="muted">{loss != null ? t('{db} dB loss', { db: loss.toFixed(1) }) : ''}</span>
        <span className={`muted${used >= s.ratio_out ? ' full' : ''}`}>{t('{used} of {total} ports used', { used, total: s.ratio_out })}</span>
        {n.summary && <Summary s={n.summary} />}
        <span className="odn-actions">
          {actions.onAddSplitter && used < s.ratio_out && <button type="button" className="btn sm ghost" onClick={() => actions.onAddSplitter!(n)} aria-label={t('Add splitter under {code}', { code: s.code })}>{t('Add splitter')}</button>}
          {actions.onPlaceOnu && used < s.ratio_out && <button type="button" className="btn sm ghost" onClick={() => actions.onPlaceOnu!(n)} aria-label={t('Place ONU on {code}', { code: s.code })}>{t('Place ONU')}</button>}
          {actions.onMove && <button type="button" className="btn sm ghost" onClick={() => actions.onMove!(n)} aria-label={t('Move {name}', { name: s.code })}>{t('Move')}</button>}
          {actions.onDetach && !n.children.length && <button type="button" className="btn sm ghost" onClick={() => actions.onDetach!(n)} aria-label={t('Remove {name} from the tree', { name: s.code })}>{t('Remove')}</button>}
        </span>
      </div>
      {n.children.length > 0 && <Children nodes={n.children} actions={actions} />}
    </>
  );
}

function OnuRow({ n, actions }: { n: TreeNode; actions: TreeActions }) {
  const o = n.onu!;
  const st = onuState(o.oper_state);
  const sig = SIGNAL[signalLevel(o.onu_rx_dbm)]!;
  const name = o.external_ref ?? o.serial_number ?? o.id.slice(0, 8);
  return (
    <div className="odn-row onu">
      <span className="odn-kind">ONU</span>
      <Badge level={st.level} label={st.label} />
      <Link to="/onus/$onuId" params={{ onuId: o.id }}>{name}</Link>
      {o.external_ref && o.serial_number && <span className="mono muted">{o.serial_number}</span>}
      {n.parent_port_no != null && <span className="muted">{t('port {n}', { n: n.parent_port_no })}</span>}
      <Badge level={sig.level} label={o.onu_rx_dbm != null ? dbm(o.onu_rx_dbm) : sig.label} plain />
      <span className="odn-actions">
        {actions.onMove && <button type="button" className="btn sm ghost" onClick={() => actions.onMove!(n)} aria-label={t('Move {name}', { name })}>{t('Move')}</button>}
        {actions.onDetach && <button type="button" className="btn sm ghost" onClick={() => actions.onDetach!(n)} aria-label={t('Remove {name} from the tree', { name })}>{t('Remove')}</button>}
      </span>
    </div>
  );
}

// ------------------------------------------------------------ optical path



/** The ONU's documented path from the PON port, hop by hop, with the loss budget against the measured power. */
export function FibrePath({ onuId, compact }: { onuId: string; compact?: boolean }) {
  const q = useQuery({ queryKey: ['onu', onuId, 'optical-path'], queryFn: () => api.get<OpticalPath>(`/onus/${onuId}/optical-path`) });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;
  const p = q.data;
  const v = pathVerdict(p);
  if (!p.documented) {
    return <Card title={t('Fibre path')}><p style={{ marginTop: 0 }}>{t('This ONU is not placed in a documented PON tree yet.')}</p>
      {!compact && <p className="muted" style={{ marginBottom: 0 }}>{t('Place it on its splitter in Network to see the expected power and the loss budget.')} <Link to="/network">{t('Open Network')}</Link></p>}</Card>;
  }
  return (
    <Card title={t('Fibre path')} tools={<Badge level={v.level} label={v.level === 'good' ? t('As expected') : v.level === 'warning' ? t('Excess loss') : v.level === 'critical' ? t('Over budget') : t('No reading')} />}>
      <ol className="fibre-path">
        {p.hops.map((h, i) => (
          <li key={i} className={`hop ${h.kind}`}>
            {h.fibre_in && <span className="fibre">{t('{m} m of fibre, {db} dB', { m: h.fibre_in.length_m, db: h.fibre_in.loss_db.toFixed(2) })}</span>}
            <span className="what">
              {h.kind === 'pon_port' ? <><span className="odn-kind">PON</span> {h.name}</>
                : h.kind === 'splitter' ? <><span className="odn-kind spl">{h.ratio}</span> {h.code}{h.parent_port_no != null ? <span className="muted"> · {t('port {n}', { n: h.parent_port_no })}</span> : null}</>
                : <><span className="odn-kind">ONU</span>{h.parent_port_no != null ? <span className="muted"> {t('port {n}', { n: h.parent_port_no })}</span> : null}</>}
            </span>
            {h.loss_db != null && h.kind === 'splitter' && <span className="loss num">−{h.loss_db.toFixed(1)} dB</span>}
          </li>
        ))}
      </ol>
      <KV items={[
        [t('Estimated loss'), <span className="num">{p.estimated_loss_db?.toFixed(1)} dB</span>],
        ...(p.budget ? [[t('{cls} budget margin', { cls: p.budget.class }), <span className="num">{p.budget.margin_db.toFixed(1)} dB</span>] as [string, React.ReactNode]] : []),
        [t('Expected ONU Rx'), <span className="num">{dbm(p.expected_onu_rx_dbm)}</span>],
        [t('Measured ONU Rx'), <span className="num">{dbm(p.measured?.onu_rx_dbm)}</span>],
      ]} />
      <p className={`path-verdict ${v.level}`} role="status">{v.text}{p.fibre_documented === false ? ` ${t('Fibre lengths are not documented, so only splitter and connector losses are counted.')}` : ''}</p>
    </Card>
  );
}
