/**
 * Single sign-on (FC-P10-011): OpenID Connect providers, their group-to-role
 * mappings, and a live test. The client secret is write-only.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import type { IdentityProvider } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';

interface Role { id: string; key: string; name: string }
type List = { data: IdentityProvider[]; redirect_uri: string | null };
const words = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

export function AdminSso() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['identity-providers'], queryFn: () => api.get<List>('/identity-providers') });
  const [edit, setEdit] = useState<IdentityProvider | 'new' | null>(null);
  const [del, setDel] = useState<IdentityProvider | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const test = async (p: IdentityProvider) => {
    setTesting(p.id);
    try {
      const r = await api.post<{ ok: boolean; error?: string; issuer?: string; signing_keys?: number; warning?: string }>(`/identity-providers/${p.id}/test`);
      if (r.ok) toast(r.warning ? 'warning' : 'good', `${p.name}: reached ${r.issuer}, ${r.signing_keys} signing key${r.signing_keys === 1 ? '' : 's'}.${r.warning ? ` ${r.warning}` : ''}`);
      else toast('critical', `${p.name}: ${r.error}`, undefined, 12_000);
    } catch (e) { toast('critical', (e as Error).message); } finally { setTesting(null); }
  };
  return (
    <>
      <PageHead title="Single sign-on" sub="Let people sign in with your organisation's identity provider (OpenID Connect)" />
      <Card title="Callback address">
        {list.data && (list.data.redirect_uri
          ? <p style={{ margin: 0 }}>Register this redirect URI at each provider:<code className="mono" style={{ display: 'block', marginTop: 6, overflowWrap: 'anywhere' }}>{list.data.redirect_uri}</code></p>
          : <p className="reason" style={{ margin: 0 }}>Set <code className="mono">FC_PUBLIC_URL</code> on the server (the address people open FiberCore at); single sign-on needs it for the callback address.</p>)}
      </Card>
      <Card title="Identity providers" body={false} tools={<Button kind="primary" size="sm" onClick={() => setEdit('new')}>Add provider</Button>}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
          <Empty>No identity providers. Add Keycloak, Microsoft Entra ID, Google Workspace, Okta or any OpenID Connect provider.</Empty>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Identity providers table">
            <table className="t">
              <thead><tr><th>Name</th><th>Issuer</th><th>Domains</th><th>Users</th><th>Options</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{list.data.data.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}<div className="muted mono" style={{ fontSize: 12 }}>{p.key}</div></td>
                  <td className="mono" style={{ fontSize: 12 }}>{p.issuer}</td>
                  <td>{p.email_domains.join(', ') || <span className="muted">—</span>}</td>
                  <td className="num">{p.linked_users}</td>
                  <td><span className="btn-row">
                    {!p.enabled && <Badge level="neutral" label="Disabled" plain />}
                    {p.enforce && <Badge level="warning" label="Password off" plain />}
                    {p.auto_create && <Badge level="good" label="Creates users" plain />}
                    {p.role_mappings.length > 0 && <Badge level="neutral" label={`${p.role_mappings.length} group mapping${p.role_mappings.length === 1 ? '' : 's'}`} plain />}
                  </span></td>
                  <td className="r"><span className="btn-row" style={{ justifyContent: 'flex-end' }}>
                    <Button size="sm" kind="ghost" busy={testing === p.id} onClick={() => void test(p)} aria-label={`Test ${p.name}`}>Test</Button>
                    <Button size="sm" kind="ghost" onClick={() => setEdit(p)} aria-label={`Edit ${p.name}`}>Edit</Button>
                    <Button size="sm" kind="ghost" onClick={() => setDel(p)} aria-label={`Delete ${p.name}`}>Delete</Button>
                  </span></td>
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {edit && <ProviderForm provider={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      <Confirm open={!!del} title={`Delete ${del?.name ?? ''}?`} action="Delete" danger typeToConfirm={del?.key}
        body={`Its ${del?.linked_users ?? 0} linked user(s) keep their accounts and roles, but can only sign in with a password; reset it for those who have none.`} onClose={() => setDel(null)}
        onConfirm={async () => { await api.del(`/identity-providers/${del!.id}`); void qc.invalidateQueries({ queryKey: ['identity-providers'] }); toast('good', 'Identity provider deleted.'); }} />
    </>
  );
}

function ProviderForm({ provider, onClose }: { provider: IdentityProvider | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useSession();
  const roles = useQuery({ queryKey: ['roles'], enabled: can('role:read'), queryFn: () => api.get<Page<Role>>('/roles') });
  const p = provider;
  const [f, setF] = useState({
    name: p?.name ?? '', key: p?.key ?? '', issuer: p?.issuer ?? '', client_id: p?.client_id ?? '', secret: '', removeSecret: false,
    scopes: (p?.scopes ?? ['openid', 'email', 'profile']).join(' '), domains: (p?.email_domains ?? []).join(', '), groups_claim: p?.groups_claim ?? 'groups',
    show_on_login: p?.show_on_login ?? true, auto_create: p?.auto_create ?? false, trust_email: p?.trust_email ?? false, enforce: p?.enforce ?? false, enabled: p?.enabled ?? true,
    default_role_id: p?.default_role_id ?? '',
  });
  const [maps, setMaps] = useState<{ group: string; role_id: string }[]>((p?.role_mappings ?? []).map((m) => ({ group: m.group, role_id: m.role_id })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const check = (k: 'show_on_login' | 'auto_create' | 'trust_email' | 'enforce' | 'enabled', label: string, hint?: string) => (
    <label className="check"><input type="checkbox" checked={f[k]} onChange={(e) => set(k, e.target.checked)} /> <span>{label}{hint && <span className="muted"> {hint}</span>}</span></label>
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const body: Record<string, unknown> = {
      name: f.name.trim(), key: f.key.trim(), issuer: f.issuer.trim(), client_id: f.client_id.trim(), scopes: words(f.scopes), email_domains: words(f.domains.toLowerCase()),
      groups_claim: f.groups_claim.trim() || 'groups', show_on_login: f.show_on_login, auto_create: f.auto_create, trust_email: f.trust_email, enforce: f.enforce, enabled: f.enabled,
      default_role_id: f.default_role_id || null, role_mappings: maps.filter((m) => m.group.trim() && m.role_id).map((m) => ({ group: m.group.trim(), role_id: m.role_id })),
    };
    if (f.secret) body.client_secret = f.secret; else if (f.removeSecret) body.client_secret = null;
    try {
      if (p) await api.patch(`/identity-providers/${p.id}`, body, p.version);
      else await api.post('/identity-providers', body);
      void qc.invalidateQueries({ queryKey: ['identity-providers'] });
      toast('good', p ? 'Identity provider saved.' : 'Identity provider added. Use Test to check that FiberCore can reach it.');
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const roleOptions = roles.data?.data ?? [];
  return (
    <Drawer open title={p ? `Edit ${p.name}` : 'Add identity provider'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="idp-form" busy={busy}>{p ? 'Save' : 'Add provider'}</Button></>}>
      <form id="idp-form" onSubmit={submit}>
        <div className="field"><label htmlFor="idp-name">Name</label><span className="hint" id="idp-name-h">On the sign-in button: "Sign in with …"</span>
          <input id="idp-name" className="input" required maxLength={100} aria-describedby="idp-name-h" value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="field"><label htmlFor="idp-key">Short name</label><span className="hint" id="idp-key-h">Lowercase letters, digits and hyphens; part of the sign-in address.</span>
          <input id="idp-key" className="input mono" required pattern="[a-z0-9][a-z0-9\-]{1,62}" aria-describedby="idp-key-h" value={f.key} onChange={(e) => set('key', e.target.value)} /></div>
        <div className="field"><label htmlFor="idp-issuer">Issuer URL</label><span className="hint" id="idp-issuer-h">For example https://login.microsoftonline.com/&lt;tenant&gt;/v2.0 or https://sso.example.net/realms/noc</span>
          <input id="idp-issuer" className="input mono" type="url" required aria-describedby="idp-issuer-h" value={f.issuer} onChange={(e) => set('issuer', e.target.value)} /></div>
        <div className="field"><label htmlFor="idp-client">Client ID</label>
          <input id="idp-client" className="input mono" required maxLength={255} value={f.client_id} onChange={(e) => set('client_id', e.target.value)} autoComplete="off" /></div>
        <div className="field"><label htmlFor="idp-secret">Client secret</label><span className="hint" id="idp-secret-h">{p?.has_client_secret ? 'Stored encrypted. Leave empty to keep it.' : 'Stored encrypted and never shown again.'}</span>
          <input id="idp-secret" className="input mono" type="password" autoComplete="new-password" aria-describedby="idp-secret-h" value={f.secret} onChange={(e) => set('secret', e.target.value)} /></div>
        {p?.has_client_secret && !f.secret && <label className="check"><input type="checkbox" checked={f.removeSecret} onChange={(e) => set('removeSecret', e.target.checked)} /> Remove the secret (a public client that uses PKCE only)</label>}
        <div className="field"><label htmlFor="idp-domains">Email domains</label><span className="hint" id="idp-domains-h">People who enter an email in these domains are sent to this provider. Separate with commas.</span>
          <input id="idp-domains" className="input" aria-describedby="idp-domains-h" value={f.domains} onChange={(e) => set('domains', e.target.value)} /></div>
        <div className="field"><label htmlFor="idp-scopes">Scopes</label>
          <input id="idp-scopes" className="input mono" value={f.scopes} onChange={(e) => set('scopes', e.target.value)} /></div>
        <fieldset>
          <legend>Sign-in</legend>
          {check('enabled', 'Enabled')}
          {check('show_on_login', 'Show a button on the sign-in page')}
          {check('trust_email', "Trust the provider's email addresses", '(link existing users even without email_verified; Microsoft Entra ID needs this)')}
          {check('enforce', 'Linked users cannot sign in with a password', '(while this provider is enabled)')}
        </fieldset>
        <fieldset>
          <legend>Roles</legend>
          {check('auto_create', 'Create a user at the first sign-in')}
          <div className="field"><label htmlFor="idp-default">Default role for new users</label><span className="hint" id="idp-default-h">Used when there are no group mappings.</span>
            <select id="idp-default" className="input" aria-describedby="idp-default-h" value={f.default_role_id} onChange={(e) => set('default_role_id', e.target.value)}>
              <option value="">None</option>
              {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="idp-claim">Groups claim</label><span className="hint" id="idp-claim-h">Where the provider puts the groups, e.g. groups, or realm_access.roles for Keycloak roles.</span>
            <input id="idp-claim" className="input mono" aria-describedby="idp-claim-h" value={f.groups_claim} onChange={(e) => set('groups_claim', e.target.value)} /></div>
          <p className="muted" style={{ marginTop: 0 }}>With group mappings, the provider decides each user's roles at every sign-in, and people in none of these groups cannot sign in.</p>
          {maps.map((m, i) => (
            <div className="btn-row" key={i} style={{ marginBottom: 8 }}>
              <input className="input" aria-label={`Group ${i + 1}`} placeholder="Group at the provider" value={m.group} onChange={(e) => setMaps((xs) => xs.map((x, j) => (j === i ? { ...x, group: e.target.value } : x)))} />
              <select className="input" aria-label={`Role for group ${i + 1}`} value={m.role_id} onChange={(e) => setMaps((xs) => xs.map((x, j) => (j === i ? { ...x, role_id: e.target.value } : x)))}>
                <option value="">Choose a role</option>
                {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <Button size="sm" kind="ghost" onClick={() => setMaps((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove mapping ${i + 1}`}>Remove</Button>
            </div>
          ))}
          <Button size="sm" onClick={() => setMaps((xs) => [...xs, { group: '', role_id: '' }])}>Add group mapping</Button>
        </fieldset>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
