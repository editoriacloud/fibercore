/**
 * Service templates and auto-authorization rules (FC-P6-001 §6.9). Templates are
 * versioned: saving a change creates a new version, ONUs keep the version they
 * were provisioned with. Rules can be tried against recently discovered ONUs.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, num } from '../lib/format.ts';
import type { Olt, UnauthorizedOnu } from '../lib/types.ts';
import { describe, matches, type RuleMatch } from '../lib/rules.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';

interface Service { name: string; kind: string; vlan: number | string; user_vlan?: number | string; uni_mode?: string; multicast?: boolean }
interface Spec { technology: string; services: Service[]; olt_profiles?: { line?: string; service?: string }; [k: string]: unknown }
interface Template { id: string; key: string; name: string; description: string | null; status: string; version: number; onu_count: number; current_version: { spec: Spec; version_no: number; notes: string | null } | null }
interface Rule { id: string; name: string; priority: number; enabled: boolean; match: RuleMatch; action: { template_id: string; description_pattern?: string }; hit_count: number; last_hit_at: string | null; version: number }

const route = getRouteApi('/templates');
const KINDS = ['internet', 'iptv', 'voip', 'management', 'tr069', 'other'];

export function Templates() {
  const { tab = 'templates' } = route.useSearch();
  const nav = useNavigate();
  return (
    <>
      <PageHead title="Service templates" sub="What an ONU gets when it is authorized" />
      <div className="tabs" role="tablist" aria-label="Service sections">
        <button type="button" role="tab" aria-selected={tab === 'templates'} onClick={() => void nav({ to: '/templates', search: {}, replace: true })}>Templates</button>
        <button type="button" role="tab" aria-selected={tab === 'rules'} onClick={() => void nav({ to: '/templates', search: { tab: 'rules' }, replace: true })}>Auto-authorization rules</button>
      </div>
      {tab === 'rules' ? <Rules /> : <TemplateList />}
    </>
  );
}

function TemplateList() {
  const { can } = useSession();
  const list = useQuery({ queryKey: ['templates', 'all'], queryFn: () => api.get<Page<Template>>('/service-templates', { limit: 200 }) });
  const [edit, setEdit] = useState<Template | 'new' | null>(null);
  return (
    <Card title="Templates" body={false} tools={can('template:write') && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>New template</Button>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
        <Empty>No templates yet. A template says which VLANs and OLT profiles an ONU gets; create one to start authorizing ONUs.</Empty>
      ) : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Templates table">
          <table className="t">
            <thead><tr><th>Name</th><th>Status</th><th>Services</th><th>OLT profiles</th><th className="r">Version</th><th className="r">ONUs</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{list.data.data.map((t) => (
              <tr key={t.id}>
                <td>{t.name}<div className="muted mono" style={{ fontSize: 12 }}>{t.key}</div></td>
                <td><Badge level={t.status === 'active' ? 'good' : 'neutral'} label={t.status} plain /></td>
                <td>{t.current_version?.spec.services.map((s) => `${s.name} (VLAN ${s.vlan})`).join(', ')}</td>
                <td className="mono" style={{ fontSize: 12 }}>{[t.current_version?.spec.olt_profiles?.line, t.current_version?.spec.olt_profiles?.service].filter(Boolean).join(' / ') || '—'}</td>
                <td className="r num">{t.current_version?.version_no ?? '—'}</td>
                <td className="r num">{num(t.onu_count)}</td>
                <td className="r">{can('template:write') && <Button size="sm" onClick={() => setEdit(t)} aria-label={`Edit ${t.name}`}>Edit</Button>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <TemplateEditor template={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function TemplateEditor({ template, onClose }: { template: Template | null; onClose: () => void }) {
  const qc = useQueryClient();
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }) });
  const firstOlt = olts.data?.data[0]?.id;
  const profiles = useQuery({ queryKey: ['olt', firstOlt, 'profiles'], enabled: !!firstOlt, queryFn: () => api.get<{ data: { kind: string; name: string }[] }>(`/olts/${firstOlt}/profiles`) });
  const spec = template?.current_version?.spec;
  const [name, setName] = useState(template?.name ?? '');
  const [key, setKey] = useState(template?.key ?? '');
  const [desc, setDesc] = useState(template?.description ?? '');
  const [status, setStatus] = useState(template?.status ?? 'active');
  const [tech, setTech] = useState(spec?.technology ?? 'gpon');
  const [line, setLine] = useState(spec?.olt_profiles?.line ?? '');
  const [srv, setSrv] = useState(spec?.olt_profiles?.service ?? '');
  const [services, setServices] = useState<Service[]>(spec?.services.map((s) => ({ ...s })) ?? [{ name: 'internet', kind: 'internet', vlan: 100 }]);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const autoKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  const upd = (i: number, p: Partial<Service>) => setServices((xs) => xs.map((s, j) => (j === i ? { ...s, ...p } : s)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const newSpec: Spec = { ...(spec ?? {}), technology: tech, services: services.map((s) => ({ ...s, vlan: Number(s.vlan), ...(s.user_vlan !== undefined && s.user_vlan !== '' ? { user_vlan: Number(s.user_vlan) } : { user_vlan: undefined }) })),
      ...(line || srv ? { olt_profiles: { ...(line ? { line } : {}), ...(srv ? { service: srv } : {}) } } : { olt_profiles: undefined }) };
    const clean = JSON.parse(JSON.stringify(newSpec)) as Spec;
    try {
      if (!template) {
        await api.post('/service-templates', { key: key || autoKey(name), name: name.trim(), ...(desc.trim() ? { description: desc.trim() } : {}), status, spec: clean });
        toast('good', `Template ${name} created.`);
      } else {
        if (JSON.stringify(clean) !== JSON.stringify(spec)) await api.post(`/service-templates/${template.id}/versions`, { spec: clean, ...(notes.trim() ? { notes: notes.trim() } : {}) });
        if (name !== template.name || (desc || null) !== template.description || status !== template.status) await api.patch(`/service-templates/${template.id}`, { name: name.trim(), description: desc.trim() || null, status });
        toast('good', `Template ${name} saved.`);
      }
      void qc.invalidateQueries({ queryKey: ['templates'] });
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const lineProfiles = profiles.data?.data.filter((p) => p.kind === 'line') ?? [];
  const srvProfiles = profiles.data?.data.filter((p) => p.kind === 'service') ?? [];

  return (
    <Drawer open title={template ? `Edit ${template.name}` : 'New template'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="tpl-form" busy={busy}>{template ? 'Save' : 'Create'}</Button></>}>
      <form id="tpl-form" onSubmit={submit}>
        <div className="field"><label htmlFor="t-name">Name</label><input id="t-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={128} /></div>
        {!template && <div className="field"><label htmlFor="t-key">Key</label><span className="hint" id="t-key-h">Stable identifier for the API and integrations: lowercase letters, digits, . _ -</span>
          <input id="t-key" className="input mono" aria-describedby="t-key-h" value={key || autoKey(name)} onChange={(e) => setKey(e.target.value)} pattern="[a-z0-9][a-z0-9_.\-]{1,62}" required /></div>}
        <div className="field"><label htmlFor="t-desc">Description <span className="muted">(optional)</span></label><input id="t-desc" className="input" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={1000} /></div>
        <div className="form-grid">
          <div className="field"><label htmlFor="t-st">Status</label><select id="t-st" className="input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">Active</option><option value="draft">Draft</option>{template && <option value="archived">Archived</option>}</select></div>
          <div className="field"><label htmlFor="t-tech">Technology</label><select id="t-tech" className="input" value={tech} onChange={(e) => setTech(e.target.value)}><option value="gpon">GPON</option><option value="xgspon">XGS-PON</option><option value="epon">EPON</option><option value="any">Any</option></select></div>
          <div className="field"><label htmlFor="t-line">OLT line profile <span className="muted">(if the OLT uses named profiles)</span></label>
            <input id="t-line" className="input mono" list="t-line-l" value={line} onChange={(e) => setLine(e.target.value)} pattern="[A-Za-z0-9][A-Za-z0-9_.\-\/]{0,63}" />
            <datalist id="t-line-l">{lineProfiles.map((p) => <option key={p.name} value={p.name} />)}</datalist></div>
          <div className="field"><label htmlFor="t-srv">OLT service profile</label>
            <input id="t-srv" className="input mono" list="t-srv-l" value={srv} onChange={(e) => setSrv(e.target.value)} pattern="[A-Za-z0-9][A-Za-z0-9_.\-\/]{0,63}" />
            <datalist id="t-srv-l">{srvProfiles.map((p) => <option key={p.name} value={p.name} />)}</datalist></div>
        </div>
        <h3 style={{ marginTop: 8 }}>Services</h3>
        {services.map((s, i) => (
          <fieldset key={i} className="service-row">
            <legend className="sr-only">Service {i + 1}</legend>
            <div className="field"><label htmlFor={`s-n-${i}`}>Name</label><input id={`s-n-${i}`} className="input mono" value={s.name} onChange={(e) => upd(i, { name: e.target.value })} pattern="[a-z][a-z0-9_\-]{0,31}" required /></div>
            <div className="field"><label htmlFor={`s-k-${i}`}>Kind</label><select id={`s-k-${i}`} className="input" value={s.kind} onChange={(e) => upd(i, { kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></div>
            <div className="field"><label htmlFor={`s-v-${i}`}>VLAN</label><input id={`s-v-${i}`} className="input num" inputMode="numeric" value={String(s.vlan)} onChange={(e) => upd(i, { vlan: e.target.value })} pattern="[0-9]{1,4}" required /></div>
            <div className="field"><label htmlFor={`s-u-${i}`}>User VLAN</label><input id={`s-u-${i}`} className="input num" inputMode="numeric" value={s.user_vlan === undefined ? '' : String(s.user_vlan)} placeholder="same" onChange={(e) => upd(i, { user_vlan: e.target.value })} pattern="[0-9]{0,4}" /></div>
            <Button size="sm" kind="ghost" reason={services.length === 1 ? 'A template needs at least one service.' : null} onClick={() => setServices((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove service ${s.name}`}>Remove</Button>
          </fieldset>
        ))}
        <Button size="sm" reason={services.length >= 16 ? 'At most 16 services.' : null} onClick={() => setServices((xs) => [...xs, { name: `svc${xs.length + 1}`, kind: 'other', vlan: 200 }])}>Add service</Button>
        {template && <div className="field" style={{ marginTop: 12 }}><label htmlFor="t-notes">Change note <span className="muted">(kept with the new version)</span></label><input id="t-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></div>}
        {template && <p className="reason">Changing services or profiles creates version {(template.current_version?.version_no ?? 0) + 1}. ONUs already provisioned keep their version until they are re-provisioned.</p>}
        {err !== null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

// ---------------------------------------------------------------- rules
function Rules() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['rules'], queryFn: () => api.get<{ data: Rule[] }>('/auto-authorization-rules') });
  const tpls = useQuery({ queryKey: ['templates', 'all'], queryFn: () => api.get<Page<Template>>('/service-templates', { limit: 200 }) });
  const [edit, setEdit] = useState<Rule | 'new' | null>(null);
  const [del, setDel] = useState<Rule | null>(null);
  const tname = (id: string) => tpls.data?.data.find((t) => t.id === id)?.name ?? 'unknown template';
  const toggle = async (r: Rule) => {
    try { await api.patch(`/auto-authorization-rules/${r.id}`, { enabled: !r.enabled }, r.version); void qc.invalidateQueries({ queryKey: ['rules'] }); } catch (e) { toast('critical', (e as Error).message); }
  };
  return (
    <Card title="Rules, first match wins (lowest priority number first)" body={false} tools={canAny('onu:provision') && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>New rule</Button>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} /> : !list.data.data.length ? (
        <Empty>No rules. With a rule, matching ONUs are authorized as soon as they are discovered, with zero clicks.</Empty>
      ) : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Rules table">
          <table className="t">
            <thead><tr><th className="r">Priority</th><th>Name</th><th>Matches</th><th>Template</th><th className="r">Hits</th><th>Enabled</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{list.data.data.map((r) => (
              <tr key={r.id}>
                <td className="r num">{r.priority}</td><td>{r.name}</td>
                <td className="muted">{describe(r)}</td>
                <td>{tname(r.action.template_id)}</td>
                <td className="r num">{num(r.hit_count)}<div className="muted" style={{ fontSize: 12 }}>{r.last_hit_at ? ago(r.last_hit_at) : ''}</div></td>
                <td>{canAny('onu:provision') ? <button type="button" className="switch" role="switch" aria-checked={r.enabled} aria-label={`Rule ${r.name} enabled`} onClick={() => void toggle(r)}><span /></button> : r.enabled ? 'yes' : 'no'}</td>
                <td className="r" style={{ whiteSpace: 'nowrap' }}>{canAny('onu:provision') && <><Button size="sm" onClick={() => setEdit(r)}>Edit</Button> <Button size="sm" kind="ghost" onClick={() => setDel(r)} aria-label={`Delete rule ${r.name}`}>Delete</Button></>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <RuleEditor rule={edit === 'new' ? null : edit} templates={tpls.data?.data.filter((t) => t.status === 'active') ?? []} onClose={() => setEdit(null)} />}
      <Confirm open={!!del} title={`Delete rule ${del?.name ?? ''}?`} action="Delete" danger body="Matching ONUs will wait for manual authorization again." onClose={() => setDel(null)}
        onConfirm={async () => { await api.del(`/auto-authorization-rules/${del!.id}`); void qc.invalidateQueries({ queryKey: ['rules'] }); }} />
    </Card>
  );
}

const csv = (s: string) => s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);

function RuleEditor({ rule, templates, onClose }: { rule: Rule | null; templates: Template[]; onClose: () => void }) {
  const qc = useQueryClient();
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<Olt>>('/olts', { limit: 500 }) });
  const found = useQuery({ queryKey: ['unauthorized', 'recent50'], queryFn: () => api.get<Page<UnauthorizedOnu>>('/discovery/unauthorized-onus', { status: 'all', limit: 50 }) });
  const [name, setName] = useState(rule?.name ?? '');
  const [priority, setPriority] = useState(String(rule?.priority ?? 100));
  const [enabled, setEnabled] = useState(rule?.enabled ?? false);
  const [prefixes, setPrefixes] = useState(rule?.match.sn_prefixes?.join(', ') ?? '');
  const [models, setModels] = useState(rule?.match.models?.join(', ') ?? '');
  const [oltIds, setOltIds] = useState<string[]>(rule?.match.olt_ids ?? []);
  const [tpl, setTpl] = useState(rule?.action.template_id ?? templates[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const match = { ...(oltIds.length ? { olt_ids: oltIds } : {}), ...(csv(prefixes).length ? { sn_prefixes: csv(prefixes) } : {}), ...(csv(models).length ? { models: csv(models) } : {}) };
  const tried = found.data?.data ?? [];
  const hits = tried.filter((u) => matches({ match }, u));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const body = { name: name.trim(), priority: Number(priority), enabled, match, action: { template_id: tpl } };
    try {
      if (rule) await api.patch(`/auto-authorization-rules/${rule.id}`, body, rule.version);
      else await api.post('/auto-authorization-rules', body);
      void qc.invalidateQueries({ queryKey: ['rules'] });
      toast('good', `Rule ${name} saved.`);
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={rule ? `Edit rule ${rule.name}` : 'New rule'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="rule-form" busy={busy} reason={!tpl ? 'Create an active template first.' : null}>Save</Button></>}>
      <form id="rule-form" onSubmit={submit}>
        <div className="form-grid">
          <div className="field"><label htmlFor="r-name">Name</label><input id="r-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></div>
          <div className="field"><label htmlFor="r-pri">Priority</label><span className="hint" id="r-pri-h">Lower runs first.</span><input id="r-pri" className="input num" aria-describedby="r-pri-h" inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} pattern="[0-9]{1,5}" required /></div>
        </div>
        <div className="field"><label htmlFor="r-sn">Serial number starts with <span className="muted">(comma-separated, optional)</span></label><input id="r-sn" className="input mono" value={prefixes} onChange={(e) => setPrefixes(e.target.value)} placeholder="HWTC, ZTEG" /></div>
        <div className="field"><label htmlFor="r-m">Model is <span className="muted">(comma-separated, optional)</span></label><input id="r-m" className="input" value={models} onChange={(e) => setModels(e.target.value)} placeholder="EG8145V5" /></div>
        <fieldset className="field"><legend>Only on these OLTs <span className="muted">(none ticked: all)</span></legend>
          {olts.data?.data.map((o) => <label key={o.id} className="check"><input type="checkbox" className="chk" checked={oltIds.includes(o.id)} onChange={(e) => setOltIds((xs) => (e.target.checked ? [...xs, o.id] : xs.filter((x) => x !== o.id)))} /> {o.name}</label>)}
        </fieldset>
        <div className="field"><label htmlFor="r-t">Authorize with template</label>
          <select id="r-t" className="input" value={tpl} onChange={(e) => setTpl(e.target.value)} required>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
        <label className="check"><input type="checkbox" className="chk" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled: authorize matching ONUs automatically as soon as they are discovered</label>
        <section className="rule-test" aria-live="polite">
          <h3>Test against the last {tried.length} discovered ONUs</h3>
          {found.isPending ? <Loading /> : !tried.length ? <p className="muted">No ONUs have been discovered yet.</p> : (
            <>
              <p><strong>{hits.length}</strong> of {tried.length} would match.</p>
              {hits.length > 0 && <ul className="feed">{hits.slice(0, 8).map((u) => <li key={u.id}><span className="mono">{u.serial_number}</span><span className="muted">{u.equipment_id} · {u.olt_name} · {u.pon_port}</span></li>)}</ul>}
            </>
          )}
        </section>
        {err !== null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
