/**
 * Webhooks (FC-P9-003 §4): endpoints, event selection, signing secret (shown
 * once, rotation with a 24 h overlap), test ping, and the delivery log with
 * every attempt's request and response and a redeliver button.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime, num } from '../lib/format.ts';
import { eventSelection, webhookUrlProblem } from '../lib/admin.ts';
import type { Olt } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';
import { OneTimeSecret } from '../components/admin.tsx';

interface Hook { id: string; name: string; url: string; event_types: string[]; filter: { olt_ids?: string[]; site_ids?: string[]; tags?: string[] }; status: string; allow_http: boolean; allow_private_target: boolean;
  timeout_ms: number; consecutive_failures: number; last_success_at: string | null; last_failure_at: string | null; disabled_at: string | null; version: number }
interface Delivery { id: string; event_id: string; event_type: string; status: string; attempts: number; next_attempt_at: string | null; last_response_status: number | null; last_latency_ms: number | null; last_error: string | null; created_at: string; completed_at: string | null }
interface Attempt { attempt: number; attempted_at: string; request_headers: Record<string, string>; response_status: number | null; response_headers: Record<string, string>; response_excerpt: string | null; latency_ms: number; error: string | null }
interface EventType { type: string; description: string }

const route = getRouteApi('/admin/webhooks');
const HOOK_ST: Record<string, { level: 'good' | 'warning' | 'neutral' | 'critical'; label: string }> = {
  active: { level: 'good', label: 'Active' }, paused: { level: 'neutral', label: 'Paused' }, disabled: { level: 'critical', label: 'Disabled after failures' },
};
const DEL_ST: Record<string, { level: 'good' | 'warning' | 'neutral' | 'critical'; label: string }> = {
  succeeded: { level: 'good', label: 'Delivered' }, pending: { level: 'neutral', label: 'Pending' }, retrying: { level: 'warning', label: 'Retrying' }, dead: { level: 'critical', label: 'Failed' }, suppressed: { level: 'neutral', label: 'Suppressed' },
};

export function AdminWebhooks() {
  const { id } = route.useSearch();
  const nav = useNavigate();
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<Page<Hook>>('/webhooks', { limit: 200 }) });
  const [edit, setEdit] = useState<Hook | 'new' | null>(null);
  const open = list.data?.data.find((h) => h.id === id) ?? null;
  const setOpen = (h: Hook | null) => void nav({ to: '/admin/webhooks', search: h ? { id: h.id } : {}, replace: !h });
  const pause = async (h: Hook) => {
    try { await api.patch(`/webhooks/${h.id}`, { status: h.status === 'active' ? 'paused' : 'active' }, h.version); void qc.invalidateQueries({ queryKey: ['webhooks'] }); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  return (
    <>
      <PageHead title="Webhooks" sub="FiberCore calls your systems when something happens (CloudEvents, signed)" />
      <Card title="Endpoints" body={false} tools={canAny('webhook:write') && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>New webhook</Button>}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
          <Empty>No webhooks. Add one to tell billing or a chat channel when ONUs go down, come back or get authorized.</Empty>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Webhooks table">
            <table className="t">
              <thead><tr><th>Name</th><th>Status</th><th>Events</th><th>Last delivery</th><th className="r">Failures in a row</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{list.data.data.map((h) => { const st = HOOK_ST[h.status] ?? { level: 'neutral' as const, label: h.status }; return (
                <tr key={h.id}>
                  <td><button type="button" className="linkish" onClick={() => setOpen(h)}>{h.name}</button><div className="muted mono" style={{ fontSize: 12, maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis' }}>{h.url}</div></td>
                  <td><Badge level={st.level} label={st.label} plain /></td>
                  <td className="mono" style={{ fontSize: 12 }}>{h.event_types.join(' ')}</td>
                  <td>{h.last_success_at ? <>OK {ago(h.last_success_at)}</> : <span className="muted">none yet</span>}{h.last_failure_at && <div className="muted" style={{ fontSize: 12 }}>last failure {ago(h.last_failure_at)}</div>}</td>
                  <td className="r num">{num(h.consecutive_failures)}</td>
                  <td className="r nb">
                    <Button size="sm" onClick={() => setOpen(h)} aria-label={`Deliveries of ${h.name}`}>Deliveries</Button>
                    {canAny('webhook:write') && <> <Button size="sm" onClick={() => void pause(h)} aria-label={`${h.status === 'active' ? 'Pause' : 'Resume'} ${h.name}`}>{h.status === 'active' ? 'Pause' : 'Resume'}</Button> <Button size="sm" onClick={() => setEdit(h)} aria-label={`Edit ${h.name}`}>Edit</Button></>}
                  </td>
                </tr>); })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {edit && <HookEditor hook={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {open && <Deliveries hook={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function HookEditor({ hook, onClose }: { hook: Hook | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useSession();
  const types = useQuery({ queryKey: ['event-types'], staleTime: Infinity, queryFn: () => api.get<{ data: EventType[] }>('/event-types') });
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }) });
  const [name, setName] = useState(hook?.name ?? '');
  const [url, setUrl] = useState(hook?.url ?? 'https://');
  const [events, setEvents] = useState<string[]>(hook?.event_types ?? ['onu.offline', 'onu.online']);
  const [oltIds, setOltIds] = useState<string[]>(hook?.filter.olt_ids ?? []);
  const [timeout, setTimeoutS] = useState(String((hook?.timeout_ms ?? 10000) / 1000));
  const [allowHttp, setAllowHttp] = useState(hook?.allow_http ?? false);
  const [allowPrivate, setAllowPrivate] = useState(hook?.allow_private_target ?? false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [rotate, setRotate] = useState(false);
  const [del, setDel] = useState(false);
  const urlProblem = url.length > 8 ? webhookUrlProblem(url, allowHttp) : null;
  const families = [...new Set((types.data?.data ?? []).map((t) => t.type.split('.')[0]!))];
  const toggle = (t: string, on: boolean) => setEvents((xs) => (on ? [...new Set([...xs, t])] : xs.filter((x) => x !== t)));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const body = { name: name.trim(), url: url.trim(), event_types: events, filter: oltIds.length ? { olt_ids: oltIds } : {}, timeout_ms: Math.round(Number(timeout) * 1000),
      ...(can('tenant:update') ? { allow_http: allowHttp, allow_private_target: allowPrivate } : {}) };
    try {
      if (!hook) { const h = await api.post<{ secret: string }>('/webhooks', body); setSecret(h.secret); }
      else { await api.patch(`/webhooks/${hook.id}`, body, hook.version); toast('good', `Webhook ${name} saved.`); onClose(); }
      void qc.invalidateQueries({ queryKey: ['webhooks'] });
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  if (secret) return (
    <Drawer open title={`Webhook ${name}`} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <OneTimeSecret label="Signing secret" value={secret}>
        <p className="muted" style={{ marginBottom: 0 }}>Each request carries <code className="mono">fibercore-signature: t=…,v1=…</code>, an HMAC-SHA256 of <code className="mono">t.body</code> with this secret. Reject requests whose signature does not match or whose time is more than 5 minutes old.</p>
      </OneTimeSecret>
    </Drawer>
  );
  return (
    <Drawer open title={hook ? `Edit ${hook.name}` : 'New webhook'} onClose={onClose}
      footer={<>{hook && <Button kind="ghost" onClick={() => setDel(true)}>Delete</Button>}<Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="hook-form" busy={busy} reason={!events.length ? 'Pick at least one event.' : urlProblem}>Save</Button></>}>
      <form id="hook-form" onSubmit={submit}>
        <div className="field"><label htmlFor="h-name">Name</label><input id="h-name" className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label htmlFor="h-url">URL</label><span className="hint" id="h-url-h">{urlProblem ?? 'Your receiver; it must answer 2xx within the timeout. Private and local addresses are refused unless allowed below.'}</span>
          <input id="h-url" className="input mono" type="url" required maxLength={2048} aria-invalid={!!urlProblem} aria-describedby="h-url-h" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
        <fieldset className="plain">
          <legend>Events</legend>
          {types.isPending ? <Loading /> : types.isError ? <ErrorBox error={types.error} /> : families.map((fam) => {
            const items = types.data.data.filter((t) => t.type.split('.')[0] === fam);
            const glob = `${fam}.*`;
            return (
              <fieldset key={fam}>
                <legend><label className="check"><input type="checkbox" checked={events.includes(glob)} onChange={(e) => setEvents((xs) => (e.target.checked ? [...xs.filter((x) => !x.startsWith(`${fam}.`)), glob] : xs.filter((x) => x !== glob)))} />
                  <span className="mono">{glob}</span> <span className="muted">all {fam} events, including future ones</span></label></legend>
                <div className="perm-grid">{items.map((t) => { const s = eventSelection(events, t.type); return (
                  <label className="check" key={t.type} title={t.description}>
                    <input type="checkbox" checked={s !== 'off'} disabled={s === 'via-glob'} onChange={(e) => toggle(t.type, e.target.checked)} />
                    <span><span className="mono">{t.type}</span> <span className="muted">{t.description}</span></span>
                  </label>); })}
                </div>
              </fieldset>
            );
          })}
        </fieldset>
        <fieldset className="plain">
          <legend>Only for these OLTs <span className="muted">(none ticked: all)</span></legend>
          {olts.data?.data.map((o) => <label className="check" key={o.id}><input type="checkbox" checked={oltIds.includes(o.id)} onChange={(e) => setOltIds((xs) => (e.target.checked ? [...xs, o.id] : xs.filter((x) => x !== o.id)))} /> {o.name}</label>)}
        </fieldset>
        <div className="form-grid">
          <div className="field"><label htmlFor="h-to">Timeout (seconds)</label><input id="h-to" className="input num" type="number" min={1} max={30} step={1} value={timeout} onChange={(e) => setTimeoutS(e.target.value)} /></div>
        </div>
        {can('tenant:update') ? <>
          <label className="check"><input type="checkbox" checked={allowHttp} onChange={(e) => setAllowHttp(e.target.checked)} /> Allow plain http (not encrypted; for receivers on a trusted network only)</label>
          <label className="check"><input type="checkbox" checked={allowPrivate} onChange={(e) => setAllowPrivate(e.target.checked)} /> Allow a private or internal address (for example 10.x, 192.168.x)</label>
        </> : <p className="muted">Plain http and private addresses need an administrator with the tenant:update permission.</p>}
        {hook && <div style={{ marginTop: 12 }}><Button size="sm" onClick={() => setRotate(true)}>Rotate signing secret</Button></div>}
        {err != null && <ErrorBox error={err} />}
      </form>
      <Confirm open={rotate} title="Rotate the signing secret?" action="Rotate" onClose={() => setRotate(false)}
        body="A new secret is shown once. For 24 hours requests are signed with both, so you can update your receiver without losing events."
        onConfirm={async () => { const r = await api.post<{ secret: string }>(`/webhooks/${hook!.id}/rotate-secret`); setSecret(r.secret); }} />
      <Confirm open={del} title={`Delete ${hook?.name ?? ''}?`} action="Delete" danger typeToConfirm={hook?.name} onClose={() => setDel(false)}
        body="No more events are sent to this URL; its delivery log is removed. Pause it instead to stop for a while."
        onConfirm={async () => { await api.del(`/webhooks/${hook!.id}`); void qc.invalidateQueries({ queryKey: ['webhooks'] }); toast('good', 'Webhook deleted.'); onClose(); }} />
    </Drawer>
  );
}

function Deliveries({ hook, onClose }: { hook: Hook; onClose: () => void }) {
  const qc = useQueryClient();
  const { canAny } = useSession();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['deliveries', hook.id, status], refetchInterval: 10_000,
    queryFn: () => api.get<Page<Delivery>>(`/webhooks/${hook.id}/deliveries`, { limit: 100, status: status || undefined }) });
  const [open, setOpen] = useState<string | null>(null);
  const attempts = useQuery({ queryKey: ['attempts', hook.id, open], enabled: !!open, queryFn: () => api.get<{ data: Attempt[] }>(`/webhooks/${hook.id}/deliveries/${open}/attempts`) });
  const [busy, setBusy] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['deliveries', hook.id] }); void qc.invalidateQueries({ queryKey: ['attempts', hook.id] }); void qc.invalidateQueries({ queryKey: ['webhooks'] }); };
  const test = async () => {
    setBusy(true);
    try { const d = await api.post<Delivery>(`/webhooks/${hook.id}/test`); toast(d.status === 'succeeded' ? 'good' : 'warning', d.status === 'succeeded' ? `Test delivered: HTTP ${d.last_response_status} in ${d.last_latency_ms} ms.` : `Test not delivered: ${d.last_error ?? `HTTP ${d.last_response_status}`}.`); refresh(); }
    catch (e) { toast('critical', (e as Error).message); } finally { setBusy(false); }
  };
  const redeliver = async (d: Delivery) => {
    try { await api.post(`/webhooks/${hook.id}/deliveries/${d.id}/redeliver`); toast('neutral', `${d.event_type} queued again.`); refresh(); }
    catch (e) { toast('critical', (e as Error).message); }
  };
  return (
    <Drawer open title={`${hook.name}: deliveries`} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="btn-row" style={{ marginBottom: 12 }}>
        <label className="sr-only" htmlFor="d-st">Status</label>
        <select id="d-st" className="input" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option><option value="dead,retrying">Failed or retrying</option>{Object.entries(DEL_ST).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        {canAny('webhook:write') && <Button size="sm" busy={busy} onClick={() => void test()}>Send test event</Button>}
      </div>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : !list.data.data.length ? <Empty>No deliveries{status ? ' with this status' : ' yet'}.</Empty> : (
        <ul className="deliveries">
          {list.data.data.map((d) => { const st = DEL_ST[d.status] ?? { level: 'neutral' as const, label: d.status }; return (
            <li key={d.id}>
              <div className="dl-row">
                <button type="button" className="linkish mono" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>{d.event_type}</button>
                <Badge level={st.level} label={st.label} plain />
                <span className="muted nb">{d.last_response_status ? `HTTP ${d.last_response_status}` : d.last_error ?? ''}{d.last_latency_ms != null ? ` · ${d.last_latency_ms} ms` : ''} · {d.attempts} attempt{d.attempts === 1 ? '' : 's'} · {ago(d.created_at)}</span>
                {canAny('webhook:write') && (d.status === 'dead' || d.status === 'succeeded') && <Button size="sm" kind="ghost" onClick={() => void redeliver(d)} aria-label={`Redeliver ${d.event_type} from ${dateTime(d.created_at)}`}>Redeliver</Button>}
              </div>
              {d.status === 'retrying' && d.next_attempt_at && <div className="muted" style={{ fontSize: 12 }}>next try {dateTime(d.next_attempt_at)}</div>}
              {open === d.id && (attempts.isPending ? <Loading /> : attempts.isError ? <ErrorBox error={attempts.error} /> : (
                <ol className="attempts">{attempts.data.data.map((a) => (
                  <li key={a.attempt}>
                    <strong>Attempt {a.attempt}</strong> <span className="muted">{dateTime(a.attempted_at)} · {a.latency_ms} ms</span> {a.response_status ? `HTTP ${a.response_status}` : <span className="danger-text">{a.error}</span>}
                    <details><summary>Request headers</summary><pre className="cmd">{Object.entries(a.request_headers).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre></details>
                    {a.response_excerpt && <details><summary>Response</summary><pre className="cmd">{a.response_excerpt}</pre></details>}
                  </li>))}
                </ol>
              ))}
            </li>); })}
        </ul>
      )}
    </Drawer>
  );
}
