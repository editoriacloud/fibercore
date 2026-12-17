/** My account (FC-P9-003 §7): password, two-step sign-in and signed-in sessions, for every user whatever their role. */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Page } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { ago, dateTime } from '../lib/format.ts';
import { Badge, Button, Card, Confirm, ErrorBox, KV, Loading, PageHead, toast } from '../components/ui.tsx';
import { ChangePassword, TotpSetup } from '../components/account-forms.tsx';
import { device } from '../lib/admin.ts';
import { LOCALES, locale, t } from '../lib/i18n.ts';

interface Session { id: string; created_at: string; last_seen_at: string; ip: string | null; user_agent: string | null; mfa_verified: boolean; current: boolean }

export function Account() {
  const { me, reload } = useSession();
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['my-sessions'], queryFn: () => api.get<Page<Session>>('/auth/sessions') });
  const [setup, setSetup] = useState(false);
  const [off, setOff] = useState(false);
  const [pw, setPw] = useState('');
  const [end, setEnd] = useState<Session | 'others' | null>(null);
  if (!me) return <Loading />;
  const others = sessions.data?.data.filter((s) => !s.current) ?? [];
  return (
    <>
      <PageHead title="My account" sub={me.email} />
      <div className="grid g-2" style={{ marginBottom: 16, alignItems: 'start' }}>
        <Card title="Profile">
          <KV items={[['Name', me.display_name], ['Email', me.email], ['Organisation', me.tenant.name], ['Two-step sign-in', me.mfa_enabled ? 'On' : 'Off']]} />
          <p className="muted" style={{ marginBottom: 0 }}>An administrator changes your name, email and roles.</p>
        </Card>
        <Language />
        <Card title="Password"><ChangePassword onDone={() => { toast('good', 'Password changed. Your other sessions were signed out.'); void qc.invalidateQueries({ queryKey: ['my-sessions'] }); }} /></Card>
      </div>
      <Card title="Two-step sign-in" tools={me.mfa_enabled ? <Badge level="good" label="On" /> : <Badge level="warning" label="Off" />}>
        {me.mfa_enabled ? (off ? (
          <form onSubmit={async (e) => { e.preventDefault(); try { await api.delWith('/auth/mfa/totp', { password: pw }); setOff(false); setPw(''); toast('good', 'Two-step sign-in turned off.'); await reload(); } catch (x) { toast('critical', (x as Error).message); } }}>
            <div className="field"><label htmlFor="mfa-pw">Your password, to confirm</label><input id="mfa-pw" className="input" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} style={{ maxWidth: 320 }} /></div>
            <div className="btn-row"><Button onClick={() => setOff(false)}>Cancel</Button><Button kind="danger" type="submit">Turn off</Button></div>
          </form>
        ) : (
          <><p style={{ marginTop: 0 }}>Sign-in asks for a code from your authenticator app after your password.</p>
            <Button onClick={() => setOff(true)}>Turn off…</Button></>
        )) : setup ? <TotpSetup onDone={async () => { setSetup(false); toast('good', 'Two-step sign-in is on.'); await reload(); }} /> : (
          <><p style={{ marginTop: 0 }}>Protect your account with a code from your phone, so a stolen password is not enough to sign in.</p>
            <Button kind="primary" onClick={() => setSetup(true)}>Set up</Button></>
        )}
      </Card>
      <div style={{ marginTop: 16 }}>
        <Card title="Where you are signed in" body={false} tools={others.length > 0 && <Button size="sm" onClick={() => setEnd('others')}>Sign out all others</Button>}>
          {sessions.isPending ? <Loading /> : sessions.isError ? <ErrorBox error={sessions.error} /> : (
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Sessions table">
              <table className="t">
                <thead><tr><th>Device</th><th>From</th><th>Signed in</th><th>Last active</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>{sessions.data.data.map((s) => (
                  <tr key={s.id}>
                    <td>{device(s.user_agent)}{s.current && <> <Badge level="good" label="This browser" plain /></>}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{s.ip ?? '—'}</td>
                    <td>{dateTime(s.created_at)}</td><td>{ago(s.last_seen_at)}</td>
                    <td className="r">{!s.current && <Button size="sm" kind="ghost" onClick={() => setEnd(s)} aria-label={`Sign out ${device(s.user_agent)} from ${s.ip ?? 'unknown address'}`}>Sign out</Button>}</td>
                  </tr>))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      <Confirm open={!!end} title={end === 'others' ? `Sign out ${others.length} other sessions?` : 'Sign out this session?'} action="Sign out" onClose={() => setEnd(null)}
        body="Use this if you signed in on a shared computer or think someone else has your password (then change it too)."
        onConfirm={async () => { for (const s of end === 'others' ? others : [end as Session]) await api.del(`/auth/sessions/${s.id}`); void qc.invalidateQueries({ queryKey: ['my-sessions'] }); toast('good', 'Signed out.'); }} />
    </>
  );
}

/** Language for this user, saved on the server so it follows them to every device (D135). */
function Language() {
  const { me, reload } = useSession();
  const [busy, setBusy] = useState(false);
  const browser = !me?.locale;
  const choose = async (code: string) => {
    setBusy(true);
    try {
      await api.patch('/auth/me', { locale: code || null });
      if (code) localStorage.setItem('fc.locale', code); else localStorage.removeItem('fc.locale');
      await reload();
    } catch (x) { toast('critical', (x as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title={t('Language')}>
      <div className="field" style={{ marginBottom: 0 }}>
        <label htmlFor="acc-lang">{t('Language of the interface')}</label>
        <select id="acc-lang" className="input" style={{ maxWidth: 320 }} disabled={busy} value={browser ? '' : locale()} onChange={(e) => void choose(e.target.value)}>
          <option value="">{t('Same as this browser')}</option>
          {LOCALES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}
        </select>
        <span className="hint">{t('Saved to your account. Pages not yet translated stay in English.')}</span>
      </div>
    </Card>
  );
}
