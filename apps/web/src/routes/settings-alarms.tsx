/**
 * Alarm settings (FC-P9-003 §6): optical thresholds (defaults, organisation
 * overrides and per-OLT overrides) and maintenance windows that keep planned
 * work from raising alarms, notifications and webhooks.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { dateTime } from '../lib/format.ts';
import { localInput } from '../lib/admin.ts';
import type { Olt } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';

interface Threshold { id?: string; metric: string; scope_type: string; scope_id: string | null; direction: string; warning_value: number | null; critical_value: number | null; hysteresis: number; enabled?: boolean }
interface Window { id: string; name: string; scope_type: string; scope_ids: string[]; starts_at: string; ends_at: string; suppress_notifications: boolean; suppress_webhooks: boolean; active: boolean }

const METRIC: Record<string, { label: string; hint: string }> = {
  'onu.rx_dbm': { label: 'ONU receive power too low', hint: 'Alarm when the ONU receives less light than this (dBm). Typical GPON: warning −25, critical −27.' },
  'onu.rx_overload_dbm': { label: 'ONU receive power too high', hint: 'Alarm when the ONU receives more light than this (dBm), which can damage the optics.' },
};
const v = (n: number | null) => (n === null ? '—' : `${n < 0 ? '−' : ''}${Math.abs(n)} dBm`);

export function SettingsAlarms() {
  return (
    <>
      <PageHead title="Alarm settings" sub="When FiberCore raises optical alarms, and when it stays quiet" />
      <Thresholds />
      <div style={{ marginTop: 16 }}><Windows /></div>
    </>
  );
}

function useOlts() { return useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }) }); }

function Thresholds() {
  const { can } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['thresholds'], queryFn: () => api.get<{ data: Threshold[]; defaults: Threshold[] }>('/thresholds') });
  const olts = useOlts();
  const [edit, setEdit] = useState<Threshold | null>(null);
  const [del, setDel] = useState<Threshold | null>(null);
  const writable = can('alarm:clear');
  const where = (t: Threshold) => (t.scope_type === 'tenant' ? 'Whole network' : t.scope_type === 'olt' ? `OLT ${olts.data?.data.find((o) => o.id === t.scope_id)?.name ?? t.scope_id?.slice(0, 8)}` : `${t.scope_type.replace('_', ' ')} ${t.scope_id?.slice(0, 8)}`);
  const rows: (Threshold & { builtin?: boolean })[] = list.data ? [
    ...list.data.defaults.filter((d) => !list.data.data.some((t) => t.metric === d.metric && t.scope_type === 'tenant')).map((d) => ({ ...d, builtin: true })),
    ...list.data.data,
  ].sort((a, b) => a.metric.localeCompare(b.metric) || (a.scope_type === 'tenant' ? -1 : 1)) : [];
  return (
    <Card title="Optical thresholds" body={false} tools={writable && <Button kind="primary" size="sm" onClick={() => setEdit({ metric: 'onu.rx_dbm', scope_type: 'olt', scope_id: null, direction: 'below', warning_value: -25, critical_value: -27, hysteresis: 0.5 })}>Add OLT override</Button>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Thresholds table">
          <table className="t">
            <thead><tr><th>Alarm</th><th>Applies to</th><th className="r">Warning</th><th className="r">Critical</th><th className="r">Hysteresis</th><th>Source</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{rows.map((t) => (
              <tr key={t.id ?? `d-${t.metric}`}>
                <td>{METRIC[t.metric]?.label ?? t.metric}<div className="muted mono" style={{ fontSize: 12 }}>{t.metric}</div></td>
                <td>{where(t)}</td>
                <td className="r num">{v(t.warning_value)}</td><td className="r num">{v(t.critical_value)}</td><td className="r num">{t.hysteresis} dB</td>
                <td>{t.builtin ? <Badge level="neutral" label="Default" plain /> : t.enabled === false ? <Badge level="neutral" label="Off" plain /> : 'Your setting'}</td>
                <td className="r nb">{writable && <>
                  <Button size="sm" onClick={() => setEdit(t)} aria-label={`Change ${METRIC[t.metric]?.label ?? t.metric} for ${where(t)}`}>Change</Button>
                  {!t.builtin && <> <Button size="sm" kind="ghost" onClick={() => setDel(t)} aria-label={`${t.scope_type === 'tenant' ? 'Reset' : 'Remove'} ${METRIC[t.metric]?.label ?? t.metric} for ${where(t)}`}>{t.scope_type === 'tenant' ? 'Reset' : 'Remove'}</Button></>}
                </>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted" style={{ margin: 0, padding: '10px 16px', fontSize: 12.5 }}>The most specific setting wins: ONU, then ONU model, PON port, OLT, site, whole network. Hysteresis stops an alarm from flapping: it clears only once the value is this far back inside the limit.</p>
      {edit && <ThresholdEditor t={edit} olts={olts.data?.data ?? []} onClose={() => setEdit(null)} />}
      <Confirm open={!!del} title={del?.scope_type === 'tenant' ? 'Reset to the default?' : 'Remove this override?'} action={del?.scope_type === 'tenant' ? 'Reset' : 'Remove'} onClose={() => setDel(null)}
        body="Alarms are evaluated against the next less specific setting from the next reading on."
        onConfirm={async () => { await api.del(`/thresholds/${del!.id}`); void qc.invalidateQueries({ queryKey: ['thresholds'] }); toast('good', 'Threshold removed.'); }} />
    </Card>
  );
}

function ThresholdEditor({ t, olts, onClose }: { t: Threshold & { builtin?: boolean }; olts: Olt[]; onClose: () => void }) {
  const qc = useQueryClient();
  const isNew = !t.id;
  const [metric, setMetric] = useState(t.metric);
  const [olt, setOlt] = useState(t.scope_id ?? '');
  const [warn, setWarn] = useState(t.warning_value === null ? '' : String(t.warning_value));
  const [crit, setCrit] = useState(t.critical_value === null ? '' : String(t.critical_value));
  const [hyst, setHyst] = useState(String(t.hysteresis));
  const [enabled, setEnabled] = useState(t.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace('−', '-')));
  const below = metric === 'onu.rx_dbm';
  const w = num(warn), c = num(crit);
  const reason = w === null && c === null ? 'Give a warning or a critical value.'
    : w !== null && c !== null && (below ? c > w : c < w) ? `The critical value must be ${below ? 'lower' : 'higher'} than the warning value.`
    : t.scope_type === 'olt' && !olt ? 'Pick an OLT.' : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const values = { warning_value: w, critical_value: c, hysteresis: Number(hyst) };
    try {
      if (isNew) await api.post('/thresholds', { metric, scope_type: t.scope_type, scope_id: t.scope_type === 'tenant' ? null : olt, direction: below ? 'below' : 'above', ...values, enabled });
      else await api.patch(`/thresholds/${t.id}`, { ...values, enabled });
      toast('good', 'Threshold saved; it applies from the next reading.'); void qc.invalidateQueries({ queryKey: ['thresholds'] }); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={isNew ? (t.scope_type === 'tenant' ? 'Change the network-wide threshold' : 'Add an OLT override') : 'Change threshold'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="thr-form" busy={busy} reason={reason}>Save</Button></>}>
      <form id="thr-form" onSubmit={submit}>
        <div className="field"><label htmlFor="t-m">Alarm</label>
          <select id="t-m" className="input" value={metric} disabled={!isNew || !!t.builtin} onChange={(e) => setMetric(e.target.value)}>{Object.entries(METRIC).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}</select>
          <span className="hint">{METRIC[metric]?.hint}</span></div>
        {t.scope_type === 'olt' && <div className="field"><label htmlFor="t-o">OLT</label>
          <select id="t-o" className="input" value={olt} disabled={!isNew} onChange={(e) => setOlt(e.target.value)}><option value="">Choose…</option>{olts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>}
        <div className="form-grid">
          <div className="field"><label htmlFor="t-w">Warning (dBm)</label><input id="t-w" className="input num" inputMode="decimal" pattern="[−\-]?[0-9]+(\.[0-9]+)?" value={warn} onChange={(e) => setWarn(e.target.value)} /></div>
          <div className="field"><label htmlFor="t-c">Critical (dBm)</label><input id="t-c" className="input num" inputMode="decimal" pattern="[−\-]?[0-9]+(\.[0-9]+)?" value={crit} onChange={(e) => setCrit(e.target.value)} /></div>
          <div className="field"><label htmlFor="t-h">Hysteresis (dB)</label><input id="t-h" className="input num" type="number" min={0} max={10} step={0.1} value={hyst} onChange={(e) => setHyst(e.target.value)} /></div>
        </div>
        {!t.builtin && <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled (off: fall back to the less specific setting)</label>}
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

function Windows() {
  const { can } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['maintenance-windows'], queryFn: () => api.get<{ data: Window[] }>('/maintenance-windows') });
  const olts = useOlts();
  const [creating, setCreating] = useState(false);
  const [del, setDel] = useState<Window | null>(null);
  const now = Date.now();
  const names = (w: Window) => (w.scope_type === 'olt' ? w.scope_ids.map((id) => olts.data?.data.find((o) => o.id === id)?.name ?? id.slice(0, 8)).join(', ') : `${w.scope_ids.length} ${w.scope_type.replace('_', ' ')}(s)`);
  return (
    <Card title="Maintenance windows" body={false} tools={can('alarm:clear') && <Button kind="primary" size="sm" onClick={() => setCreating(true)}>Plan maintenance</Button>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : !list.data.data.length ? (
        <Empty>No maintenance planned. During a window, alarms on the chosen OLTs are still recorded but do not notify anyone or open incidents.</Empty>
      ) : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Maintenance windows table">
          <table className="t">
            <thead><tr><th>Name</th><th>When</th><th>Where</th><th>Silences</th><th>State</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{list.data.data.map((w) => (
              <tr key={w.id}>
                <td>{w.name}</td>
                <td className="nb">{dateTime(w.starts_at)}<div className="muted" style={{ fontSize: 12 }}>to {dateTime(w.ends_at)}</div></td>
                <td>{names(w)}</td>
                <td>{[w.suppress_notifications && 'notifications', w.suppress_webhooks && 'webhooks'].filter(Boolean).join(', ') || 'alarms only'}</td>
                <td>{w.active ? <Badge level="warning" label="In progress" plain /> : Date.parse(w.starts_at) > now ? <Badge level="neutral" label="Planned" plain /> : <span className="muted">Ended</span>}</td>
                <td className="r">{can('alarm:clear') && Date.parse(w.ends_at) > now && <Button size="sm" kind="ghost" onClick={() => setDel(w)} aria-label={`${w.active ? 'End now' : 'Cancel'}: ${w.name}`}>{w.active ? 'End now' : 'Cancel'}</Button>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <WindowEditor olts={olts.data?.data ?? []} onClose={() => setCreating(false)} />}
      <Confirm open={!!del} title={del?.active ? `End ${del.name} now?` : `Cancel ${del?.name ?? ''}?`} action={del?.active ? 'End now' : 'Cancel window'} onClose={() => setDel(null)}
        body={del?.active ? 'Alarms on these OLTs notify again from now on.' : 'The window is removed.'}
        onConfirm={async () => { await api.del(`/maintenance-windows/${del!.id}`); void qc.invalidateQueries({ queryKey: ['maintenance-windows'] }); toast('good', 'Maintenance window removed.'); }} />
    </Card>
  );
}

function WindowEditor({ olts, onClose }: { olts: Olt[]; onClose: () => void }) {
  const qc = useQueryClient();
  const start = new Date(Math.ceil(Date.now() / 1800_000) * 1800_000);
  const [name, setName] = useState('');
  const [from, setFrom] = useState(localInput(start));
  const [to, setTo] = useState(localInput(new Date(start.getTime() + 2 * 3600_000)));
  const [ids, setIds] = useState<string[]>([]);
  const [notif, setNotif] = useState(true);
  const [hooks, setHooks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const s = new Date(from), e2 = new Date(to);
  const reason = !ids.length ? 'Pick at least one OLT.' : !(e2 > s) ? 'The end must be after the start.' : e2.getTime() - s.getTime() > 31 * 86400_000 ? 'A window lasts at most 31 days.' : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.post('/maintenance-windows', { name: name.trim(), scope_type: 'olt', scope_ids: ids, starts_at: s.toISOString(), ends_at: e2.toISOString(), suppress_notifications: notif, suppress_webhooks: hooks });
      toast('good', `Maintenance ${name} planned.`); void qc.invalidateQueries({ queryKey: ['maintenance-windows'] }); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title="Plan maintenance" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="mw-form" busy={busy} reason={reason}>Plan</Button></>}>
      <form id="mw-form" onSubmit={submit}>
        <div className="field"><label htmlFor="mw-n">Name</label><input id="mw-n" className="input" required maxLength={100} placeholder="Firmware upgrade, fibre splicing…" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="form-grid">
          <div className="field"><label htmlFor="mw-f">Starts</label><input id="mw-f" className="input" type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><label htmlFor="mw-t">Ends</label><input id="mw-t" className="input" type="datetime-local" required value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
        <fieldset className="plain"><legend>OLTs</legend>
          {olts.map((o) => <label className="check" key={o.id}><input type="checkbox" checked={ids.includes(o.id)} onChange={(e) => setIds((xs) => (e.target.checked ? [...xs, o.id] : xs.filter((x) => x !== o.id)))} /> {o.name}</label>)}
        </fieldset>
        <label className="check"><input type="checkbox" checked={notif} onChange={(e) => setNotif(e.target.checked)} /> Silence notifications</label>
        <label className="check"><input type="checkbox" checked={hooks} onChange={(e) => setHooks(e.target.checked)} /> Also hold back webhooks (billing will not hear about outages in the window)</label>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
