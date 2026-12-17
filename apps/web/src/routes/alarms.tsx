/** Alarms and incidents (FC-P6-001 §6.5): correlated incidents first, child alarms grouped under them. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, num, pct, SEVERITY } from '../lib/format.ts';
import type { Alarm, Incident } from '../lib/types.ts';
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';

const route = getRouteApi('/alarms');
const sevOf = (s: string) => SEVERITY[s] ?? { level: 'neutral' as const, label: s };

export function Alarms() {
  const { tab = 'alarms', severity } = route.useSearch();
  const nav = useNavigate();
  const set = (p: { tab?: string; severity?: string }) => void nav({ to: '/alarms', search: { tab, severity, ...p }, replace: true });
  const summary = useQuery({ queryKey: ['alarm-summary'], queryFn: () => api.get<{ active: Record<string, number>; open_incidents: number }>('/alarms/summary') });
  const active = summary.data ? Object.values(summary.data.active).reduce((a, b) => a + b, 0) : undefined;
  return (
    <>
      <PageHead title="Alarms" />
      <div className="tabs" role="tablist" aria-label="Alarm views">
        <button type="button" role="tab" aria-selected={tab === 'alarms'} onClick={() => set({ tab: 'alarms' })}>Active alarms{active !== undefined && <span className="n">{num(active)}</span>}</button>
        <button type="button" role="tab" aria-selected={tab === 'incidents'} onClick={() => set({ tab: 'incidents' })}>Incidents{summary.data && <span className="n">{num(summary.data.open_incidents)}</span>}</button>
      </div>
      {tab === 'incidents' ? <Incidents /> : <AlarmTable severity={severity} onSeverity={(s) => set({ severity: s })} />}
    </>
  );
}

function AlarmTable({ severity, onSeverity }: { severity?: string; onSeverity: (s?: string) => void }) {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['alarms', severity], queryFn: ({ signal }) => api.get<Page<Alarm>>('/alarms', { status: 'active,acknowledged', severity, limit: 200 }, signal) });
  const ack = async (a: Alarm) => {
    try { await api.post(`/alarms/${a.id}/acknowledge`, {}); toast('good', 'Alarm acknowledged.'); void qc.invalidateQueries({ queryKey: ['alarms'] }); void qc.invalidateQueries({ queryKey: ['alarm-summary'] }); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  return (
    <Card title="Active and acknowledged" body={false} tools={
      <div className="seg" role="group" aria-label="Severity">
        {[undefined, 'critical', 'major', 'minor', 'warning'].map((s) => <button key={s ?? 'all'} type="button" aria-pressed={severity === s} onClick={() => onSeverity(s)}>{s ? sevOf(s).label : 'All'}</button>)}
      </div>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
        <Empty>No active alarms{severity ? ` with severity ${severity}` : ''}. Alarms raised by OLT traps and polling appear here within seconds.</Empty>
      ) : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Alarms table">
          <table className="t">
            <thead><tr><th>Severity</th><th>Alarm</th><th>Object</th><th>Since</th><th className="r">Count</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{list.data.data.map((a) => { const s = sevOf(a.severity); return (
              <tr key={a.id}>
                <td><Badge level={s.level} label={s.label} /></td>
                <td>{a.summary}<div className="muted mono" style={{ fontSize: 12 }}>{a.type}</div>{a.incident_id && <div className="muted" style={{ fontSize: 12 }}>Part of an incident</div>}</td>
                <td>{a.onu_id ? <Link to="/onus/$onuId" params={{ onuId: a.onu_id }}>{a.object.name}</Link> : a.olt_id && a.object.type === 'olt' ? <Link to="/olts/$oltId" params={{ oltId: a.olt_id }}>{a.object.name}</Link> : a.object.name}<div className="muted" style={{ fontSize: 12 }}>{a.object.type.replace('_', ' ')}</div></td>
                <td>{ago(a.first_seen_at)}</td>
                <td className="r num">{num(a.occurrence_count)}</td>
                <td className="r">{a.acknowledged_at ? <span className="muted">Acknowledged</span> : canAny('alarm:ack') && <Button size="sm" onClick={() => void ack(a)} aria-label={`Acknowledge ${a.summary}`}>Acknowledge</Button>}</td>
              </tr>); })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Incidents() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['incidents', 'list'], queryFn: ({ signal }) => api.get<Page<Incident>>('/incidents', { status: 'open,acknowledged', limit: 100 }, signal) });
  const ack = async (i: Incident) => {
    try { await api.post(`/incidents/${i.id}/acknowledge`, {}); toast('good', `${i.ref} acknowledged.`); void qc.invalidateQueries({ queryKey: ['incidents'] }); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorBox error={list.error} retry={() => void list.refetch()} />;
  if (!list.data.data.length) return <Card title="Open incidents"><Empty>No open incidents. When many ONUs behind one PON port or splitter fail together, FiberCore raises one incident here instead of many alarms.</Empty></Card>;
  return (
    <div className="grid">
      {list.data.data.map((i) => { const s = sevOf(i.severity); return (
        <Card key={i.id} title={<>{i.ref} · {i.title}</>} tools={<>
          <Badge level={s.level} label={s.label} />
          {!i.acknowledged_at && canAny('alarm:ack') && <Button size="sm" onClick={() => void ack(i)}>Acknowledge</Button>}
        </>}>
          <p style={{ marginTop: 0 }}>{i.probable_cause ?? 'Cause under analysis.'}</p>
          <div className="kv-inline">
            <span><strong className="num">{num(i.affected_onu_count)}</strong> ONUs affected{i.descendant_onu_count ? ` of ${num(i.descendant_onu_count)}` : ''}</span>
            {i.recovered_onu_count > 0 && <span><strong className="num">{num(i.recovered_onu_count)}</strong> recovered</span>}
            {i.location && <span>Location <strong>{i.location.name}</strong></span>}
            {i.confidence !== null && <span>Confidence <strong>{pct(i.confidence * 100, 0)}</strong></span>}
            <span>Since <strong>{ago(i.started_at)}</strong></span>
            {i.in_maintenance && <span className="pill">In maintenance window</span>}
            {i.acknowledged_at && <span className="pill">Acknowledged</span>}
          </div>
        </Card>); })}
    </div>
  );
}
