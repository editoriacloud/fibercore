/**
 * API client. Same origin, /api/v1. The access token lives in memory only; the
 * refresh token is the server's HttpOnly cookie, sent back with the
 * X-Requested-With header the server requires for cookie refresh (P4 §4.2).
 * Errors are RFC 9457 problem details, surfaced as ApiError.
 */
import { t, tk } from './i18n.ts';

export const BASE = '/api/v1';

export interface Problem { type?: string; title?: string; status: number; code: string; detail?: string; request_id?: string; errors?: { path: string; message: string }[]; [k: string]: unknown }

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem: Problem;
  constructor(p: Problem) {
    super(p.detail ?? p.title ?? p.code);
    this.status = p.status;
    this.code = p.code;
    this.problem = p;
  }
}

export interface Page<T> { data: T[]; page: { has_more: boolean; next_cursor: string | null } }

type Listener = (token: string | null) => void;
let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
const listeners = new Set<Listener>();

export const tokens = {
  get: () => accessToken,
  set(t: string | null) { accessToken = t; for (const l of listeners) l(t); },
  subscribe(l: Listener) { listeners.add(l); return () => { listeners.delete(l); }; },
};

/** Exchanges the refresh cookie for a new access token; concurrent callers share one request. */
export function refresh(): Promise<string | null> {
  refreshing ??= (async () => {
    try {
      const r = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin', headers: { 'x-requested-with': 'fibercore' } });
      if (!r.ok) { tokens.set(null); return null; }
      const j = await r.json() as { access_token: string };
      tokens.set(j.access_token);
      return j.access_token;
    } catch { return null; } finally { setTimeout(() => { refreshing = null; }, 0); }
  })();
  return refreshing;
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export function qs(q?: Query): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export interface RequestOptions { query?: Query; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal; raw?: boolean }

async function request<T>(method: string, path: string, o: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', 'x-requested-with': 'fibercore', ...o.headers };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  let body: string | undefined;
  if (o.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(o.body); }
  let r: Response;
  try {
    r = await fetch(`${BASE}${path}${qs(o.query)}`, { method, headers, body, credentials: 'same-origin', signal: o.signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError({ status: 0, code: 'network_error', detail: 'The server could not be reached. Check your connection; the request will be retried.' });
  }
  if (r.status === 401 && !retried && !path.startsWith('/auth/')) {
    if (await refresh()) return request<T>(method, path, o, true);
  }
  if (!r.ok) {
    let p: Problem;
    try { p = await r.json() as Problem; } catch { p = { status: r.status, code: 'http_error', detail: `${r.status} ${r.statusText}` }; }
    if (r.status === 401 && !path.startsWith('/auth/')) tokens.set(null);
    throw new ApiError({ ...p, status: r.status, code: p.code ?? 'http_error' });
  }
  if (r.status === 204) return undefined as T;
  if (o.raw) return await r.text() as T;
  const ct = r.headers.get('content-type') ?? '';
  return (ct.includes('json') ? await r.json() : await r.text()) as T;
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
  text: (path: string, query?: Query) => request<string>('GET', path, { query, raw: true }),
  post: <T>(path: string, body?: unknown, query?: Query) => request<T>('POST', path, { body: body ?? null, query }),
  patch: <T>(path: string, body: unknown, version?: number) => request<T>('PATCH', path, { body, headers: version !== undefined ? { 'if-match': `"${version}"` } : {} }),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, { body }),
  del: <T>(path: string, query?: Query) => request<T>('DELETE', path, { query }),
  /** DELETE with a JSON body (used where the server asks for the password again). */
  delWith: <T>(path: string, body: unknown) => request<T>('DELETE', path, { body }),
};

/** Friendly text for a problem `code` (FC-P6-001 §8.4); the server's detail stays the specific part. */
const FRIENDLY: Record<string, string> = {
  network_error: tk('Cannot reach the server.'),
  unauthenticated: tk('Your session has ended. Sign in again.'),
  permission_denied: tk('You do not have permission to do this.'),
  not_found: tk('It no longer exists, or you cannot see it.'),
  validation_failed: tk('Some fields need attention.'),
  conflict: tk('This conflicts with the current state.'),
  version_mismatch: tk('Someone else changed this. Reload and try again.'),
  capability_not_supported: tk('The device cannot do this.'),
  rate_limited: tk('Too many attempts. Wait a moment and try again.'),
  duplicate_identifier: tk('That identifier is already in use.'),
};

export function describeError(e: unknown): { title: string; detail: string; requestId?: string } {
  if (e instanceof ApiError) {
    const fields = e.problem.errors?.map((x) => `${x.path.replace(/^\//, '') || 'request'}: ${x.message}`).join('; ');
    return { title: FRIENDLY[e.code] ? t(FRIENDLY[e.code]!) : e.problem.title ?? t('The request failed.'), detail: [e.problem.detail, fields].filter(Boolean).join(' '), requestId: e.problem.request_id };
  }
  return { title: t('Something went wrong.'), detail: e instanceof Error ? e.message : String(e) };
}
