/** Jobs (FC-P6-001 §6.6): every device change is a job; ?job=<id> opens its steps in a drawer. */
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime, duration, jobKind, jobStatus, JOB_DONE } from '../lib/format.ts';
import type { Job } from '../lib/types.ts';
import { Badge, Button, Card, Drawer, Empty, ErrorBox, KV, Loading, PageHead, toast } from '../components/ui.tsx';
import { JobProgress, PlanPreview, useJob } from '../components/job.tsx';

const route = getRouteApi('/jobs');
const STATUSES = ['queued', 'running', 'succeeded', 'succeeded_with_warnings', 'failed', 'rolled_back', 'cancelled'];

export function Jobs() {
  const { job, status } = route.useSearch();
  const nav = useNavigate();
  const set = (p: { job?: string; status?: string }) => void nav({ to: '/jobs', search: { job, status, ...p }, replace: !('job' in p) });
  const list = useQuery({ queryKey: ['jobs', 'list', status], queryFn: ({ signal }) => api.get<Page<Job>>('/jobs', { status, limit: 200 }, signal),
    refetchInterval: (q) => (q.state.data?.data.some((j) => !JOB_DONE.has(j.status)) ? 3000 : 30_000) });
  return (
    <>
      <PageHead title="Jobs" sub="Device changes, syncs, discovery and backups" />
      <Card title="Recent jobs" body={false} tools={
        <><label className="sr-only" htmlFor="job-st">Status</label>
          <select id="job-st" className="input" value={status ?? ''} onChange={(e) => set({ status: e.target.value || undefined })}>
            <option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{jobStatus(s).label}</option>)}
          </select></>}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? <Empty>No jobs{status ? ` with status ${jobStatus(status).label.toLowerCase()}` : ''}.</Empty> : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Jobs table">
            <table className="t">
              <thead><tr><th>Job</th><th>Status</th><th>Target</th><th>Requested by</th><th>Queued</th><th className="r">Duration</th></tr></thead>
              <tbody>{list.data.data.map((j) => { const s = jobStatus(j.status); return (
                <tr key={j.id} className="clickable" onClick={() => set({ job: j.id })}>
                  <td><button type="button" className="linkish" onClick={(e) => { e.stopPropagation(); set({ job: j.id }); }}>{jobKind(j.kind)}{j.dry_run ? ' (preview)' : ''}</button></td>
                  <td><Badge level={s.level} label={s.label} /></td>
                  <td className="muted">{j.target ? `${j.target.type} ${j.target.id.slice(-8)}` : '—'}</td>
                  <td className="muted">{j.requested_by?.type ?? '—'}</td>
                  <td>{ago(j.queued_at)}</td>
                  <td className="r num">{j.started_at && j.finished_at ? duration(Date.parse(j.finished_at) - Date.parse(j.started_at)) : JOB_DONE.has(j.status) ? '—' : 'running'}</td>
                </tr>); })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {job && <JobDrawer id={job} onClose={() => set({ job: undefined })} />}
    </>
  );
}

function JobDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { canAny } = useSession();
  const q = useJob(id);
  const j = q.data;
  const cancel = async () => { try { await api.post(`/jobs/${id}/cancel`); toast('neutral', 'Cancellation requested.'); void q.refetch(); } catch (e) { toast('critical', (e as Error).message); } };
  return (
    <Drawer open title={j ? jobKind(j.kind) : 'Job'} onClose={onClose}
      footer={<>{j && !JOB_DONE.has(j.status) && canAny('job:cancel') && <Button kind="danger" onClick={() => void cancel()}>Cancel job</Button>}<Button onClick={onClose}>Close</Button></>}>
      {q.isPending ? <Loading /> : q.isError ? <ErrorBox error={q.error} /> : j && (
        <>
          <JobProgress id={id} />
          <h3 style={{ marginTop: 16 }}>Details</h3>
          <KV items={[['Job ID', <code className="mono">{j.id}</code>], ['Status', jobStatus(j.status).label], ['Queued', dateTime(j.queued_at)], ['Started', dateTime(j.started_at)], ['Finished', dateTime(j.finished_at)],
            ['Attempts', String(j.attempts)], ['Target', j.target ? `${j.target.type} ${j.target.id}` : null], ['Requested by', j.requested_by ? `${j.requested_by.type}${j.requested_by.id ? ` ${j.requested_by.id}` : ''}` : null]]} />
          {j.dry_run && j.plan && <><h3 style={{ marginTop: 16 }}>Plan</h3><PlanPreview plan={j.plan} /></>}
          {j.result && <details style={{ marginTop: 16 }}><summary>Result</summary><pre className="cmd">{JSON.stringify(j.result, null, 2)}</pre></details>}
        </>
      )}
    </Drawer>
  );
}
