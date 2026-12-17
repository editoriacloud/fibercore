/**
 * ONU detail (FC-P6-001 §6.3): state first, actions gated by permission
 * (hidden) and capability (disabled with the reason), every change a job (D41).
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime, dbm, num, onuState, signalLevel, SIGNAL } from '../lib/format.ts';
import type { Job, Onu } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, KV, Loading, PageHead, toast } from '../components/ui.tsx';
import { JobProgress } from '../components/job.tsx';
import { LineChart } from '../components/charts.tsx';
import { FibrePath } from '../components/odn.tsx';

const route = getRouteApi('/onus/$onuId');

type Caps = Record<string, { support: string; note?: string }>;
type Action = { key: string; label: string; perm: string; cap: string; path: string; confirm?: string; danger?: boolean; type?: boolean };

export function OnuDetail() {
  const { onuId } = route.useParams();
  const { tab = 'overview' } = route.useSearch();
  const nav = useNavigate();
  const { canAny } = useSession();
  const qc = useQueryClient();
  const onu = useQuery({ queryKey: ['onu', onuId], queryFn: ({ signal }) => api.get<Onu>(`/onus/${onuId}`, undefined, signal) });
  const caps = useQuery({ queryKey: ['olt', onu.data?.olt_id, 'caps'], enabled: !!onu.data, staleTime: 300_000,
    queryFn: () => api.get<{ capabilities: Caps }>(`/olts/${onu.data!.olt_id}/capabilities`) });
  const [pending, setPending] = useState<Action | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  if (onu.isPending) return <Loading />;
  if (onu.isError) return <><PageHead title="ONU" crumbs={<Link to="/onus">ONUs</Link>} /><ErrorBox error={onu.error} retry={() => void onu.refetch()} /></>;
  const o = onu.data;
  const st = onuState(o.admin_state !== 'enabled' ? 'disabled' : o.oper_state);
  const sig = SIGNAL[signalLevel(o.latest?.onu_rx_dbm, o.latest?.signal_level)]!;
  const name = o.external_ref ?? o.description ?? o.serial_number ?? 'ONU';
  const provisioned = o.provisioning_status === 'provisioned';

  const actions: Action[] = [
    { key: 'reboot', label: 'Reboot', perm: 'onu:reboot', cap: 'onu.reboot', path: 'reboot', confirm: 'The customer loses service for about a minute while the ONU restarts.' },
    o.admin_state === 'enabled'
      ? { key: 'disable', label: 'Disable', perm: 'onu:suspend', cap: 'onu.disable', path: 'disable', confirm: 'The customer loses service until the ONU is enabled again.' }
      : { key: 'enable', label: 'Enable', perm: 'onu:suspend', cap: 'onu.enable', path: 'enable' },
    { key: 'factory', label: 'Factory reset', perm: 'onu:factory_reset', cap: 'onu.factory_reset', path: 'factory-reset', confirm: 'All settings on the ONU are erased.', danger: true },
    { key: 'delete', label: 'Delete', perm: 'onu:delete', cap: 'onu.delete', path: '', danger: true, type: true },
  ];
  const reason = (a: Action): string | null => {
    const c = caps.data?.capabilities[a.cap];
    if (a.key === 'factory') return `capability ${a.cap}: needs TR-069 (ACS) management, which is not configured`;
    if (caps.data && (!c || c.support === 'none')) return `capability ${a.cap}: ${c?.note ?? 'not supported by this OLT\'s driver'}`;
    if (!provisioned && a.key !== 'delete') return `The ONU is ${o.provisioning_status.replace('_', ' ')}; only provisioned ONUs can be changed.`;
    return null;
  };
  const run = async (a: Action) => {
    const j = a.key === 'delete' ? await api.del<Job>(`/onus/${o.id}`) : await api.post<Job>(`/onus/${o.id}/${a.path}`);
    setJobId(j.id);
    toast('neutral', `${a.label} queued for ${name}.`, <Link to="/jobs" search={{ job: j.id }}>Open job</Link>);
    void qc.invalidateQueries({ queryKey: ['onu', o.id] });
  };
  const setTab = (t: string) => void nav({ to: '/onus/$onuId', params: { onuId }, search: { tab: t }, replace: true });

  return (
    <>
      <PageHead title={name} crumbs={<><Link to="/onus">ONUs</Link> / <Link to="/olts/$oltId" params={{ oltId: o.olt_id }}>{o.olt_name}</Link> / {o.pon_port_name}:{o.onu_index}</>}
        sub={<Badge level={st.level} label={st.label} />}
        actions={<>
          {canAny('onu:update') && <Button onClick={() => setEditing(true)}>Edit</Button>}
          {actions.filter((a) => canAny(a.perm)).map((a) => (
            <Button key={a.key} kind={a.danger ? 'danger' : undefined} reason={reason(a)} onClick={() => (a.confirm || a.type ? setPending(a) : void run(a).catch((e) => toast('critical', String((e as Error).message))))}>{a.label}</Button>
          ))}
        </>} />
      {editing && <OnuEdit onu={o} onClose={() => setEditing(false)} />}

      <div className="grid g-4" style={{ marginBottom: 16 }}>
        <div className="card tile"><div className="label">Status</div><div className="value"><Badge level={st.level} label={st.label} /></div>
          <div className="delta">{o.oper_state_changed_at ? `since ${ago(o.oper_state_changed_at)}` : 'no change recorded'}{o.last_down_cause ? ` · last cause ${o.last_down_cause.replace(/_/g, ' ')}` : ''}</div></div>
        <div className="card tile"><div className="label">ONU Rx</div><div className="value num">{dbm(o.latest?.onu_rx_dbm)}</div>
          <div className="delta"><Badge level={sig.level} label={sig.label} plain /> · OLT Rx {dbm(o.latest?.olt_rx_dbm)}</div></div>
        <div className="card tile"><div className="label">Location</div><div className="value" style={{ fontSize: 18 }}>{o.olt_name} · {o.pon_port_name}:{o.onu_index}</div>
          <div className="delta">{o.latest?.distance_m != null ? `${num(o.latest.distance_m)} m` : 'distance unknown'}{o.address ? ` · ${o.address}` : ''}</div></div>
        <div className="card tile"><div className="label">Device</div><div className="value mono" style={{ fontSize: 16 }}>{o.serial_number ?? '—'}</div>
          <div className="delta">{o.model ?? o.equipment_id ?? 'model unknown'}{o.firmware_version ? ` · ${o.firmware_version}` : ''}</div></div>
      </div>

      {jobId && <Card title="Last action" tools={<button type="button" className="btn sm ghost" onClick={() => setJobId(null)}>Dismiss</button>}><JobProgress id={jobId} /></Card>}

      <div className="tabs" role="tablist" aria-label="ONU sections" style={{ marginTop: 16 }}>
        {[['overview', 'Overview'], ['events', 'Events'], ...(canAny('odn:read') ? [['path', 'Fibre path']] : []), ['details', 'Details']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k!)}>{l}</button>)}
      </div>
      {tab === 'overview' && <Overview onu={o} />}
      {tab === 'events' && <Events onuId={o.id} />}
      {tab === 'path' && <FibrePath onuId={o.id} />}
      {tab === 'details' && (
        <Card title="Details">
          <KV items={[
            ['Serial number', <span className="mono">{o.serial_number}</span>], ['Customer reference', o.external_ref], ['Description', o.description], ['Address', o.address],
            ['Admin state', o.admin_state], ['Provisioning', o.provisioning_status.replace('_', ' ')], ['Management', o.management_mode.replace(/_/g, ' ')],
            ['Vendor', o.vendor_code], ['Equipment ID', o.equipment_id], ['Firmware', o.firmware_version], ['MAC address', o.mac_address],
            ['Last online', dateTime(o.last_online_at)], ['Last offline', dateTime(o.last_offline_at)], ['Created', dateTime(o.created_at)], ['Tags', o.tags.length ? o.tags.join(', ') : null],
          ]} />
        </Card>
      )}

      <Confirm open={!!pending} title={pending ? `${pending.label} ${name}?` : ''} action={pending?.label ?? ''} danger={pending?.danger}
        body={pending?.type ? <>The ONU is removed from the OLT and from FiberCore. The customer loses service.</> : pending?.confirm}
        typeToConfirm={pending?.type ? (o.external_ref ?? o.serial_number ?? undefined) : undefined}
        onConfirm={async () => { await run(pending!); if (pending?.key === 'delete') void nav({ to: '/onus' }); }} onClose={() => setPending(null)} />
    </>
  );
}

/** Edit the ONU's record in FiberCore (PATCH with If-Match, D21); nothing is sent to the OLT. */
function OnuEdit({ onu, onClose }: { onu: Onu; onClose: () => void }) {
  const qc = useQueryClient();
  const geo = onu as Onu & { lat?: number | null; lng?: number | null };
  const [f, setF] = useState({ external_ref: onu.external_ref ?? '', description: onu.description ?? '', address: onu.address ?? '', tags: onu.tags.join(', '), lat: geo.lat != null ? String(geo.lat) : '', lng: geo.lng != null ? String(geo.lng) : '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const tags = [...new Set(f.tags.split(',').map((t) => t.trim()).filter(Boolean))];
    const body: Record<string, unknown> = {};
    const str = (v: string) => v.trim() || null;
    if (str(f.external_ref) !== onu.external_ref) body.external_ref = str(f.external_ref);
    if (str(f.description) !== onu.description) body.description = str(f.description);
    if (str(f.address) !== onu.address) body.address = str(f.address);
    if (tags.join('\u0000') !== onu.tags.join('\u0000')) body.tags = tags;
    const lat = f.lat.trim() ? Number(f.lat) : null, lng = f.lng.trim() ? Number(f.lng) : null;
    if ((lat === null) !== (lng === null) || (lat !== null && (!Number.isFinite(lat) || Math.abs(lat) > 90)) || (lng !== null && (!Number.isFinite(lng) || Math.abs(lng) > 180))) {
      setErr(new Error('Give both latitude (−90 to 90) and longitude (−180 to 180), or neither.')); setBusy(false); return;
    }
    if (lat !== (geo.lat ?? null) || lng !== (geo.lng ?? null)) { body.lat = lat; body.lng = lng; }
    try {
      if (Object.keys(body).length) {
        const saved = await api.patch<Onu>(`/onus/${onu.id}`, body, onu.version);
        qc.setQueryData(['onu', onu.id], (old: Onu | undefined) => (old ? { ...old, ...saved } : saved));
        void qc.invalidateQueries({ queryKey: ['onus'] });
        toast('good', 'ONU saved.');
      }
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title="Edit ONU" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="onu-form" busy={busy}>Save</Button></>}>
      <form id="onu-form" onSubmit={submit}>
        {err != null && <ErrorBox error={err} />}
        <p className="muted" style={{ marginTop: 0 }}>These fields live in FiberCore; the OLT is not changed.</p>
        <div className="field"><label htmlFor="e-ref">Customer reference</label><span className="hint" id="e-ref-h">Your billing or CRM identifier for this subscriber.</span>
          <input id="e-ref" className="input" aria-describedby="e-ref-h" value={f.external_ref} onChange={set('external_ref')} maxLength={128} /></div>
        <div className="field"><label htmlFor="e-desc">Description</label><input id="e-desc" className="input" value={f.description} onChange={set('description')} maxLength={500} /></div>
        <div className="field"><label htmlFor="e-addr">Address</label><textarea id="e-addr" className="input" rows={2} value={f.address} onChange={set('address')} maxLength={500} /></div>
        <div className="field"><label htmlFor="e-tags">Tags</label><span className="hint" id="e-tags-h">Separate with commas.</span>
          <input id="e-tags" className="input" aria-describedby="e-tags-h" value={f.tags} onChange={set('tags')} /></div>
        <fieldset className="plain"><legend>Location on the map</legend>
          <div className="form-grid">
            <div className="field"><label htmlFor="e-lat">Latitude</label><input id="e-lat" className="input" inputMode="decimal" value={f.lat} onChange={set('lat')} placeholder="-1.29207" /></div>
            <div className="field"><label htmlFor="e-lng">Longitude</label><input id="e-lng" className="input" inputMode="decimal" value={f.lng} onChange={set('lng')} placeholder="36.82195" /></div>
          </div>
          <p className="hint" style={{ marginTop: 0 }}>Technicians can also save it on site from the Field view.</p>
        </fieldset>
      </form>
    </Drawer>
  );
}

const RANGES = { '24h': 86400_000, '7d': 7 * 86400_000, '30d': 30 * 86400_000 } as const;

function Overview({ onu }: { onu: Onu }) {
  const [range, setRange] = useState<keyof typeof RANGES>('24h');
  const from = new Date(Math.floor(Date.now() / 60_000) * 60_000 - RANGES[range]).toISOString();
  const m = useQuery({ queryKey: ['onu', onu.id, 'optical', range], queryFn: () => api.get<{ series: { metric: string; aggregation: string; points: [number, number | null][] }[]; thresholds: { onu_rx_dbm: { warning: number | null; critical: number | null } } }>(`/onus/${onu.id}/metrics`, { family: 'optical', from }) });
  const t = useQuery({ queryKey: ['onu', onu.id, 'traffic', '24h'], queryFn: () => api.get<{ series: { metric: string; points: [number, number | null][] }[] }>(`/onus/${onu.id}/metrics`, { family: 'traffic' }) });
  const rx = m.data?.series.find((s) => s.metric === 'onu_rx_dbm' && s.aggregation === 'avg');
  const th = m.data?.thresholds.onu_rx_dbm;
  const down = t.data?.series.find((s) => s.metric === 'out_bps');
  return (
    <div className="grid g-2">
      <Card title="Receive power" tools={<div className="seg" role="group" aria-label="Period">{(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((r) => <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>{r.replace('h', ' h').replace('d', ' days')}</button>)}</div>}>
        {m.isPending ? <Loading /> : m.isError ? <ErrorBox error={m.error} /> : <LineChart label="ONU Rx (dBm)" unit="dBm" points={rx?.points ?? []}
          thresholds={[...(th?.warning != null ? [{ y: th.warning, label: `Weak ${num(th.warning)}` }] : []), ...(th?.critical != null ? [{ y: th.critical, label: `Critical ${num(th.critical)}` }] : [])]} />}
      </Card>
      <Card title="Traffic to the customer, 24 h">
        {t.isPending ? <Loading /> : t.isError ? <ErrorBox error={t.error} /> : <LineChart label="Downstream (Mbit/s)" unit="Mbit/s" points={(down?.points ?? []).map(([x, y]) => [x, y === null ? null : y / 1e6])} />}
      </Card>
    </div>
  );
}

function Events({ onuId }: { onuId: string }) {
  const h = useQuery({ queryKey: ['onu', onuId, 'history'], queryFn: () => api.get<Page<{ changed_at: string; from_state: string | null; to_state: string; cause: string | null; source: string }>>(`/onus/${onuId}/state-history`, { limit: 100 }) });
  if (h.isPending) return <Loading />;
  if (h.isError) return <ErrorBox error={h.error} retry={() => void h.refetch()} />;
  return (
    <Card title="Status changes" body={false}>
      {!h.data.data.length ? <Empty>No status changes recorded yet.</Empty> : (
        <ul className="feed">{h.data.data.map((e, i) => { const to = onuState(e.to_state); return (
          <li key={i}><Badge level={to.level} label={to.label} /><span className="muted">from {onuState(e.from_state).label}{e.cause ? ` · ${e.cause.replace(/_/g, ' ')}` : ''} · {e.source}</span><time dateTime={e.changed_at}>{dateTime(e.changed_at)}</time></li>); })}
        </ul>
      )}
    </Card>
  );
}
