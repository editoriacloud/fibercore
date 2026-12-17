/** OLTs (FC-P6-001 §6.7): list and a detail page with sync, discovery and backup as jobs. */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime, num, type Level } from '../lib/format.ts';
import type { Job, Olt, Report } from '../lib/types.ts';
import { Badge, Button, Card, Empty, ErrorBox, Icon, KV, Loading, PageHead, toast } from '../components/ui.tsx';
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
  const [jobId, setJobId] = useState<string | null>(null);
  if (olt.isPending) return <Loading />;
  if (olt.isError) return <><PageHead title="OLT" crumbs={<Link to="/olts">OLTs</Link>} /><ErrorBox error={olt.error} retry={() => void olt.refetch()} /></>;
  const o = olt.data;
  const r = reach(o.reachability);
  const has = (c: string) => { const x = caps.data?.capabilities[c]; return !!x && x.support !== 'none'; };
  const start = async (label: string, path: string, body?: unknown) => {
    try { const j = await api.post<Job>(`/olts/${o.id}/${path}`, body); setJobId(j.id); toast('neutral', `${label} started on ${o.name}.`); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  const busiest = (util.data?.data ?? []).filter((p) => p.onus > 0).sort((a, b) => (b.utilisation_pct ?? 0) - (a.utilisation_pct ?? 0)).slice(0, 8);
  return (
    <>
      <PageHead title={o.name} crumbs={<Link to="/olts">OLTs</Link>} sub={<Badge level={r.level} label={r.label} />}
        actions={<>
          {canAny('olt:sync') && <Button onClick={() => void start('Sync', 'sync', { import_onus: true })}>Sync</Button>}
          {canAny('olt:sync') && <Button onClick={() => void start('Discovery', 'discover')} reason={caps.data && !has('onu.discover') ? 'capability onu.discover: not supported by this driver' : null}>Discover ONUs</Button>}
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
            ['Management address', <span className="mono">{o.mgmt_host}</span>], ['Vendor · model', [o.vendor, o.model].filter(Boolean).join(' · ') || null], ['Firmware', o.firmware_version],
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
    </>
  );
}
