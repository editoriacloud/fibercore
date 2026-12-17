/** API keys (FC-P9-003 §3): scoped, optionally IP-restricted and expiring; the secret is shown once. */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime } from '../lib/format.ts';
import { parseCidrs, summariseScopes } from '../lib/admin.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';
import { OneTimeSecret, PermissionPicker } from '../components/admin.tsx';

interface Key { id: string; name: string; prefix: string; scopes: string[]; allowed_cidrs: string[] | null; expires_at: string | null; last_used_at: string | null; created_at: string; revoked_at: string | null }
interface Perm { key: string; description: string }

export function AdminKeys() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const [revoked, setRevoked] = useState(false);
  const list = useQuery({ queryKey: ['api-keys', revoked], queryFn: () => api.get<Page<Key>>('/api-keys', { limit: 200, include_revoked: revoked || undefined }) });
  const perms = useQuery({ queryKey: ['permissions'], staleTime: Infinity, queryFn: () => api.get<Page<Perm>>('/permissions') });
  const [creating, setCreating] = useState(false);
  const [del, setDel] = useState<Key | null>(null);
  const now = Date.now();
  return (
    <>
      <PageHead title="API keys" sub="For billing, CRM and scripts; every call is audited under the key's name" />
      <Card title="Keys" body={false} tools={<>
        <label className="check" style={{ fontSize: 13 }}><input type="checkbox" checked={revoked} onChange={(e) => setRevoked(e.target.checked)} /> Show revoked</label>
        {canAny('api_key:create') && <Button kind="primary" size="sm" onClick={() => setCreating(true)}>New API key</Button>}
      </>}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
          <Empty>No API keys. A key lets another system call the FiberCore API with only the permissions you give it.</Empty>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="API keys table">
            <table className="t">
              <thead><tr><th>Name</th><th>Status</th><th>Scopes</th><th>Allowed from</th><th>Expires</th><th>Last used</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{list.data.data.map((k) => {
                const expired = !!k.expires_at && Date.parse(k.expires_at) <= now;
                return (
                  <tr key={k.id}>
                    <td>{k.name}<div className="muted mono" style={{ fontSize: 12 }}>{k.prefix}_…</div></td>
                    <td>{k.revoked_at ? <Badge level="neutral" label="Revoked" plain /> : expired ? <Badge level="warning" label="Expired" plain /> : <Badge level="good" label="Active" plain />}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{(perms.data ? summariseScopes(k.scopes, perms.data.data) : k.scopes).join(' ')}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{k.allowed_cidrs?.join(', ') || <span className="muted">anywhere</span>}</td>
                    <td>{k.expires_at ? dateTime(k.expires_at) : <span className="muted">never</span>}</td>
                    <td>{k.last_used_at ? ago(k.last_used_at) : <span className="muted">never</span>}</td>
                    <td className="r">{!k.revoked_at && canAny('api_key:revoke') && <Button size="sm" kind="ghost" onClick={() => setDel(k)} aria-label={`Revoke ${k.name}`}>Revoke</Button>}</td>
                  </tr>);
              })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {creating && <NewKey perms={perms.data?.data ?? []} onClose={() => setCreating(false)} />}
      <Confirm open={!!del} title={`Revoke ${del?.name ?? ''}?`} action="Revoke" danger typeToConfirm={del?.name}
        body="Every system using this key stops working at once. This cannot be undone; create a new key instead." onClose={() => setDel(null)}
        onConfirm={async () => { await api.del(`/api-keys/${del!.id}`); void qc.invalidateQueries({ queryKey: ['api-keys'] }); toast('good', 'Key revoked.'); }} />
    </>
  );
}

const PRESETS: [string, string[]][] = [
  ['Billing / CRM', ['onu:read', 'onu:provision', 'onu:suspend', 'discovery:read', 'template:read', 'olt:read', 'job:read']],
  ['Monitoring (read-only)', ['olt:read', 'onu:read', 'alarm:read', 'report:read', 'job:read']],
];

function NewKey({ perms, onClose }: { perms: Perm[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [cidrs, setCidrs] = useState('');
  const [expires, setExpires] = useState('');
  const [env, setEnv] = useState<'live' | 'test'>('live');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const c = parseCidrs(cidrs);
  const known = new Set(perms.map((p) => p.key));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const k = await api.post<{ secret: string }>('/api-keys', { name: name.trim(), scopes, environment: env, ...(c.ok.length ? { allowed_cidrs: c.ok } : {}), ...(expires ? { expires_at: new Date(`${expires}T23:59:59`).toISOString() } : {}) });
      setSecret(k.secret);
      void qc.invalidateQueries({ queryKey: ['api-keys'] });
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  if (secret) return (
    <Drawer open title={`API key ${name}`} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <OneTimeSecret label="API key" value={secret}>
        <p className="muted" style={{ marginBottom: 0 }}>Send it as <code className="mono">Authorization: Bearer &lt;key&gt;</code>. The key can do only what its scopes allow, and never more than you can.</p>
      </OneTimeSecret>
    </Drawer>
  );
  const reason = !scopes.length ? 'Pick at least one scope.' : c.bad.length ? `Not a CIDR block: ${c.bad.join(', ')}` : null;
  return (
    <Drawer open title="New API key" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="key-form" busy={busy} reason={reason}>Create key</Button></>}>
      <form id="key-form" onSubmit={submit}>
        <div className="field"><label htmlFor="k-name">Name</label><span className="hint" id="k-name-h">Which system uses it, e.g. "Billing (production)". It appears in the audit log.</span>
          <input id="k-name" className="input" required maxLength={100} aria-describedby="k-name-h" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="form-grid">
          <div className="field"><label htmlFor="k-exp">Expires <span className="muted">(optional)</span></label><input id="k-exp" className="input" type="date" min={new Date(Date.now() + 86400_000).toISOString().slice(0, 10)} value={expires} onChange={(e) => setExpires(e.target.value)} /></div>
          <div className="field"><label htmlFor="k-env">Environment</label><select id="k-env" className="input" value={env} onChange={(e) => setEnv(e.target.value as 'live' | 'test')}><option value="live">Live</option><option value="test">Test</option></select></div>
          <div className="field span-all"><label htmlFor="k-cidr">Allowed from <span className="muted">(optional)</span></label><span className="hint" id="k-cidr-h">IP addresses or CIDR blocks, separated by commas. Empty: any address.</span>
            <input id="k-cidr" className="input mono" aria-describedby="k-cidr-h" aria-invalid={c.bad.length > 0} placeholder="203.0.113.0/24, 2001:db8::/32" value={cidrs} onChange={(e) => setCidrs(e.target.value)} /></div>
        </div>
        <fieldset className="plain">
          <legend>Scopes</legend>
          <div className="btn-row" style={{ marginBottom: 8 }}>
            {PRESETS.map(([l, ps]) => <Button key={l} size="sm" onClick={() => setScopes(ps.filter((p) => known.has(p)))}>{l}</Button>)}
            {scopes.length > 0 && <Button size="sm" kind="ghost" onClick={() => setScopes([])}>Clear</Button>}
          </div>
          <PermissionPicker all={perms} value={scopes} onChange={setScopes} idPrefix="ks" wildcard />
        </fieldset>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
