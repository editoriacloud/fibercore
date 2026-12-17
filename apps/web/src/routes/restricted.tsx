/** Shown instead of the app while a session is restricted (D21): a password chosen by an administrator must be changed, or two-step sign-in must be set up. */
import { refresh } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { Frame } from './auth.tsx';
import { ChangePassword, TotpSetup } from '../components/account-forms.tsx';

export function Restricted({ kind }: { kind: string }) {
  const { reload, logout } = useSession();
  // The restriction travels in the access token, so take a fresh one before reloading the session.
  const done = async () => { await refresh(); await reload(); };
  return (
    <Frame title={kind === 'password_change' ? 'Choose your own password' : 'Set up two-step sign-in'}
      sub={kind === 'password_change' ? 'Your password was set by an administrator. Choose one only you know to continue.' : 'Your organisation requires a code from your phone at sign-in.'}>
      {kind === 'password_change' ? <ChangePassword submitLabel="Save and continue" onDone={done} /> : <TotpSetup onDone={done} />}
      <p style={{ marginBottom: 0 }}><button type="button" className="linkish" onClick={() => void logout()}>Sign out</button></p>
    </Frame>
  );
}
