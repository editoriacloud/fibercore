/**
 * Users and roles (FC-P9-003 §2). The server refuses to let anyone grant more
 * than they hold or change their own roles; the UI explains those refusals
 * instead of hiding them, and never shows a button the user lacks the permission for.
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime } from '../lib/format.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, KV, Loading, PageHead, toast } from '../components/ui.tsx';
import { PermissionPicker, UrlTabs } from '../components/admin.tsx';

interface RoleRef { role_id: string; role_key: string; role_name: string; scope_type: string; scope_id: string | null }
interface User { id: string; email: string; display_name: string; status: string; mfa_required: boolean; mfa_enabled: boolean; must_change_password: boolean; last_login_at: string | null; created_at: string; version: number; roles: RoleRef[] }
interface Role { id: string; key: string; name: string; description: string | null; permissions: string[]; is_builtin: boolean; version: number }
interface Perm { key: string; description: string }

const route = getRouteApi('/admin/users');
const STATUS: Record<string, { level: 'good' | 'warning' | 'neutral' | 'critical'; label: string }> = {
  active: { level: 'good', label: 'Active' }, invited: { level: 'neutral', label: 'Invited' }, locked: { level: 'warning', label: 'Locked' }, disabled: { level: 'neutral', label: 'Disabled' },
};

export function AdminUsers() {
  const { tab = 'users' } = route.useSearch();
  const { canAny } = useSession();
  return (
    <>
      <PageHead title="Users and roles" sub="Who can sign in, and what each role allows" />
      {canAny('role:read') && <UrlTabs to="/admin/users" tab={tab} label="Users and roles" tabs={[['users', 'Users'], ['roles', 'Roles']]} />}
      {tab === 'roles' ? <Roles /> : <Users />}
    </>
  );
}

function useRoles(enabled = true) {
  return useQuery({ queryKey: ['roles'], enabled, queryFn: () => api.get<Page<Role>>('/roles') });
}

// ---------------------------------------------------------------- users
function Users() {
  const { canAny } = useSession();
  const list = useQuery({ queryKey: ['users'], queryFn: () => api.get<Page<User>>('/users', { limit: 200 }) });
  const [edit, setEdit] = useState<User | 'new' | null>(null);
  return (
    <Card title="Users" body={false} tools={canAny('user:create') && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>Add user</Button>}>
      {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? <Empty>No users.</Empty> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Users table">
          <table className="t">
            <thead><tr><th>Name</th><th>Status</th><th>Roles</th><th>Two-step sign-in</th><th>Last sign-in</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{list.data.data.map((u) => { const st = STATUS[u.status] ?? { level: 'neutral' as const, label: u.status }; return (
              <tr key={u.id}>
                <td>{u.display_name}<div className="muted" style={{ fontSize: 12 }}>{u.email}</div></td>
                <td><Badge level={st.level} label={st.label} plain />{u.must_change_password && <div className="muted" style={{ fontSize: 12 }}>must change password</div>}</td>
                <td>{u.roles.map((r) => `${r.role_name}${r.scope_type !== 'tenant' ? ` (${r.scope_type})` : ''}`).join(', ') || <span className="muted">none</span>}</td>
                <td>{u.mfa_enabled ? <Badge level="good" label="On" plain /> : u.mfa_required ? <Badge level="warning" label="Required, not set up" plain /> : <span className="muted">Off</span>}</td>
                <td>{u.last_login_at ? ago(u.last_login_at) : <span className="muted">never</span>}</td>
                <td className="r">{canAny('user:update') && <Button size="sm" onClick={() => setEdit(u)} aria-label={`Manage ${u.display_name}`}>Manage</Button>}</td>
              </tr>); })}
            </tbody>
          </table>
        </div>
      )}
      {edit === 'new' && <NewUser onClose={() => setEdit(null)} />}
      {edit && edit !== 'new' && <ManageUser user={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function RolePicker({ roles, value, onChange, disabled }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void; disabled?: string | null }) {
  return (
    <fieldset disabled={!!disabled}>
      <legend>Roles (organisation-wide)</legend>
      {disabled && <p className="reason" style={{ marginTop: 0 }}>{disabled}</p>}
      {roles.map((r) => (
        <label className="check" key={r.id}>
          <input type="checkbox" checked={value.includes(r.id)} onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />
          <span>{r.name} <span className="muted">{r.description ?? ''}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

function NewUser({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { canAny } = useSession();
  const roles = useRoles();
  const [f, setF] = useState({ email: '', name: '', password: '', must: true, mfa: false });
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.post('/users', { email: f.email.trim(), display_name: f.name.trim(), password: f.password, must_change_password: f.must, mfa_required: f.mfa,
        ...(picked.length ? { roles: picked.map((id) => ({ role_id: id, scope_type: 'tenant' })) } : {}) });
      toast('good', `${f.name} can now sign in.`);
      void qc.invalidateQueries({ queryKey: ['users'] });
      onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title="Add user" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="user-form" busy={busy}>Add user</Button></>}>
      <form id="user-form" onSubmit={submit}>
        <div className="field"><label htmlFor="u-name">Name</label><input id="u-name" className="input" required maxLength={200} value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} /></div>
        <div className="field"><label htmlFor="u-email">Email</label><input id="u-email" className="input" type="email" required maxLength={254} autoComplete="off" value={f.email} onChange={(e) => setF((x) => ({ ...x, email: e.target.value }))} /></div>
        <div className="field"><label htmlFor="u-pw">Temporary password</label><span className="hint" id="u-pw-h">At least 12 characters, not a common password, not the email. Give it to the person by a separate channel.</span>
          <input id="u-pw" className="input" type="text" required minLength={12} maxLength={1024} autoComplete="new-password" aria-describedby="u-pw-h" value={f.password} onChange={(e) => setF((x) => ({ ...x, password: e.target.value }))} /></div>
        <label className="check"><input type="checkbox" checked={f.must} onChange={(e) => setF((x) => ({ ...x, must: e.target.checked }))} /> Must choose a new password at first sign-in</label>
        <label className="check"><input type="checkbox" checked={f.mfa} onChange={(e) => setF((x) => ({ ...x, mfa: e.target.checked }))} /> Must set up two-step sign-in</label>
        <div style={{ marginTop: 12 }}>{roles.isPending ? <Loading /> : <RolePicker roles={roles.data?.data ?? []} value={picked} onChange={setPicked} disabled={canAny('user:update') ? null : 'Assigning roles needs the user:update permission.'} />}</div>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}

function ManageUser({ user, onClose }: { user: User; onClose: () => void }) {
  const qc = useQueryClient();
  const { me, canAny } = useSession();
  const roles = useRoles();
  const self = me?.id === user.id;
  const [name, setName] = useState(user.display_name);
  const [mfa, setMfa] = useState(user.mfa_required);
  const [picked, setPicked] = useState<string[]>(user.roles.filter((r) => r.scope_type === 'tenant').map((r) => r.role_id));
  const scoped = user.roles.filter((r) => r.scope_type !== 'tenant');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [pw, setPw] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'disable' | 'enable' | 'sessions' | 'mfa' | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['users'] });
  const rolesChanged = [...picked].sort().join() !== user.roles.filter((r) => r.scope_type === 'tenant').map((r) => r.role_id).sort().join();
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (name.trim() !== user.display_name || mfa !== user.mfa_required) await api.patch(`/users/${user.id}`, { display_name: name.trim(), mfa_required: mfa }, user.version);
      if (rolesChanged) await api.put(`/users/${user.id}/roles`, { roles: [...picked.map((id) => ({ role_id: id, scope_type: 'tenant' })), ...scoped.map((r) => ({ role_id: r.role_id, scope_type: r.scope_type, scope_id: r.scope_id }))] });
      toast('good', `${name} saved.`); refresh(); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const act = async (what: NonNullable<typeof confirm>) => {
    if (what === 'disable' || what === 'enable') await api.patch(`/users/${user.id}`, { status: what === 'disable' ? 'disabled' : 'active' }, user.version);
    if (what === 'sessions') await api.del(`/users/${user.id}/sessions`);
    if (what === 'mfa') await api.del(`/users/${user.id}/mfa`);
    toast('good', { disable: 'User disabled and signed out.', enable: 'User enabled.', sessions: 'Signed out everywhere.', mfa: 'Two-step sign-in removed; they set it up again at next sign-in.' }[what]);
    refresh(); if (what !== 'sessions') onClose();
  };
  const resetPw = async () => {
    if (!pw) return;
    try { await api.post(`/users/${user.id}/reset-password`, { password: pw }); toast('good', 'Password reset; they must change it at next sign-in.'); setPw(null); refresh(); }
    catch (x) { setErr(x); }
  };
  return (
    <Drawer open title={user.display_name} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="manage-form" busy={busy}>Save</Button></>}>
      <form id="manage-form" onSubmit={save}>
        <KV items={[['Email', user.email], ['Status', STATUS[user.status]?.label ?? user.status], ['Two-step sign-in', user.mfa_enabled ? 'On' : 'Off'], ['Last sign-in', dateTime(user.last_login_at)], ['Created', dateTime(user.created_at)]]} />
        <div className="field" style={{ marginTop: 12 }}><label htmlFor="m-name">Name</label><input id="m-name" className="input" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <label className="check"><input type="checkbox" checked={mfa} onChange={(e) => setMfa(e.target.checked)} /> Must use two-step sign-in</label>
        <div style={{ marginTop: 12 }}>{roles.isPending ? <Loading /> : <RolePicker roles={roles.data?.data ?? []} value={picked} onChange={setPicked} disabled={self ? 'You cannot change your own roles. Ask another administrator.' : null} />}</div>
        {scoped.length > 0 && <p className="muted">Also holds {scoped.map((r) => `${r.role_name} on one ${r.scope_type}`).join(', ')}; these are kept. Scoped roles are managed through the API for now.</p>}
        {err != null && <ErrorBox error={err} />}
      </form>
      <h3 className="drawer-h">Access</h3>
      <div className="btn-row">
        {canAny('user:reset_password') && !self && <Button size="sm" onClick={() => setPw(pw === null ? '' : null)} aria-expanded={pw !== null}>Reset password</Button>}
        {canAny('session:revoke') && <Button size="sm" onClick={() => setConfirm('sessions')}>Sign out everywhere</Button>}
        {user.mfa_enabled && <Button size="sm" onClick={() => setConfirm('mfa')}>Remove two-step sign-in</Button>}
        {user.status === 'disabled'
          ? <Button size="sm" onClick={() => setConfirm('enable')}>Enable user</Button>
          : <Button size="sm" kind="danger" reason={self ? 'You cannot disable your own account.' : null} onClick={() => setConfirm('disable')}>Disable user</Button>}
      </div>
      {pw !== null && (
        <div className="field" style={{ marginTop: 12 }}>
          <label htmlFor="m-pw">New temporary password</label><span className="hint" id="m-pw-h">They must change it at next sign-in; all their sessions end now.</span>
          <div className="btn-row"><input id="m-pw" className="input" type="text" minLength={12} autoComplete="new-password" aria-describedby="m-pw-h" value={pw} onChange={(e) => setPw(e.target.value)} />
            <Button size="sm" kind="primary" reason={pw.length < 12 ? 'At least 12 characters.' : null} onClick={() => void resetPw()}>Set password</Button></div>
        </div>
      )}
      <Confirm open={!!confirm} onClose={() => setConfirm(null)} danger={confirm === 'disable'}
        title={{ disable: `Disable ${user.display_name}?`, enable: `Enable ${user.display_name}?`, sessions: `Sign ${user.display_name} out everywhere?`, mfa: `Remove two-step sign-in for ${user.display_name}?`, '': '' }[confirm ?? '']}
        action={{ disable: 'Disable', enable: 'Enable', sessions: 'Sign out', mfa: 'Remove', '': '' }[confirm ?? '']}
        body={{ disable: 'They are signed out at once and cannot sign in until enabled. Their API keys keep working until revoked.', enable: 'They can sign in again with their password.', sessions: 'Every session ends; they sign in again.', mfa: 'Use this when they lost their phone. Their password still works.', '': '' }[confirm ?? '']}
        onConfirm={() => act(confirm!)} />
    </Drawer>
  );
}

// ---------------------------------------------------------------- roles
function Roles() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const roles = useRoles();
  const [edit, setEdit] = useState<Role | 'new' | null>(null);
  const [del, setDel] = useState<Role | null>(null);
  return (
    <Card title="Roles" body={false} tools={canAny('role:write') && <Button kind="primary" size="sm" onClick={() => setEdit('new')}>New role</Button>}>
      {roles.isPending ? <Loading /> : roles.isError ? <ErrorBox error={roles.error} /> : (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Roles table">
          <table className="t">
            <thead><tr><th>Role</th><th>Kind</th><th className="r">Permissions</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{roles.data.data.map((r) => (
              <tr key={r.id}>
                <td>{r.name}<div className="muted" style={{ fontSize: 12 }}>{r.description}</div></td>
                <td>{r.is_builtin ? <Badge level="neutral" label="Built-in" plain /> : 'Custom'}</td>
                <td className="r num">{r.permissions.length}</td>
                <td className="r nb">
                  <Button size="sm" onClick={() => setEdit(r)} aria-label={`${r.is_builtin || !canAny('role:write') ? 'View' : 'Edit'} ${r.name}`}>{r.is_builtin || !canAny('role:write') ? 'View' : 'Edit'}</Button>
                  {canAny('role:write') && !r.is_builtin && <> <Button size="sm" kind="ghost" onClick={() => setDel(r)} aria-label={`Delete role ${r.name}`}>Delete</Button></>}
                </td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <RoleEditor role={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      <Confirm open={!!del} title={`Delete role ${del?.name ?? ''}?`} action="Delete" danger body="A role still assigned to someone cannot be deleted; remove it from those users first." onClose={() => setDel(null)}
        onConfirm={async () => { await api.del(`/roles/${del!.id}`); void qc.invalidateQueries({ queryKey: ['roles'] }); toast('good', 'Role deleted.'); }} />
    </Card>
  );
}

function RoleEditor({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { canAny } = useSession();
  const perms = useQuery({ queryKey: ['permissions'], staleTime: Infinity, queryFn: () => api.get<Page<Perm>>('/permissions') });
  const readOnly = !!role?.is_builtin || !canAny('role:write');
  const [name, setName] = useState(role?.name ?? '');
  const [key, setKey] = useState('');
  const [desc, setDesc] = useState(role?.description ?? '');
  const [picked, setPicked] = useState<string[]>(role?.permissions ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const autoKey = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'r_$1').slice(0, 62) || 'role';
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (!role) await api.post('/roles', { key: key || autoKey(name), name: name.trim(), description: desc.trim() || null, permissions: picked });
      else await api.patch(`/roles/${role.id}`, { name: name.trim(), description: desc.trim() || null, permissions: picked }, role.version);
      toast('good', `Role ${name} saved.`); void qc.invalidateQueries({ queryKey: ['roles'] }); onClose();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title={role ? (readOnly ? role.name : `Edit ${role.name}`) : 'New role'} onClose={onClose}
      footer={readOnly ? <Button onClick={onClose}>Close</Button> : <><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="role-form" busy={busy} reason={picked.length ? null : 'Pick at least one permission.'}>Save</Button></>}>
      <form id="role-form" onSubmit={submit}>
        {role?.is_builtin && <p className="reason" style={{ marginTop: 0 }}>Built-in roles cannot be changed. Create a custom role to adjust them.</p>}
        <fieldset disabled={readOnly} className="plain">
          <div className="form-grid">
            <div className="field"><label htmlFor="r-n">Name</label><input id="r-n" className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></div>
            {!role && <div className="field"><label htmlFor="r-k">Key</label><input id="r-k" className="input mono" pattern="[a-z][a-z0-9_]{1,62}" placeholder={autoKey(name)} value={key} onChange={(e) => setKey(e.target.value)} /></div>}
            <div className="field span-all"><label htmlFor="r-d">Description <span className="muted">(optional)</span></label><input id="r-d" className="input" maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
          </div>
          <p className="muted" style={{ margin: '4px 0 8px' }}>{picked.length} permissions. You can only grant permissions you hold yourself.</p>
          {perms.isPending ? <Loading /> : perms.isError ? <ErrorBox error={perms.error} /> : <PermissionPicker all={perms.data.data} value={picked} onChange={setPicked} idPrefix="rp" />}
        </fieldset>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
