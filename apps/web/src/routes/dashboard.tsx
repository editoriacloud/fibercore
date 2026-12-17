/** Dashboard (FC-P6-001 §6.1, FR-RPT-001): every tile links to the matching filtered list. */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, jobKind, jobStatus, num, pct, SEVERITY } from '../lib/format.ts';
import type { Incident, Job, Report, UnauthorizedOnu } from '../lib/types.ts';
import { Badge, Card, Empty, ErrorBox, Loading, PageHead, Shape } from '../components/ui.tsx';
import { Histogram, HBars, SegBar } from '../components/charts.tsx';

interface StatusRow { group_id: string; group_name: string; total: number; online: number; down: number; los: number; dying_gasp: number; offline: number; disabled: number; unknown: number; online_pct: number }

export function Dashboard() {
  const { canAny } = useSession();
  const status = useQuery({ queryKey: ['dashboard', 'status'], queryFn: () => api.get<Report<StatusRow>>('/reports/onu-status'), refetchInterval: 60_000 });
  const levels = useQuery({ queryKey: ['dashboard', 'levels'], queryFn: () => api.get<Report<{ signal_level: string; onus: number }>>('/reports/signal-levels'), refetchInterval: 60_000 });
  const hist = useQuery({ queryKey: ['dashboard', 'hist'], queryFn: () => api.get<Report<{ rx_dbm_floor: number; onus: number }>>('/reports/signal-histogram'), refetchInterval: 300_000 });
  const alarms = useQuery({ queryKey: ['alarm-summary'], enabled: canAny('alarm:read'), queryFn: () => api.get<{ active: Record<string, number>; open_incidents: number }>('/alarms/summary') });
  const incidents = useQuery({ queryKey: ['incidents', 'open'], enabled: canAny('alarm:read'), queryFn: () => api.get<Page<Incident>>('/incidents', { status: 'open,acknowledged', limit: 3 }) });
  const waiting = useQuery({ queryKey: ['unauthorized', 'dash'], enabled: canAny('discovery:read'), queryFn: () => api.get<Page<UnauthorizedOnu>>('/discovery/unauthorized-onus', { limit: 6 }) });
  const jobs = useQuery({ queryKey: ['jobs', 'recent'], enabled: canAny('job:read'), queryFn: () => api.get<Page<Job>>('/jobs', { limit: 8 }) });

  if (status.isError) return <><PageHead title="Dashboard" /><ErrorBox error={status.error} retry={() => void status.refetch()} /></>;
  const rows = status.data?.data ?? [];
  const t = rows.reduce((a, r) => ({ total: a.total + r.total, online: a.online + r.online, los: a.los + r.los, gasp: a.gasp + r.dying_gasp, offline: a.offline + r.offline, unknown: a.unknown + r.unknown }),
    { total: 0, online: 0, los: 0, gasp: 0, offline: 0, unknown: 0 });
  const lv = Object.fromEntries((levels.data?.data ?? []).map((r) => [r.signal_level, r.onus]));
  const weak = (lv.warning ?? 0) + (lv.critical ?? 0);
  const sev = alarms.data?.active ?? {};
  const activeAlarms = Object.values(sev).reduce((a, b) => a + b, 0);
  const inc = incidents.data?.data[0];

  return (
    <>
      <PageHead title="Dashboard" sub={status.data ? `Updated ${ago(status.data.generated_at)}` : undefined} />
      <div className={`grid g-4${status.isFetching && status.data ? ' loading' : ''}`} style={{ marginBottom: 16 }}>
        <Tile to="/onus" search={{ oper_state: 'online' }} label="ONUs online" hero
          value={status.isPending ? '…' : t.total ? pct((100 * t.online) / t.total) : '—'} note={`${num(t.online)} of ${num(t.total)}`} />
        <Tile to="/onus" search={{ oper_state: 'los,offline,dying_gasp,power_off' }} label="Offline or LOS" value={num(t.los + t.offline + t.gasp)}
          note={<><span className="nb"><Shape level="critical" /> {num(t.los)} LOS</span> <span className="nb"><Shape level="serious" /> {num(t.offline)} offline</span> <span className="nb"><Shape level="neutral" /> {num(t.gasp)} power off</span></>} />
        <Tile to="/onus" search={{ signal_level: 'warning,critical' }} label="Weak signal" value={levels.isPending ? '…' : num(weak)}
          note={<><span className="nb"><Shape level="warning" /> {num(lv.warning ?? 0)} weak</span> <span className="nb"><Shape level="critical" /> {num(lv.critical ?? 0)} critical</span></>} />
        {canAny('alarm:read')
          ? <Tile to="/alarms" label="Active alarms" value={alarms.isPending ? '…' : num(activeAlarms)}
              note={<>{(['critical', 'major', 'minor'] as const).map((k) => <span key={k} className="nb"><Shape level={SEVERITY[k]!.level} /> {num(sev[k] ?? 0)} {k} </span>)}</>} />
          : <Tile to="/onus" search={{ oper_state: 'unknown' }} label="Not yet polled" value={num(t.unknown)} note="ONUs with no status reading yet" />}
      </div>

      {inc && (
        <section className="card incident-banner" aria-label="Active incident" style={{ marginBottom: 16 }}>
          <div className="card-body">
            <Badge level={SEVERITY[inc.severity]?.level ?? 'critical'} label={`${inc.ref} · ${SEVERITY[inc.severity]?.label ?? inc.severity}`} />
            <strong>{inc.title}</strong>
            <span className="muted">{inc.location?.name ? `at ${inc.location.name} · ` : ''}{num(inc.affected_onu_count)} ONUs affected{inc.confidence !== null ? ` · confidence ${pct(inc.confidence * 100, 0)}` : ''} · since {ago(inc.started_at)}</span>
            <Link to="/alarms" search={{ tab: 'incidents' }} className="btn sm" style={{ marginInlineStart: 'auto' }}>Open incidents</Link>
          </div>
        </section>
      )}

      <div className="grid g-main" style={{ marginBottom: 16 }}>
        <Card title="ONU status by OLT">
          {status.isPending ? <Loading /> : rows.length === 0 ? <Empty>No ONUs yet. <Link to="/olts">Add an OLT</Link> and run a sync to import its ONUs.</Empty> : (
            <>
              <SegBar label="All ONUs by status" parts={[
                { label: 'Online', value: t.online, level: 'good' }, { label: 'LOS', value: t.los, level: 'critical' }, { label: 'Offline', value: t.offline, level: 'serious' },
                { label: 'Power off', value: t.gasp, level: 'neutral' }, { label: 'Unknown', value: t.unknown, level: 'neutral' }]} />
              <h3 style={{ marginTop: 16 }}>Online share per OLT</h3>
              <HBars label="Online share per OLT" unit="%" max={100} rows={rows.slice().sort((a, b) => a.online_pct - b.online_pct).slice(0, 10).map((r) => ({ label: r.group_name, value: r.online_pct, note: `${num(r.online)} / ${num(r.total)}` }))} />
            </>
          )}
        </Card>
        <Card title="Waiting for authorization" tools={canAny('discovery:read') && <Link to="/unconfigured" className="btn sm ghost">View all</Link>} body={false}>
          {!canAny('discovery:read') ? <Empty>You cannot see discovery.</Empty> : waiting.isPending ? <Loading /> : !waiting.data?.data.length
            ? <Empty>Nothing waiting. New ONUs appear here as soon as an OLT reports them.</Empty>
            : <ul className="feed">{waiting.data.data.map((u) => (
                <li key={u.id}><span className="mono">{u.serial_number}</span><span className="muted">{u.olt_name} · {u.pon_port}</span><time dateTime={u.first_seen_at}>{ago(u.first_seen_at)}</time></li>))}
              </ul>}
        </Card>
      </div>

      <div className="grid g-main">
        <Card title="Receive power distribution">
          {hist.isPending ? <Loading /> : !hist.data?.data.length ? <Empty>No optical readings yet. They arrive with the first telemetry poll.</Empty>
            : <Histogram label="ONUs per 1 dB of receive power" bins={hist.data.data.map((r) => ({ x: r.rx_dbm_floor, n: r.onus }))} thresholds={[{ x: -27, label: 'Critical −27' }, { x: -25, label: 'Weak −25' }]} />}
        </Card>
        <Card title="Recent jobs" tools={canAny('job:read') && <Link to="/jobs" className="btn sm ghost">All jobs</Link>} body={false}>
          {jobs.isPending ? <Loading /> : !jobs.data?.data.length ? <Empty>No jobs yet.</Empty> : (
            <ul className="feed">{jobs.data.data.map((j) => { const s = jobStatus(j.status); return (
              <li key={j.id}><Shape level={s.level} /><Link to="/jobs" search={{ job: j.id }}>{jobKind(j.kind)}{j.dry_run ? ' (preview)' : ''}</Link><span className="muted">{s.label}</span><time dateTime={j.queued_at}>{ago(j.queued_at)}</time></li>); })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function Tile({ to, search, label, value, note, hero }: { to: string; search?: Record<string, string>; label: string; value: string; note?: React.ReactNode; hero?: boolean }) {
  return (
    <div className="card tile">
      <Link to={to} search={search} className="tile-link">
        <div className="label">{label}</div>
        <div className={`value num${hero ? ' hero' : ''}`}>{value}</div>
        {note && <div className="delta">{note}</div>}
      </Link>
    </div>
  );
}
