/**
 * Unconfigured ONUs and authorize (FC-P6-001 §6.4, FR-UI-006): Authorize →
 * Authorize. The drawer has the template preselected, an optional dry-run
 * preview with the exact commands, then live job steps and a link to the ONU.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dbm, JOB_DONE } from '../lib/format.ts';
import type { Job, ServiceTemplate, UnauthorizedOnu } from '../lib/types.ts';
import { Button, Card, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';
import { JobProgress, PlanPreview, useJob } from '../components/job.tsx';

const DESC_HINT = 'Stored on the OLT: letters, digits, spaces and _ . , : @ # ( ) + - / only; at most 64 characters.';

export function Unconfigured() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['unauthorized', 'list'], queryFn: ({ signal }) => api.get<Page<UnauthorizedOnu>>('/discovery/unauthorized-onus', { limit: 200 }, signal), refetchInterval: 30_000 });
  const [target, setTarget] = useState<UnauthorizedOnu | null>(null);
  const canAuth = canAny('discovery:authorize');

  const ignore = async (u: UnauthorizedOnu) => {
    await api.post(`/discovery/unauthorized-onus/${u.id}/ignore`, { until: new Date(Date.now() + 7 * 86400_000).toISOString() });
    toast('neutral', `${u.serial_number} is ignored for 7 days.`);
    void qc.invalidateQueries({ queryKey: ['unauthorized'] });
  };

  return (
    <>
      <PageHead title="Unconfigured ONUs" sub="Reported by the OLTs, not yet authorized" />
      <Card title="Waiting for authorization" body={false} tools={<button type="button" className="btn sm ghost" onClick={() => void list.refetch()}>Refresh</button>}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
          <Empty>Nothing waiting. New ONUs appear here as soon as an OLT reports them; OLTs are checked on every discovery run.</Empty>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Unconfigured ONUs table">
            <table className="t">
              <thead><tr><th>Serial</th><th>Model</th><th>OLT · PON</th><th className="r">Rx</th><th>First seen</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {list.data.data.map((u) => (
                  <tr key={u.id}>
                    <td className="mono">{u.serial_number ?? '—'}</td>
                    <td>{u.equipment_id ?? '—'}<div className="muted" style={{ fontSize: 12 }}>{u.firmware_version}</div></td>
                    <td>{u.olt_name} · {u.pon_port}</td>
                    <td className="r num">{dbm(u.rx_dbm)}</td>
                    <td>{ago(u.first_seen_at)}</td>
                    <td className="r" style={{ whiteSpace: 'nowrap' }}>
                      {canAuth && <><Button size="sm" kind="primary" onClick={() => setTarget(u)} aria-label={`Authorize ${u.serial_number}`}>Authorize</Button>{' '}
                        <Button size="sm" kind="ghost" onClick={() => void ignore(u).catch((e) => toast('critical', (e as Error).message))} aria-label={`Ignore ${u.serial_number} for 7 days`}>Ignore</Button></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {target && <AuthorizeDrawer onu={target} onClose={() => setTarget(null)} onNext={(next) => setTarget(next)} queue={list.data?.data ?? []} />}
    </>
  );
}

function AuthorizeDrawer({ onu, onClose, onNext, queue }: { onu: UnauthorizedOnu; onClose: () => void; onNext: (u: UnauthorizedOnu | null) => void; queue: UnauthorizedOnu[] }) {
  const qc = useQueryClient();
  const templates = useQuery({ queryKey: ['templates', 'active'], queryFn: () => api.get<Page<ServiceTemplate>>('/service-templates', { limit: 200 }), staleTime: 60_000 });
  const active = templates.data?.data.filter((t) => t.status === 'active') ?? [];
  const [tpl, setTpl] = useState<string>('');
  const [ref, setRef] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [preview, setPreview] = useState<Job | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const chosen = tpl || active[0]?.id || '';
  const body = () => ({ service_template_id: chosen, ...(ref.trim() ? { external_ref: ref.trim() } : {}), ...(desc.trim() ? { description: desc.trim() } : {}) });

  const doPreview = async () => {
    setBusy(true); setErr(null);
    try { setPreview(await api.post<Job>(`/discovery/unauthorized-onus/${onu.id}/authorize`, body(), { dry_run: true, wait: 20 })); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const authorize = async () => {
    setBusy(true); setErr(null);
    try {
      const j = await api.post<Job>(`/discovery/unauthorized-onus/${onu.id}/authorize`, body());
      setJobId(j.id);
      void qc.invalidateQueries({ queryKey: ['unauthorized'] });
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const done = job.data && JOB_DONE.has(job.data.status);
  const ok = done && job.data!.status.startsWith('succeeded');
  const onuId = (job.data?.result as { onu_id?: string } | null)?.onu_id ?? (job.data?.target?.type === 'onu' ? job.data.target.id : undefined);
  const next = queue.find((u) => u.id !== onu.id && u.status === 'pending');

  const footer = jobId ? (
    <>
      {ok && onuId && <Link to="/onus/$onuId" params={{ onuId }} className="btn" onClick={onClose}>Open ONU</Link>}
      {done && next && <Button kind="primary" onClick={() => onNext(next)}>Authorize next</Button>}
      <Button onClick={onClose}>{done ? 'Close' : 'Close (keeps running)'}</Button>
    </>
  ) : (
    <>
      <Button kind="ghost" onClick={() => void doPreview()} reason={!chosen ? 'Choose a service template first.' : null} busy={busy}>Preview commands</Button>
      <Button kind="primary" onClick={() => void authorize()} reason={!chosen ? 'Choose a service template first.' : null} busy={busy}>Authorize</Button>
    </>
  );

  return (
    <Drawer open title={`Authorize ${onu.serial_number}`} onClose={onClose} footer={footer}>
      <p className="muted" style={{ marginTop: 0 }}>{onu.equipment_id ?? 'Unknown model'} on {onu.olt_name} · PON {onu.pon_port}{onu.rx_dbm !== null ? ` · Rx ${dbm(onu.rx_dbm)}` : ''}</p>
      {jobId ? (
        <>
          <JobProgress id={jobId} />
          {ok && <p className="ok-line">The ONU is authorized{ref ? ` as ${ref}` : ''}. Its status appears with the next poll.</p>}
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void authorize(); }}>
          <div className="field">
            <label htmlFor="az-tpl">Service template</label>
            {templates.isPending ? <Loading /> : active.length === 0 ? (
              <p className="reason">No active service template yet. Create one through the API (<code className="mono">POST /service-templates</code>); a templates screen comes in a later release.</p>
            ) : (
              <select id="az-tpl" className="input" value={chosen} onChange={(e) => { setTpl(e.target.value); setPreview(null); }}>
                {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            )}
          </div>
          <div className="field">
            <label htmlFor="az-ref">Customer reference <span className="muted">(optional)</span></label>
            <span className="hint" id="az-ref-h">Carried in webhooks so your billing or CRM system can match this ONU.</span>
            <input id="az-ref" className="input" aria-describedby="az-ref-h" value={ref} onChange={(e) => { setRef(e.target.value); setPreview(null); }} maxLength={128} />
          </div>
          <div className="field">
            <label htmlFor="az-desc">Description <span className="muted">(optional)</span></label>
            <span className="hint" id="az-desc-h">{DESC_HINT}</span>
            <input id="az-desc" className="input" aria-describedby="az-desc-h" value={desc} onChange={(e) => { setDesc(e.target.value); setPreview(null); }} maxLength={64} pattern="[A-Za-z0-9 _.,:@#\(\)+\/\-]*" />
          </div>
          {err !== null && <ErrorBox error={err} />}
          {preview && (preview.plan ? <PlanPreview plan={preview.plan} /> : preview.error ? <ErrorBox error={{ name: 'Error', message: preview.error.detail ?? 'The preview failed.' }} /> : null)}
          <button type="submit" hidden />
        </form>
      )}
    </Drawer>
  );
}
