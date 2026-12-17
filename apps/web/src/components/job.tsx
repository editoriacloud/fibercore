/** Job progress and plan preview (FC-P6-001 §6.4, §6.6, D41): device state is shown only as the job reports it. */
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { JOB_DONE, jobKind, jobStatus, duration, type Level } from '../lib/format.ts';
import type { Job, PlanStep } from '../lib/types.ts';
import { Badge, ErrorBox, Loading, Shape } from './ui.tsx';

export function useJob(id: string | null | undefined) {
  return useQuery({
    queryKey: ['job', id],
    enabled: !!id,
    queryFn: ({ signal }) => api.get<Job>(`/jobs/${id}`, { include: 'steps' }, signal),
    refetchInterval: (q) => (q.state.data && JOB_DONE.has(q.state.data.status) ? false : 1000),
  });
}

const STEP_LEVEL: Record<string, Level> = { pending: 'neutral', running: 'warning', succeeded: 'good', failed: 'critical', skipped: 'neutral', compensated: 'serious' };

export function JobProgress({ id }: { id: string }) {
  const q = useJob(id);
  if (q.isPending) return <Loading label="Starting job…" />;
  if (q.isError) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;
  const j = q.data;
  const st = jobStatus(j.status);
  const took = j.started_at && j.finished_at ? Date.parse(j.finished_at) - Date.parse(j.started_at) : null;
  return (
    <div className="job">
      <div className="job-head">
        <Badge level={st.level} label={st.label} />
        <span className="muted">{jobKind(j.kind)}{took !== null ? ` · ${duration(took)}` : ''}</span>
        {!JOB_DONE.has(j.status) && <progress max={100} value={j.progress} aria-label="Progress" />}
      </div>
      {j.steps && j.steps.length > 0 && (
        <ol className="steps" aria-label="Steps">
          {j.steps.map((s) => (
            <li key={s.seq}>
              <Shape level={STEP_LEVEL[s.status] ?? 'neutral'} />
              <div>
                {s.name}{s.kind === 'compensate' && <span className="pill" style={{ marginInlineStart: 6 }}>rollback</span>}
                {s.command_redacted && <code>{s.command_redacted}</code>}
                {s.status === 'failed' && s.error?.detail && <div className="reason">{s.error.detail}</div>}
              </div>
              <span className="muted">{s.status}</span>
            </li>
          ))}
        </ol>
      )}
      {j.error && (
        <div className="errbox" role="alert">
          <strong>{j.error.title ?? 'The job failed.'}</strong>
          {j.error.detail && <p>{j.error.detail}</p>}
          {j.error.device_output && <details><summary>Device response</summary><pre className="cmd">{j.error.device_output}</pre></details>}
          {j.status === 'rolled_back' && <p className="muted">The earlier steps were rolled back.</p>}
        </div>
      )}
      {j.warnings?.length > 0 && <ul className="warn-list">{j.warnings.map((w, i) => <li key={i}><Shape level="warning" /> {w}</li>)}</ul>}
    </div>
  );
}

/** The dry-run plan: exact commands per step, nothing sent (§6.4 step 4). */
export function PlanPreview({ plan }: { plan: PlanStep[] }) {
  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>Preview only: nothing has been sent to the OLT.</p>
      <ol className="steps">
        {plan.map((s) => (
          <li key={s.seq}>
            <span className="num muted">{s.seq}</span>
            <div>{s.name}{s.commands?.length ? <code>{(s.mode ? `[${s.mode}]\n` : '') + s.commands.join('\n')}</code> : null}</div>
            <span className="muted">{s.kind}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
