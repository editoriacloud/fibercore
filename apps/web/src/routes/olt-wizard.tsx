/**
 * Add-OLT wizard (FC-P6-001 §6.7, NFR-USE-001): connection → detect → capabilities
 * → create, sync and discover. Nothing is stored until the last step; the test
 * runs as a job with the credentials sealed server-side.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { JOB_DONE } from '../lib/format.ts';
import type { Job, Olt } from '../lib/types.ts';
import { Badge, Button, Card, ErrorBox, KV, Loading, PageHead } from '../components/ui.tsx';
import { JobProgress, useJob } from '../components/job.tsx';
import { useSession } from '../lib/session.tsx';
import { useCollectors } from '../lib/collectors.ts';

interface CredSet { id: string; name: string; kind: string; params: Record<string, unknown>; used_by_olts: number }
interface TestResult { ok: boolean; checks: Record<string, { ok: boolean; ms?: number; transport?: string; error?: string }>; driver?: { id: string; family: string; vendor: string; version: string; confidence: number; certification: string } | null;
  identity?: { model?: string; firmware?: string } | null; capabilities?: Record<string, { support: string; note?: string }>; ssh_host_key?: string }

const STEPS = ['Connection', 'Detect', 'Capabilities', 'Create'] as const;

export function OltWizard() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const creds = useQuery({ queryKey: ['credential-sets'], queryFn: () => api.get<Page<CredSet>>('/credential-sets', { limit: 200 }) });
  const { canAny } = useSession();
  const collectors = useCollectors(canAny('platform:status'));
  const usable = (collectors.data?.data ?? []).filter((c) => c.status !== 'revoked');
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ name: '', host: '', transport: 'ssh', port: '22', credMode: 'new' as 'new' | 'existing', credId: '', user: '', password: '', credName: '', snmp: '', collector: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [testJob, setTestJob] = useState<string | null>(null);
  const test = useJob(testJob);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ olt: Olt; sync: string } | null>(null);
  const sync = useJob(created?.sync);
  const [discJob, setDiscJob] = useState<string | null>(null);

  const port = Number(f.port) || (f.transport === 'ssh' ? 22 : 23);
  const via = () => (f.collector ? { collector_id: f.collector } : {});
  const cliCreds = () => (f.credMode === 'existing' ? { cli_credential_set_id: f.credId } : { cli_credentials: { kind: f.transport, params: { username: f.user }, secret: { password: f.password } } });
  const result = test.data && JOB_DONE.has(test.data.status) ? (test.data.result as TestResult | null) : null;

  const runTest = async (e?: FormEvent) => {
    e?.preventDefault();
    setErr(null); setBusy(true);
    try {
      const j = await api.post<Job>('/olts/test-connection', { mgmt_host: f.host.trim(), transports: [f.transport], [`${f.transport}_port`]: port, ...cliCreds(), ...via() });
      setTestJob(j.id); setStep(1);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };

  const [savedCred, setSavedCred] = useState<string | null>(null);
  const create = async () => {
    setErr(null); setBusy(true);
    try {
      let credId = f.credId;
      if (f.credMode === 'new' && savedCred) credId = savedCred;
      else if (f.credMode === 'new') {
        const c = await api.post<{ id: string }>('/credential-sets', { name: f.credName.trim() || `${f.name.trim()} ${f.transport.toUpperCase()}`, kind: f.transport, params: { username: f.user }, secret: { password: f.password } });
        credId = c.id;
        setSavedCred(c.id); // a retry after a later failure reuses it instead of creating a second set
      }
      const olt = await api.post<Olt>('/olts', { name: f.name.trim(), mgmt_host: f.host.trim(), transports: [f.transport], [`${f.transport}_port`]: port, cli_credential_id: credId, lifecycle: 'active', ...via(),
        ...(result?.driver?.id ? { driver_id: result.driver.id } : {}) });
      const j = await api.post<Job>(`/olts/${olt.id}/sync`, { import_onus: true });
      setCreated({ olt, sync: j.id }); setStep(3);
      void qc.invalidateQueries({ queryKey: ['olts'] });
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };

  const syncDone = sync.data && JOB_DONE.has(sync.data.status);
  const discover = async () => {
    try { const j = await api.post<Job>(`/olts/${created!.olt.id}/discover`); setDiscJob(j.id); } catch (x) { setErr(x); }
  };
  const disc = useJob(discJob);
  const discDone = disc.data && JOB_DONE.has(disc.data.status);

  return (
    <>
      <PageHead title="Add an OLT" crumbs={<Link to="/olts">OLTs</Link>} />
      <ol className="wizard-steps" aria-label="Steps">
        {STEPS.map((s, i) => <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : ''}><span className="sr-only">Step {i + 1}{i < step ? ', done' : ''}: </span>{s}</li>)}
      </ol>

      {step === 0 && (
        <Card title="Connection">
          <form onSubmit={runTest} className="form-grid">
            <div className="field"><label htmlFor="w-name">Name</label><input id="w-name" className="input" value={f.name} onChange={set('name')} required maxLength={100} placeholder="Harbour-02" /></div>
            <div className="field"><label htmlFor="w-host">Management address</label><span className="hint" id="w-host-h">IP address or host name the server (or a collector) can reach.</span>
              <input id="w-host" className="input mono" aria-describedby="w-host-h" value={f.host} onChange={set('host')} required maxLength={253} /></div>
            {usable.length > 0 && (
              <div className="field span-all"><label htmlFor="w-via">Reach it through</label><span className="hint" id="w-via-h">Pick a collector when the OLT is on a network this server cannot reach; the collector connects to it and runs every command.</span>
                <select id="w-via" className="input" aria-describedby="w-via-h" value={f.collector} onChange={set('collector')}>
                  <option value="">This server (direct)</option>
                  {usable.map((c) => <option key={c.id} value={c.id} disabled={!c.capabilities?.polling}>{c.name}{c.status !== 'connected' ? ' (not connected)' : !c.capabilities?.polling ? ' (upgrade needed)' : ''}</option>)}
                </select></div>
            )}
            <div className="field"><label htmlFor="w-tr">CLI transport</label>
              <select id="w-tr" className="input" value={f.transport} onChange={(e) => setF((x) => ({ ...x, transport: e.target.value, port: e.target.value === 'ssh' ? '22' : '23' }))}><option value="ssh">SSH</option><option value="telnet">Telnet</option></select></div>
            <div className="field"><label htmlFor="w-port">Port</label><input id="w-port" className="input num" inputMode="numeric" value={f.port} onChange={set('port')} pattern="[0-9]{1,5}" required /></div>
            <fieldset className="field span-all">
              <legend>Credentials</legend>
              <div className="seg" role="group" aria-label="Credential source">
                <button type="button" aria-pressed={f.credMode === 'new'} onClick={() => setF((x) => ({ ...x, credMode: 'new' }))}>New</button>
                <button type="button" aria-pressed={f.credMode === 'existing'} onClick={() => setF((x) => ({ ...x, credMode: 'existing', credId: x.credId || creds.data?.data.find((c) => c.kind === x.transport)?.id || '' }))} disabled={!creds.data?.data.length}>Saved set</button>
              </div>
              {f.credMode === 'existing' ? (
                <div className="field" style={{ marginTop: 10 }}><label htmlFor="w-cred">Credential set</label>
                  <select id="w-cred" className="input" value={f.credId} onChange={set('credId')} required>
                    <option value="">Choose…</option>
                    {creds.data?.data.filter((c) => c.kind === f.transport).map((c) => <option key={c.id} value={c.id}>{c.name} ({String(c.params.username ?? '')}, used by {c.used_by_olts})</option>)}
                  </select></div>
              ) : (
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <div className="field"><label htmlFor="w-user">Username</label><input id="w-user" className="input" value={f.user} onChange={set('user')} autoComplete="off" required maxLength={64} /></div>
                  <div className="field"><label htmlFor="w-pass">Password</label><input id="w-pass" className="input" type="password" value={f.password} onChange={set('password')} autoComplete="new-password" required maxLength={256} /></div>
                  <div className="field span-all"><label htmlFor="w-cn">Save as <span className="muted">(optional name)</span></label><span className="hint" id="w-cn-h">Stored encrypted and reusable for other OLTs; the password is never shown again.</span>
                    <input id="w-cn" className="input" aria-describedby="w-cn-h" value={f.credName} onChange={set('credName')} maxLength={100} /></div>
                </div>
              )}
            </fieldset>
            {err !== null && <div className="span-all"><ErrorBox error={err} /></div>}
            <div className="form-actions span-all"><Button type="submit" kind="primary" busy={busy}>Test connection</Button></div>
          </form>
        </Card>
      )}

      {step === 1 && testJob && (
        <Card title="Detect">
          <JobProgress id={testJob} />
          {result && (result.ok ? (
            <>
              <KV items={[['Driver', result.driver ? `${result.driver.id} ${result.driver.version} (${result.driver.family})` : 'none matched'], ['Model', result.identity?.model], ['Firmware', result.identity?.firmware],
                ['Confidence', result.driver ? `${Math.round(result.driver.confidence * 100)} %` : null], ['Certification', result.driver ? <Badge level={result.driver.certification === 'certified' ? 'good' : 'warning'} label={result.driver.certification} plain /> : null],
                ['SSH host key', result.ssh_host_key ? <code className="mono">{result.ssh_host_key}</code> : null],
                ...Object.entries(result.checks).map(([k, c]) => [`Check ${k}`, <Badge level={c.ok ? 'good' : 'critical'} label={c.ok ? `ok${c.ms ? ` · ${c.ms} ms` : ''}` : c.error ?? 'failed'} plain />] as [string, React.ReactNode])]} />
              {result.ssh_host_key && <p className="reason">Compare the host key with the OLT's own (display ssh server-key). FiberCore pins it on the first sync and refuses a different key later.</p>}
            </>
          ) : <ErrorBox error={{ name: 'Error', message: Object.entries(result.checks).filter(([, c]) => !c.ok).map(([k, c]) => `${k}: ${c.error ?? 'failed'}`).join('; ') || 'The connection test failed.' }} />)}
          <div className="form-actions">
            <Button onClick={() => { setStep(0); setTestJob(null); }}>Back</Button>
            <Button kind="primary" reason={!result ? 'Wait for the test to finish.' : !result.ok ? 'The test failed: go back and fix the connection.' : !result.driver ? 'No driver recognised this OLT.' : null} onClick={() => setStep(2)}>Next</Button>
          </div>
        </Card>
      )}

      {step === 2 && result && (
        <Card title="What will and will not work">
          <p className="muted" style={{ marginTop: 0 }}>From the {result.driver?.vendor} driver for {result.identity?.model ?? 'this OLT'}. Partial means it works with the limits noted; none means the action stays disabled with this reason.</p>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Capabilities">
            <table className="t"><thead><tr><th>Capability</th><th>Support</th><th>Note</th></tr></thead>
              <tbody>{Object.entries(result.capabilities ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, c]) => (
                <tr key={k}><td className="mono">{k}</td><td><Badge level={c.support === 'full' ? 'good' : c.support === 'none' ? 'neutral' : 'warning'} label={c.support} plain /></td><td className="muted">{c.note ?? ''}</td></tr>))}</tbody></table>
          </div>
          {err !== null && <ErrorBox error={err} />}
          <div className="form-actions"><Button onClick={() => setStep(1)}>Back</Button><Button kind="primary" busy={busy} onClick={() => void create()}>Add {f.name || 'OLT'} and import ONUs</Button></div>
        </Card>
      )}

      {step === 3 && created && (
        <Card title={`Adding ${created.olt.name}`}>
          <h3>Sync and import of existing ONUs</h3>
          <JobProgress id={created.sync} />
          {syncDone && (
            <>
              <h3 style={{ marginTop: 16 }}>Discover new ONUs</h3>
              {!discJob ? <Button kind="primary" onClick={() => void discover()}>Run discovery</Button> : <JobProgress id={discJob} />}
            </>
          )}
          {err !== null && <ErrorBox error={err} />}
          <div className="form-actions">
            <Button onClick={() => void nav({ to: '/olts/$oltId', params: { oltId: created.olt.id } })}>Open OLT</Button>
            {discDone && <Button kind="primary" onClick={() => void nav({ to: '/unconfigured' })}>Go to unconfigured ONUs</Button>}
          </div>
        </Card>
      )}
      {creds.isPending && step === 0 && <Loading label="Loading saved credentials…" />}
    </>
  );
}
