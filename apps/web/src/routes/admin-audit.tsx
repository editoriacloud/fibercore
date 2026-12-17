/**
 * Audit log (FC-P9-003 §5): who did what, filtered in the URL, with the
 * hash-chain check and CSV/JSON export of exactly what the filters show.
 */
import { Fragment, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';
import { auditFilters, type AuditSearch } from '../lib/admin.ts';
import { Badge, Button, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';
import { saveText } from '../components/admin.tsx';

interface Entry { id: string; occurred_at: string; actor: { type: string; id: string | null; label: string | null }; action: string; outcome: string; target: { type: string | null; id: string | null } | null;
  changes: Record<string, unknown> | null; metadata: Record<string, unknown> | null; ip: string | null; user_agent: string | null; request_id: string | null; seq: number | null; hash: string | null }
interface Verify { ok: boolean; checked: number; first_seq: number | null; last_seq: number | null; bad_seq: number | null; reason: string | null; unsealed: number }

const route = getRouteApi('/admin/audit');
const OUT: Record<string, 'good' | 'critical' | 'warning'> = { success: 'good', failure: 'critical', denied: 'warning' };

export function AdminAudit() {
  const s = route.useSearch();
  const nav = useNavigate();
  const set = (p: Partial<AuditSearch>) => void nav({ to: '/admin/audit', search: { ...s, ...p }, replace: true });
  const q = auditFilters(s);
  const list = useInfiniteQuery({
    queryKey: ['audit', q], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<Page<Entry>>('/audit-entries', { ...q, limit: 100, cursor: pageParam }, signal),
    getNextPageParam: (p) => (p.page.has_more ? p.page.next_cursor : null),
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [check, setCheck] = useState<Verify | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [action, setAction] = useState(s.action ?? '');
  const verify = async () => {
    setBusy('verify');
    try { setCheck(await api.get<Verify>('/audit-entries/verify')); } catch (e) { toast('critical', (e as Error).message); } finally { setBusy(null); }
  };
  const exportAs = async (format: 'csv' | 'json') => {
    setBusy(format);
    try { saveText(await api.text('/audit-entries/export', { ...q, format }), `fibercore-audit-${new Date().toISOString().slice(0, 10)}.${format}`, format === 'csv' ? 'text/csv' : 'application/json'); }
    catch (e) { toast('critical', (e as Error).message); } finally { setBusy(null); }
  };
  const filtered = Object.keys(q).length > 0;
  return (
    <>
      <PageHead title="Audit log" sub="Every change and every refused attempt, in a tamper-evident chain"
        actions={<>
          <Button busy={busy === 'verify'} onClick={() => void verify()}>Verify chain</Button>
          <Button busy={busy === 'csv'} onClick={() => void exportAs('csv')}>Export CSV</Button>
          <Button busy={busy === 'json'} onClick={() => void exportAs('json')}>Export JSON</Button>
        </>} />
      {check && (
        <div className={`banner ${check.ok ? 'ok' : 'bad'}`} role="status">
          <Badge level={check.ok ? 'good' : 'critical'} label={check.ok ? 'Chain intact' : 'Chain broken'} />
          <span>{check.ok
            ? `${check.checked} entries checked (sequence ${check.first_seq ?? '—'} to ${check.last_seq ?? '—'}); none altered or removed.`
            : `Entry ${check.bad_seq} does not match the chain: ${check.reason}. Entries may have been altered or deleted outside FiberCore.`}
            {check.unsealed > 0 && ` ${check.unsealed} newest entries are not sealed yet; they are added to the chain within a minute.`}</span>
          <button type="button" className="btn sm ghost" onClick={() => setCheck(null)}>Dismiss</button>
        </div>
      )}
      <section className="card" aria-label="Audit entries">
        <div className="toolbar" role="search">
          <form onSubmit={(e) => { e.preventDefault(); set({ action: action.trim() || undefined }); }} style={{ display: 'contents' }}>
            <label className="sr-only" htmlFor="a-act">Action</label>
            <input id="a-act" className="input mono" placeholder="Action, e.g. onu.* or user.create" pattern="[a-z0-9_.]+\*?" value={action} onChange={(e) => setAction(e.target.value)} />
          </form>
          <label className="sr-only" htmlFor="a-out">Outcome</label>
          <select id="a-out" className="input" value={s.outcome ?? ''} onChange={(e) => set({ outcome: e.target.value || undefined })}>
            <option value="">Any outcome</option><option value="success">Success</option><option value="failure">Failure</option><option value="denied">Denied</option>
          </select>
          <label className="sr-only" htmlFor="a-actor">Actor type</label>
          <select id="a-actor" className="input" value={s.actor_type ?? ''} onChange={(e) => set({ actor_type: e.target.value || undefined })}>
            <option value="">Any actor</option><option value="user">Users</option><option value="api_key">API keys</option><option value="system">System</option><option value="collector">Collectors</option>
          </select>
          <label className="nb" style={{ fontSize: 13 }}>From <input className="input" type="date" value={s.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} /></label>
          <label className="nb" style={{ fontSize: 13 }}>To <input className="input" type="date" value={s.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} /></label>
          {filtered && <button type="button" className="btn ghost sm" onClick={() => { setAction(''); void nav({ to: '/admin/audit', search: {}, replace: true }); }}>Clear filters</button>}
        </div>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !rows.length ? <Empty>No entries{filtered ? ' match these filters' : ''}.</Empty> : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Audit entries table">
            <table className="t">
              <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Outcome</th><th>Target</th><th>From</th></tr></thead>
              <tbody>{rows.map((r) => (
                <Fragment key={r.id}>
                  <tr>
                    <td className="nb">{dateTime(r.occurred_at)}</td>
                    <td>{r.actor.label ?? r.actor.type}<div className="muted" style={{ fontSize: 12 }}>{r.actor.type.replace('_', ' ')}</div></td>
                    <td><button type="button" className="linkish mono" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{r.action}</button></td>
                    <td><Badge level={OUT[r.outcome] ?? 'neutral'} label={r.outcome} plain /></td>
                    <td className="mono" style={{ fontSize: 12 }}>{r.target?.type ? `${r.target.type} ${r.target.id?.slice(0, 8) ?? ''}` : '—'}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{r.ip ?? '—'}</td>
                  </tr>
                  {open === r.id && (
                    <tr className="detail-row"><td colSpan={6}>
                      <dl className="kv">
                        <dt>Request</dt><dd className="mono">{r.request_id ?? '—'}</dd>
                        <dt>Target</dt><dd className="mono">{r.target?.type ? `${r.target.type} ${r.target.id}` : '—'}</dd>
                        <dt>Client</dt><dd>{r.user_agent ?? '—'}</dd>
                        <dt>Chain</dt><dd className="mono">{r.seq != null ? `#${r.seq} ${r.hash?.slice(0, 16)}…` : 'not sealed yet'}</dd>
                      </dl>
                      {r.changes && <><strong>Changes</strong><pre className="cmd">{JSON.stringify(r.changes, null, 2)}</pre></>}
                      {r.metadata && <><strong>Details</strong><pre className="cmd">{JSON.stringify(r.metadata, null, 2)}</pre></>}
                    </td></tr>
                  )}
                </Fragment>))}
              </tbody>
            </table>
          </div>
        )}
        {list.hasNextPage && <div className="vt-foot"><Button size="sm" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load older entries</Button></div>}
      </section>
    </>
  );
}
