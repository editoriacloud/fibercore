/** OLTs (FC-P6-001 §6.7): list and a detail page with sync, discovery and backup as jobs. */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime, num, type Level } from '../lib/format.ts';
import type { Collector, Job, Olt, Report } from '../lib/types.ts';
import { useCollectors } from '../lib/collectors.ts';
import { Badge, Button, Card, Drawer, Empty, ErrorBox, Icon, KV, Loading, PageHead, toast } from '../components/ui.tsx';
import { JobProgress } from '../components/job.tsx';
import { HBars } from '../components/charts.tsx';
import { OltBackups } from './olt-backups.tsx';

const REACH: Record<string, { level: Level; label: string }> = {
  reachable: { level: 'good', label: 'Reachable' }, unreachable: { level: 'critical', label: 'Unreachable' }, degraded: { level: 'warning', label: 'Degraded' }, unknown: { level: 'neutral', label: 'Unknown' },
};
const reach = (r: string) => REACH[r] ?? { level: 'neutral' as Level, label: r };

export function OltList() {
  const { canAny } = useSession();
  const list = useQuery({ queryKey: ['olts', 'list'], queryFn: ({ signal }) => api.get<Page<Olt>>('/olts', { limit: 500 }, signal) });
  return (
    <>
      <PageHead title="OLTs" sub={list.data ? `${list.data.data.length} total` : undefined}
        actions={canAny('olt:write') ? <Link className="btn primary" to="/olts/new"><Icon name="plus" size={16} />Add OLT</Link> : undefined} />
      <Card title="All OLTs" body={false}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
          <Empty>No OLTs yet. {canAny('olt:write') ? <><Link to="/olts/new">Add one with the wizard</Link>, </> : 'Add one with '}<code className="mono">POST /olts</code>, or try the simulator: <code className="mono">node server.js simulate-olt</code>.</Empty>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="OLTs table">
            <table className="t">
              <thead><tr><th>Name</th><th>Status</th><th>Vendor · model</th><th>Firmware</th><th className="r">ONUs</th><th className="r">PON ports</th><th>Last backup</th><th>Last sync</th></tr></thead>
              <tbody>{list.data.data.map((o) => { const r = reach(o.lifecycle !== 'active' ? 'unknown' : o.reachability); return (
                <tr key={o.id}>
                  <td><Link to="/olts/$oltId" params={{ oltId: o.id }}>{o.name}</Link><div className="muted" style={{ fontSize: 12 }}>{o.mgmt_host}{o.site ? ` · ${o.site.name}` : ''}</div></td>
                  <td><Badge level={r.level} label={o.lifecycle !== 'active' ? o.lifecycle : r.label} /></td>
                  <td>{[o.vendor, o.model].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{o.firmware_version ?? '—'}</td>
                  <td className="r num">{num(o.onu_count)}</td><td className="r num">{num(o.pon_port_count)}</td>
                  <td>{ago(o.last_backup_at)}</td><td>{ago(o.last_inventory_sync_at)}</td>
                </tr>); })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

const route = getRouteApi('/olts/$oltId');

export function OltDetail() {
  const { oltId } = route.useParams();
  const { tab = 'overview' } = route.useSearch();
  const nav = useNavigate();
  const { canAny } = useSession();
  const olt = useQuery({ queryKey: ['olt', oltId], queryFn: ({ signal }) => api.get<Olt>(`/olts/${oltId}`, undefined, signal) });
  const caps = useQuery({ queryKey: ['olt', oltId, 'caps'], queryFn: () => api.get<{ driver_id: string | null; driver_version: string | null; capabilities: Record<string, { support: string; note?: string }> }>(`/olts/${oltId}/capabilities`) });
  const util = useQuery({ queryKey: ['olt', oltId, 'util'], queryFn: () => api.get<Report<{ pon_port: string; onus: number; max_onus: number | null; utilisation_pct: number | null }>>('/reports/pon-utilisation', { olt_id: oltId }) });
  const drivers = useQuery({ queryKey: ['drivers'], staleTime: Infinity, queryFn: () => api.get<{ data: DriverInfo[] }>('/drivers') });
  const [jobId, setJobId] = useState<string | null>(null);
  const [editSettings, setEditSettings] = useState(false);
  const [editVia, setEditVia] = useState(false);
  const collectors = useCollectors(canAny('platform:status'));
  if (olt.isPending) return <Loading />;
  if (olt.isError) return <><PageHead title="OLT" crumbs={<Link to="/olts">OLTs</Link>} /><ErrorBox error={olt.error} retry={() => void olt.refetch()} /></>;
  const o = olt.data;
  const r = reach(o.reachability);
  const has = (c: string) => { const x = caps.data?.capabilities[c]; return !!x && x.support !== 'none'; };
  const start = async (label: string, path: string, body?: unknown) => {
    try { const j = await api.post<Job>(`/olts/${o.id}/${path}`, body); setJobId(j.id); toast('neutral', `${label} started on ${o.name}.`); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  const settingsFields = Object.entries(drivers.data?.data.find((d) => d.id === o.driver_id)?.settings_schema?.properties ?? {});
  const busiest = (util.data?.data ?? []).filter((p) => p.onus > 0).sort((a, b) => (b.utilisation_pct ?? 0) - (a.utilisation_pct ?? 0)).slice(0, 8);
  return (
    <>
      <PageHead title={o.name} crumbs={<Link to="/olts">OLTs</Link>} sub={<Badge level={r.level} label={r.label} />}
        actions={<>
          {canAny('olt:sync') && <Button onClick={() => void start('Sync', 'sync', { import_onus: true })}>Sync</Button>}
          {canAny('olt:sync') && <Button onClick={() => void start('Discovery', 'discover')} reason={caps.data && !has('onu.discover') ? 'capability onu.discover: not supported by this driver' : null}>Discover ONUs</Button>}
          {canAny('olt:write') && settingsFields.length > 0 && <Button onClick={() => setEditSettings(true)}>Driver settings</Button>}
          {canAny('olt:write') && (o.collector_id || (collectors.data?.data ?? []).some((c) => c.status !== 'revoked')) && <Button onClick={() => setEditVia(true)}>Collector</Button>}
          {canAny('olt:backup') && tab !== 'backups' && <Button onClick={() => void start('Backup', 'backups')} reason={caps.data && !has('config.backup') ? 'capability config.backup: not supported by this driver' : null}>Back up config</Button>}
        </>} />
      <div className="tabs" role="tablist" aria-label="OLT sections" style={{ marginBottom: 16 }}>
        {([['overview', 'Overview'], ['backups', 'Config backups']] as const).filter(([k]) => k !== 'backups' || canAny('olt:backup')).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => void nav({ to: '/olts/$oltId', params: { oltId }, search: { tab: k }, replace: true })}>{l}</button>))}
      </div>
      {tab === 'backups' ? <OltBackups oltId={o.id} oltName={o.name} canBackup={caps.data && !has('config.backup') ? 'capability config.backup: not supported by this driver' : null} /> : <>
      {jobId && <div style={{ marginBottom: 16 }}><Card title="Running job" tools={<button type="button" className="btn sm ghost" onClick={() => setJobId(null)}>Dismiss</button>}><JobProgress id={jobId} /></Card></div>}
      <div className="grid g-2" style={{ marginBottom: 16 }}>
        <Card title="Device">
          <KV items={[
            ['Management address', <span className="mono">{o.mgmt_host}</span>],
            ['Reached through', o.collector_id ? `${collectors.data?.data.find((c) => c.id === o.collector_id)?.name ?? 'a collector'} (collector)` : 'this server'], ['Vendor · model', [o.vendor, o.model].filter(Boolean).join(' · ') || null], ['Firmware', o.firmware_version],
            ['Driver', caps.data?.driver_id ? `${caps.data.driver_id} ${caps.data.driver_version ?? ''}` : null], ['Technologies', o.pon_technologies.join(', ').toUpperCase() || null],
            ['ONUs', num(o.onu_count)], ['PON ports', num(o.pon_port_count)], ['Lifecycle', o.lifecycle], ['Last seen', dateTime(o.last_seen_at)],
            ['Last inventory sync', dateTime(o.last_inventory_sync_at)], ['Last config backup', dateTime(o.last_backup_at)],
          ]} />
          <p style={{ marginBottom: 0 }}><Link to="/onus" search={{ olt_id: o.id }}>Show this OLT’s ONUs</Link></p>
        </Card>
        <Card title="Busiest PON ports">
          {util.isPending ? <Loading /> : !busiest.length ? <Empty>No ONUs on any PON port yet.</Empty>
            : <HBars label="PON utilisation" unit="%" max={100} rows={busiest.map((p) => ({ label: p.pon_port, value: p.utilisation_pct ?? 0, note: `${p.onus}${p.max_onus ? ` / ${p.max_onus}` : ''} ONUs` }))} />}
        </Card>
      </div>
      <Card title="What this OLT’s driver can do" body={false}>
        {caps.isPending ? <Loading /> : caps.isError ? <ErrorBox error={caps.error} /> : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Capabilities table">
            <table className="t"><thead><tr><th>Capability</th><th>Support</th><th>Note</th></tr></thead>
              <tbody>{Object.entries(caps.data.capabilities).sort(([a], [b]) => a.localeCompare(b)).map(([k, c]) => (
                <tr key={k}><td className="mono">{k}</td><td><Badge level={c.support === 'full' ? 'good' : c.support === 'none' ? 'neutral' : 'warning'} label={c.support} plain /></td><td className="muted">{c.note ?? ''}</td></tr>))}
              </tbody></table>
          </div>
        )}
      </Card>
      </>}
      {editSettings && <DriverSettings olt={o} fields={settingsFields} onClose={() => setEditSettings(false)} />}
      {editVia && <ReachThrough olt={o} collectors={collectors.data?.data ?? []} onClose={() => setEditVia(false)} />}
    </>
  );
}

/** Which collector, if any, reaches the OLT (FC-P10-009). */
function ReachThrough({ olt, collectors, onClose }: { olt: Olt; collectors: Collector[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(olt.collector_id ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.patch(`/olts/${olt.id}`, { collector_id: value || null }, olt.version);
      void qc.invalidateQueries({ queryKey: ['olt', olt.id] });
      toast('good', value ? `${olt.name} is now reached through ${collectors.find((c) => c.id === value)?.name ?? 'the collector'}.` : `${olt.name} is now reached directly.`); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={`Collector · ${olt.name}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="reach-through" busy={busy}>Save</Button></>}>
      <form id="reach-through" onSubmit={submit}>
        <div className="field"><label htmlFor="rt-via">Reach it through</label><span className="hint" id="rt-via-h">A collector inside the OLT’s network connects to it and runs every poll, sync and provisioning command; the server keeps the driver and the audit log. Credentials are sent sealed to the collector for each session and never stored there.</span>
          <select id="rt-via" className="input" aria-describedby="rt-via-h" value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="">This server (direct)</option>
            {collectors.filter((c) => c.status !== 'revoked' || c.id === olt.collector_id).map((c) => <option key={c.id} value={c.id} disabled={!c.capabilities?.polling && c.id !== olt.collector_id}>{c.name}{c.status === 'revoked' ? ' (revoked)' : c.status !== 'connected' ? ' (not connected)' : !c.capabilities?.polling ? ' (upgrade needed)' : ''}</option>)}
          </select></div>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

interface SettingSchema { type?: string | string[]; description?: string; enum?: unknown[] }
interface DriverInfo { id: string; settings_schema: { properties?: Record<string, SettingSchema> } | null }

/** The OLT's driver settings, as a form generated from the driver's settings schema; keys the schema does not list are kept. */
function DriverSettings({ olt, fields, onClose }: { olt: Olt; fields: [string, SettingSchema][]; onClose: () => void }) {
  const qc = useQueryClient();
  const kind = (f: SettingSchema) => { const t = Array.isArray(f.type) ? f.type.find((x) => x !== 'null') : f.type; return t === 'boolean' ? 'boolean' : t === 'integer' || t === 'number' ? 'number' : 'string'; };
  const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries(fields.map(([k, f]) => {
    const v = olt.driver_settings?.[k];
    return [k, kind(f) === 'boolean' ? v === true : v === undefined || v === null ? '' : String(v)];
  })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const next: Record<string, unknown> = { ...(olt.driver_settings ?? {}) };
    for (const [k, f] of fields) {
      const v = values[k];
      if (v === '' || v === undefined) delete next[k];
      else next[k] = kind(f) === 'number' ? Number(v) : v;
    }
    try {
      await api.patch(`/olts/${olt.id}`, { driver_settings: next }, olt.version);
      void qc.invalidateQueries({ queryKey: ['olt', olt.id] });
      toast('good', `Driver settings of ${olt.name} saved.`); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={`Driver settings · ${olt.name}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="driver-settings" busy={busy}>Save</Button></>}>
      <form id="driver-settings" onSubmit={submit}>
        <p className="muted" style={{ marginTop: 0 }}>Settings of <span className="mono">{olt.driver_id}</span> for this OLT. Leave a field empty to use the driver’s default.</p>
        {fields.map(([k, f]) => kind(f) === 'boolean' ? (
          <div className="field" key={k}><label className="check"><input type="checkbox" checked={values[k] === true} onChange={(e) => setValues((x) => ({ ...x, [k]: e.target.checked }))} /> <span className="mono">{k}</span></label>
            {f.description && <span className="hint">{f.description}</span>}</div>
        ) : (
          <div className="field" key={k}><label htmlFor={`ds-${k}`} className="mono">{k}</label>{f.description && <span className="hint" id={`ds-${k}-h`}>{f.description}</span>}
            <input id={`ds-${k}`} className="input mono" type={kind(f) === 'number' ? 'number' : 'text'} aria-describedby={f.description ? `ds-${k}-h` : undefined}
              value={String(values[k] ?? '')} onChange={(e) => setValues((x) => ({ ...x, [k]: e.target.value }))} /></div>
        ))}
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
