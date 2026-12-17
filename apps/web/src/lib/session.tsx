/**
 * Session: who is signed in and what they may do (GET /auth/me). Actions the
 * user has no permission for are not rendered (D40); the API enforces them anyway.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, refresh, tokens, ApiError } from './api.ts';

export interface Me {
  type: 'user' | 'api_key';
  id: string;
  display_name: string;
  email?: string;
  mfa_enabled?: boolean;
  tenant: { id: string; slug: string; name: string };
  permissions: { permission: string; scope_type: string; scope_id?: string }[];
  restriction?: string | null;
  locale?: string;
  timezone?: string;
}

export type LoginResult = { status: 'authenticated' } | { status: 'mfa_required'; challenge_token: string };

interface SessionValue {
  state: 'loading' | 'signed_out' | 'signed_in';
  me: Me | null;
  can: (permission: string) => boolean;
  /** Has the permission anywhere (tenant-wide or for some scope). */
  canAny: (permission: string) => boolean;
  login: (email: string, password: string) => Promise<LoginResult>;
  verifyMfa: (challenge: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<SessionValue['state']>('loading');

  const reload = useCallback(async () => {
    try {
      if (!tokens.get() && !(await refresh())) { setMe(null); setState('signed_out'); return; }
      setMe(await api.get<Me>('/auth/me'));
      setState('signed_in');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setMe(null); setState('signed_out'); return; }
      throw e;
    }
  }, []);

  useEffect(() => { void reload().catch(() => setState('signed_out')); }, [reload]);
  // A token cleared after a failed refresh signs the user out everywhere in the app.
  useEffect(() => tokens.subscribe((t) => { if (!t) { setMe(null); setState('signed_out'); } }), []);
  // Refresh shortly before the access token expires so sockets and requests keep working.
  useEffect(() => {
    if (state !== 'signed_in') return;
    const t = tokens.get();
    const exp = t ? Number(JSON.parse(atob(t.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))).exp) * 1000 : 0;
    const wait = Math.max(10_000, exp - Date.now() - 60_000);
    const h = setTimeout(() => { void refresh(); }, wait);
    return () => clearTimeout(h);
  }, [state, me]);

  const value = useMemo<SessionValue>(() => {
    const tenantWide = new Set(me?.permissions.filter((p) => p.scope_type === 'tenant').map((p) => p.permission));
    const anywhere = new Set(me?.permissions.map((p) => p.permission));
    return {
      state, me,
      can: (p) => tenantWide.has(p),
      canAny: (p) => anywhere.has(p),
      async login(email, password) {
        const r = await api.post<{ status: string; access_token?: string; challenge_token?: string }>('/auth/login', { email, password });
        if (r.status === 'mfa_required') return { status: 'mfa_required', challenge_token: r.challenge_token! };
        tokens.set(r.access_token!);
        await reload();
        return { status: 'authenticated' };
      },
      async verifyMfa(challenge, code) {
        const r = await api.post<{ access_token: string }>('/auth/mfa/verify', { challenge_token: challenge, code });
        tokens.set(r.access_token);
        await reload();
      },
      async logout() {
        try { await api.post('/auth/logout'); } catch { /* already gone */ }
        tokens.set(null);
      },
      reload,
    };
  }, [state, me, reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
