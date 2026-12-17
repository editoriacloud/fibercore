/** OLT configuration backups (FC-P9-002 §4): list, compare any two snapshots, view or download one, back up now. */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { bytes, dateTime, num } from '../lib/format.ts';
import type { Job } from '../lib/types.ts';
import { Badge, Button, Card, Empty, ErrorBox, Loading, toast } from '../components/ui.tsx';
import { JobProgress, useJob } from '../components/job.tsx';

interface Snapshot { id: string; captured_at: string; trigger: string; changed: boolean; size_bytes: number; line_count: number; diff_summary: { added_lines: number; removed_lines: number; sections: string[] } | null }
interface Diff { added_lines: number; removed_lines: number; sections: string[]; unified_diff: string }

const TRIGGER: Record<string, string> = { manual: 'Manual', scheduled: 'Scheduled', pre_change: 'Before a change', post_change: 'After a change', restore: 'Restore' };

export function OltBackups({ oltId, oltName, canBackup }: { oltId: string; oltName: string; canBackup: string | null }) {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['olt', oltId, 'backups'], queryFn: ({ signal }) => api.get<Page<Snapshot>>(`/olts/${oltId}/backups`, { limit: 200 }, signal) });
  const snaps = list.data?.data ?? [];
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [view, setView] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  // Default comparison: the newest snapshot against the one before it.
  const newest = snaps[0]?.id, previous = snaps[1]?.id;
  useEffect(() => { if (newest && previous) { setTo(newest); setFrom(previous); } }, [newest, previous]);
  useEffect(() => { if (job.data && ['succeeded', 'failed', 'cancelled'].includes(job.data.status)) void qc.invalidateQueries({ queryKey: ['olt', oltId, 'backups'] }); }, [job.data?.status, qc, oltId]); // eslint-disable-line react-hooks/exhaustive-deps

  const diff = useQuery({ queryKey: ['olt', oltId, 'diff', from, to], enabled: !!from && !!to && from !== to,
    queryFn: ({ signal }) => api.get<Diff>(`/olts/${oltId}/backups/diff`, { from, to }, signal) });
  const content = useQuery({ queryKey: ['olt', oltId, 'backup', view], enabled: !!view, staleTime: Infinity,
    queryFn: () => api.text(`/olts/${oltId}/backups/${view}/content`) });

  const backUp = async () => {
    try { const j = await api.post<Job>(`/olts/${oltId}/backups`); setJobId(j.id); toast('neutral', `Backup started on ${oltName}.`); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  const download = async (s: Snapshot) => {
    try {
      const text = await api.text(`/olts/${oltId}/backups/${s.id}/content`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = `${oltName.replace(/[^A-Za-z0-9._-]+/g, '_')}-${s.captured_at.replace(/[:.]/g, '').slice(0, 15)}.cfg`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast('critical', (e as Error).message); }
  };
  const label = (s: Snapshot) => `${dateTime(s.captured_at)} · ${TRIGGER[s.trigger] ?? s.trigger}`;

  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorBox error={list.error} retry={() => void list.refetch()} />;
  return (
    <>
      {jobId && <div style={{ marginBottom: 16 }}><Card title="Backup job" tools={<button type="button" className="btn sm ghost" onClick={() => setJobId(null)}>Dismiss</button>}><JobProgress id={jobId} /></Card></div>}
      <Card title="Snapshots" body={false} tools={canAny('olt:backup') && <Button size="sm" kind="primary" reason={canBackup} onClick={() => void backUp()}>Back up now</Button>}>
        {!snaps.length ? <Empty>No configuration snapshots yet. Back up now, or set a schedule with <code className="mono">PUT /olts/{'{id}'}/backup-schedule</code>.</Empty> : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Configuration snapshots">
            <table className="t">
              <thead><tr><th>Captured</th><th>Trigger</th><th>Change</th><th className="r">Lines</th><th className="r">Size</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{snaps.map((s) => (
                <tr key={s.id}>
                  <td>{dateTime(s.captured_at)}</td>
                  <td>{TRIGGER[s.trigger] ?? s.trigger}</td>
                  <td>{s.changed
                    ? <><Badge level="warning" label="Changed" plain />{s.diff_summary && <span className="muted nb"> +{num(s.diff_summary.added_lines)} −{num(s.diff_summary.removed_lines)}</span>}</>
                    : <Badge level="neutral" label="Same as before" plain />}</td>
                  <td className="r num">{num(s.line_count)}</td><td className="r num">{bytes(s.size_bytes)}</td>
                  <td className="r nb">
                    <button type="button" className="btn sm ghost" aria-pressed={view === s.id} onClick={() => setView(view === s.id ? null : s.id)}>{view === s.id ? 'Hide' : 'View'}</button>
                    <button type="button" className="btn sm ghost" onClick={() => void download(s)}>Download</button>
                  </td>
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {view && (
        <div style={{ marginTop: 16 }}>
          <Card title={`Snapshot ${snaps.find((s) => s.id === view) ? label(snaps.find((s) => s.id === view)!) : ''}`} tools={<button type="button" className="btn sm ghost" onClick={() => setView(null)}>Close</button>}>
            {content.isPending ? <Loading /> : content.isError ? <ErrorBox error={content.error} /> : <pre className="cmd code" tabIndex={0} aria-label="Configuration text">{content.data}</pre>}
          </Card>
        </div>
      )}
      {snaps.length >= 2 && (
        <div style={{ marginTop: 16 }}>
          <Card title="Compare snapshots">
            <div className="compare-pick">
              <label>From <select className="input" value={from} onChange={(e) => setFrom(e.target.value)}>{snaps.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}</select></label>
              <label>To <select className="input" value={to} onChange={(e) => setTo(e.target.value)}>{snaps.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}</select></label>
            </div>
            {from === to ? <p className="muted">Pick two different snapshots.</p>
              : diff.isPending ? <Loading /> : diff.isError ? <ErrorBox error={diff.error} />
              : !diff.data.unified_diff ? <p className="muted">The two snapshots are identical.</p> : (
                <>
                  <p aria-live="polite"><strong>{num(diff.data.added_lines)}</strong> lines added, <strong>{num(diff.data.removed_lines)}</strong> removed
                    {diff.data.sections.length > 0 && <> in {diff.data.sections.map((x, i) => <span key={x}>{i ? ', ' : ''}<code className="mono">{x}</code></span>)}</>}.</p>
                  <DiffView text={diff.data.unified_diff} />
                </>
              )}
          </Card>
        </div>
      )}
    </>
  );
}

/** Unified diff, one line per row; the +/− marker stays visible so the change never relies on colour alone. */
export function DiffView({ text }: { text: string }) {
  const lines = text.replace(/\n$/, '').split('\n');
  return (
    <pre className="cmd code diff" tabIndex={0} aria-label="Differences">
      {lines.map((l, i) => {
        const k = l.startsWith('@@') ? 'hunk' : l.startsWith('+++') || l.startsWith('---') ? 'file' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '';
        return <span key={i} className={k ? `dl ${k}` : 'dl'}>{l || ' '}{'\n'}</span>;
      })}
    </pre>
  );
}
