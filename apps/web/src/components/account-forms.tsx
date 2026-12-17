/** Password change and two-step sign-in set-up, used on My account and on the forced first-sign-in screens (FC-P9-003 §7). */
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api.ts';
import { groupSecret } from '../lib/admin.ts';
import { Button, ErrorBox } from './ui.tsx';
import { OneTimeSecret } from './admin.tsx';

export function ChangePassword({ onDone, submitLabel = 'Change password' }: { onDone: () => void | Promise<void>; submitLabel?: string }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const reason = next.length < 12 ? 'At least 12 characters.' : next !== again ? 'The two new passwords differ.' : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (reason) return;
    setBusy(true); setErr(null);
    try { await api.post('/auth/password', { current_password: cur, new_password: next }); setCur(''); setNext(''); setAgain(''); await onDone(); }
    catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} aria-label="Change password">
      <div className="field"><label htmlFor="pw-cur">Current password</label><input id="pw-cur" className="input" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} /></div>
      <div className="field"><label htmlFor="pw-new">New password</label><span className="hint" id="pw-new-h">At least 12 characters; a few unrelated words work well. Other sessions are signed out.</span>
        <input id="pw-new" className="input" type="password" autoComplete="new-password" required minLength={12} aria-describedby="pw-new-h" value={next} onChange={(e) => setNext(e.target.value)} /></div>
      <div className="field"><label htmlFor="pw-again">New password again</label><input id="pw-again" className="input" type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} /></div>
      {err != null && <ErrorBox error={err} />}
      <Button kind="primary" type="submit" busy={busy} reason={cur ? reason : 'Enter your current password.'}>{submitLabel}</Button>
    </form>
  );
}

/** Start → scan or type the secret → confirm a code → keep the recovery codes. */
export function TotpSetup({ onDone }: { onDone: () => void | Promise<void> }) {
  const [start, setStart] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const begin = async () => {
    setBusy(true); setErr(null);
    try { setStart(await api.post('/auth/mfa/totp')); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { setCodes((await api.post<{ recovery_codes: string[] }>('/auth/mfa/totp/confirm', { code })).recovery_codes); }
    catch (x) { setErr(x); } finally { setBusy(false); }
  };
  if (codes) return (
    <>
      <OneTimeSecret label="Recovery codes" value={codes.join('\n')}>
        <p className="muted" style={{ marginBottom: 0 }}>Each code signs you in once if you lose your phone. Print them or keep them in a password manager.</p>
      </OneTimeSecret>
      <Button kind="primary" onClick={() => void onDone()}>I have saved my codes</Button>
    </>
  );
  if (!start) return (
    <>
      <p style={{ marginTop: 0 }}>You need an authenticator app on your phone (for example Aegis, Google Authenticator, Microsoft Authenticator or 1Password).</p>
      {err != null && <ErrorBox error={err} />}
      <Button kind="primary" busy={busy} onClick={() => void begin()}>Set up two-step sign-in</Button>
    </>
  );
  return (
    <form onSubmit={confirm} aria-label="Confirm two-step sign-in">
      <ol className="steps-list">
        <li>In the app, add an account. On this phone you can <a href={start.otpauth_uri}>open it directly</a>; otherwise choose "enter a setup key" and type:
          <div className="secret-row" style={{ marginTop: 6 }}><code className="mono" tabIndex={0} aria-label="Setup key">{groupSecret(start.secret)}</code></div>
          <span className="muted" style={{ fontSize: 12.5 }}>Time-based, 6 digits, 30 seconds.</span></li>
        <li><label htmlFor="totp-code">Enter the 6-digit code the app shows</label>
          <input id="totp-code" className="input mono" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required style={{ width: 140, display: 'block', marginTop: 6 }} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></li>
      </ol>
      {err != null && <ErrorBox error={err} />}
      <Button kind="primary" type="submit" busy={busy} reason={code.length === 6 ? null : 'Enter the 6 digits.'}>Turn on</Button>
    </form>
  );
}

