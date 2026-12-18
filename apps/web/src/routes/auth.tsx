/** Sign-in (with TOTP step) and first-run setup (UC-07). Shown instead of the shell while signed out. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { Button, ErrorBox, Loading } from '../components/ui.tsx';

export function Frame({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <main className="auth" id="main">
      <div className="auth-card card">
        <div className="auth-brand"><span className="brand-mark" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round"><path d="M5 17c3-8 11-8 14 0M8 17c2-4.5 6-4.5 8 0" /></svg></span>FiberCore</div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
        {children}
      </div>
    </main>
  );
}

export function SignedOut() {
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => api.get<{ needs_setup: boolean }>('/setup'), staleTime: Infinity });
  if (setup.isPending) return <Frame title="FiberCore"><Loading /></Frame>;
  if (setup.data?.needs_setup) return <Setup onDone={() => void setup.refetch()} />;
  return <Login />;
}

/** What the server's single sign-on redirect means (D199); details are in the audit log. */
const SSO_ERRORS: Record<string, string> = {
  provider_unavailable: 'Single sign-on is not available right now. Try again, or sign in with your password.',
  provider_error: 'The identity provider could not complete the sign-in. Ask your administrator to check its settings.',
  access_denied: 'The sign-in was cancelled at the identity provider.',
  login_expired: 'The sign-in took too long or finished in another browser. Start again.',
  invalid_token: 'The answer from the identity provider could not be verified. Ask your administrator.',
  email_missing: 'The identity provider did not send your email address.',
  email_unverified: 'Your email address is not verified at the identity provider, so it cannot be linked to your FiberCore account.',
  email_conflict: 'Your email address belongs to another FiberCore account. Ask your administrator.',
  no_account: 'There is no FiberCore account for you yet. Ask your administrator.',
  no_role: 'Your groups at the identity provider do not give access to FiberCore. Ask your administrator.',
  account_disabled: 'Your FiberCore account is disabled.',
};

/** Reads (once) what the single sign-on redirect left in the address, and removes it from the address bar. */
function takeSsoResult(): { error: string | null; challenge: string | null } {
  const error = new URLSearchParams(location.search).get('sso_error');
  const challenge = /^#sso_mfa=([A-Za-z0-9_-]{20,100})$/.exec(location.hash)?.[1] ?? null;
  if (error || challenge) {
    const q = new URLSearchParams(location.search); q.delete('sso_error');
    history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}`);
  }
  return { error: error ? SSO_ERRORS[error] ?? 'Single sign-on failed. Try again.' : null, challenge };
}

const returnTo = () => encodeURIComponent(`${location.pathname}${location.search}`);

function Login() {
  const { login, verifyMfa } = useSession();
  const [sso] = useState(takeSsoResult);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(sso.challenge);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ssoErr, setSsoErr] = useState<string | null>(sso.error);
  const [ssoMode, setSsoMode] = useState(false);
  const providers = useQuery({ queryKey: ['sso-providers'], queryFn: () => api.get<{ data: { key: string; name: string; login_url: string }[] }>('/auth/sso/providers'), staleTime: 60_000 });
  useEffect(() => { if (err !== null) setSsoErr(null); }, [err]);

  const ssoByEmail = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const p = await api.post<{ login_url: string }>('/auth/sso/discover', { email: email.trim() });
      location.assign(`${p.login_url}&return_to=${returnTo()}`);
    } catch (x) { setErr(x); setBusy(false); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (challenge) await verifyMfa(challenge, code.trim());
      else { const r = await login(email.trim(), password); if (r.status === 'mfa_required') setChallenge(r.challenge_token); }
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };

  if (challenge) {
    return (
      <Frame title="Two-step verification" sub="Enter the 6-digit code from your authenticator app, or a recovery code.">
        <form onSubmit={submit}>
          <div className="field"><label htmlFor="code">Code</label>
            <input id="code" className="input" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus required maxLength={20} /></div>
          {err !== null && <ErrorBox error={err} />}
          <div className="auth-actions"><button type="button" className="btn ghost" onClick={() => { setChallenge(null); setCode(''); }}>Back</button><Button type="submit" kind="primary" busy={busy}>Verify</Button></div>
        </form>
      </Frame>
    );
  }
  if (ssoMode) {
    return (
      <Frame title="Single sign-on" sub="Enter your work email; you continue at your organisation's sign-in page.">
        <form onSubmit={ssoByEmail}>
          <div className="field"><label htmlFor="sso-email">Email</label>
            <input id="sso-email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></div>
          {err !== null && <ErrorBox error={err} />}
          <div className="auth-actions"><button type="button" className="btn ghost" onClick={() => { setSsoMode(false); setErr(null); }}>Back</button><Button type="submit" kind="primary" busy={busy}>Continue</Button></div>
        </form>
      </Frame>
    );
  }
  const buttons = providers.data?.data ?? [];
  return (
    <Frame title="Sign in">
      {ssoErr && <div className="errbox" role="alert"><strong>Single sign-on failed</strong><p>{ssoErr}</p></div>}
      {buttons.length > 0 && (
        <div className="sso-buttons">
          {buttons.map((p) => <a key={p.key} className="btn" href={`${p.login_url}?return_to=${returnTo()}`}>Sign in with {p.name}</a>)}
          <p className="muted sso-or">or with your password</p>
        </div>
      )}
      <form onSubmit={submit}>
        <div className="field"><label htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></div>
        <div className="field"><label htmlFor="password">Password</label>
          <input id="password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
        {err !== null && <ErrorBox error={err} />}
        <div className="auth-actions"><button type="button" className="btn ghost" onClick={() => { setSsoMode(true); setErr(null); }}>Use single sign-on</button><Button type="submit" kind="primary" busy={busy}>Sign in</Button></div>
      </form>
    </Frame>
  );
}

function Setup({ onDone }: { onDone: () => void }) {
  const { login } = useSession();
  const [f, setF] = useState({ token: '', tenant: '', slug: '', name: '', email: '', password: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const autoSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  const slug = slugTouched ? f.slug : autoSlug(f.tenant);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api.post('/setup', { setup_token: f.token.trim(), tenant: { slug, name: f.tenant.trim() }, admin: { email: f.email.trim(), display_name: f.name.trim(), password: f.password } });
      await login(f.email.trim(), f.password);
      onDone();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Frame title="Set up FiberCore" sub="Create your organisation and the first administrator. The setup token is printed in the server log at start-up (or run setup-token).">
      <form onSubmit={submit}>
        <div className="field"><label htmlFor="tok">Setup token</label>
          <input id="tok" className="input mono" value={f.token} onChange={set('token')} autoComplete="off" spellCheck={false} required autoFocus /></div>
        <div className="field"><label htmlFor="org">Organisation name</label>
          <input id="org" className="input" value={f.tenant} onChange={set('tenant')} required maxLength={200} /></div>
        <div className="field"><label htmlFor="slug">Short name</label>
          <span className="hint" id="slug-h">Lowercase letters, digits and hyphens; used in URLs and logs.</span>
          <input id="slug" className="input mono" aria-describedby="slug-h" value={slug} onChange={(e) => { setSlugTouched(true); setF((x) => ({ ...x, slug: e.target.value })); }} required pattern="[a-z0-9][a-z0-9\-]{1,62}" /></div>
        <div className="field"><label htmlFor="nm">Your name</label>
          <input id="nm" className="input" value={f.name} onChange={set('name')} autoComplete="name" required maxLength={200} /></div>
        <div className="field"><label htmlFor="em">Your email</label>
          <input id="em" className="input" type="email" value={f.email} onChange={set('email')} autoComplete="username" required /></div>
        <div className="field"><label htmlFor="pw">Password</label>
          <span className="hint" id="pw-h">At least 12 characters. A passphrase of several words works well.</span>
          <input id="pw" className="input" type="password" aria-describedby="pw-h" value={f.password} onChange={set('password')} autoComplete="new-password" required minLength={12} /></div>
        {err !== null && <ErrorBox error={err} />}
        <div className="auth-actions"><Button type="submit" kind="primary" busy={busy}>Create and sign in</Button></div>
      </form>
    </Frame>
  );
}
