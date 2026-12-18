/** Shared HTTP helpers for the IAM routes. */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Problem } from '../../platform/errors.ts';
import type { Limiter } from '../../platform/ratelimit.ts';
import type { ClientMeta, Tokens } from './auth.ts';

export const UUID = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' } as const;
export const idParams = (name = 'id') => ({ type: 'object', required: [name], properties: { [name]: UUID } }) as const;

export const meta = (req: FastifyRequest): ClientMeta => ({ requestId: String(req.id), ip: req.ip ?? null, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 500) : null });

/** The SPA marks its calls; it then gets the refresh token as an HttpOnly cookie (P4 §4.2). */
export const isBrowser = (req: FastifyRequest) => req.headers['x-requested-with'] === 'fibercore';

export const COOKIE = 'fc_refresh';
export function readCookie(req: FastifyRequest, name: string): string | null {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of h.split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return decodeURIComponent(v.join('=')); }
  return null;
}

export function sendTokens(req: FastifyRequest, reply: FastifyReply, t: Tokens, secure: boolean, maxAgeS: number) {
  const { session_id: _sid, ...body } = t;
  if (!isBrowser(req)) return body;
  setRefreshCookie(reply, t.refresh_token, secure, maxAgeS);
  const { refresh_token: _r, ...rest } = body;
  return rest;
}

/** The browser's refresh token: only sent to /api/v1/auth, never readable by scripts. */
export function setRefreshCookie(reply: FastifyReply, token: string, secure: boolean, maxAgeS: number) {
  appendCookie(reply, `${COOKIE}=${encodeURIComponent(token)}; Path=/api/v1/auth; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secure ? '; Secure' : ''}`);
}

/** Adds a Set-Cookie header without replacing earlier ones. */
export function appendCookie(reply: FastifyReply, cookie: string) {
  const cur = reply.getHeader('set-cookie');
  reply.header('set-cookie', cur === undefined ? cookie : [...(Array.isArray(cur) ? cur : [String(cur)]), cookie]);
}

export function clearCookie(reply: FastifyReply, secure: boolean) {
  reply.header('set-cookie', `${COOKIE}=; Path=/api/v1/auth; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
}

export async function limit(rl: Limiter, key: string, reply: FastifyReply) {
  const wait = await rl.hit(key);
  if (wait !== null) { reply.header('retry-after', String(wait)); throw new Problem('rate_limited', `Too many attempts. Try again in ${wait} s.`, { retry_after: wait }); }
}

/** Optimistic concurrency (P4 §8): If-Match: W/"<version>". */
export function ifMatch(req: FastifyRequest): number | null {
  const h = req.headers['if-match'];
  if (typeof h !== 'string') return null;
  const m = /^(?:W\/)?"(\d+)"$/.exec(h.trim());
  if (!m) throw new Problem('validation_failed', 'If-Match must look like W/"3".');
  return Number(m[1]);
}
export const etag = (version: number) => `W/"${version}"`;
