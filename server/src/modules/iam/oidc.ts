/**
 * OpenID Connect relying party (FC-P10-011 §3, D194–D195): discovery, JWKS,
 * the code exchange and ID-token verification, on node:crypto alone.
 *
 * Only what a confidential web client needs: the authorization-code flow
 * with PKCE (S256). Tokens signed with RS/PS/ES 256–512 or EdDSA are
 * accepted; `none` and HMAC algorithms never are (an HMAC "key" would be the
 * client secret, which is not a proof of the provider's identity).
 */
import { createHash, createPublicKey, verify as verifySig, constants, type KeyObject, type JsonWebKey } from 'node:crypto';

/** A failure with a short code the sign-in page can show (never the details, which go to the audit log). */
export class SsoError extends Error {
  readonly code: SsoErrorCode;
  constructor(code: SsoErrorCode, message: string) { super(message); this.name = 'SsoError'; this.code = code; }
}
export type SsoErrorCode =
  | 'provider_unavailable' | 'provider_error' | 'access_denied' | 'login_expired' | 'invalid_token'
  | 'email_missing' | 'email_unverified' | 'email_conflict' | 'no_account' | 'no_role' | 'account_disabled';

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
  code_challenge_methods_supported?: string[];
}
export type Claims = Record<string, unknown> & { iss: string; sub: string; aud: string | string[]; exp: number; iat: number; nonce?: string; azp?: string };

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/** https, or http to a loopback host (a development IdP). No credentials or fragment in the URL. */
export function assertProviderUrl(raw: string, what = 'issuer'): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new SsoError('provider_error', `The ${what} is not a URL: ${raw}`); }
  if (u.username || u.password || u.hash) throw new SsoError('provider_error', `The ${what} must not contain credentials or a fragment.`);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.test(u.hostname))) throw new SsoError('provider_error', `The ${what} must use https:// (http:// only for localhost): ${raw}`);
  return u;
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

const ALGS: Record<string, { kty: string; hash: string | null; crv?: string; pss?: boolean }> = {
  RS256: { kty: 'RSA', hash: 'sha256' }, RS384: { kty: 'RSA', hash: 'sha384' }, RS512: { kty: 'RSA', hash: 'sha512' },
  PS256: { kty: 'RSA', hash: 'sha256', pss: true }, PS384: { kty: 'RSA', hash: 'sha384', pss: true }, PS512: { kty: 'RSA', hash: 'sha512', pss: true },
  ES256: { kty: 'EC', hash: 'sha256', crv: 'P-256' }, ES384: { kty: 'EC', hash: 'sha384', crv: 'P-384' }, ES512: { kty: 'EC', hash: 'sha512', crv: 'P-521' },
  EdDSA: { kty: 'OKP', hash: null },
};
export const SUPPORTED_ALGS = Object.keys(ALGS);

const b64json = (s: string): Record<string, unknown> => {
  try { const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown; if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* below */ }
  throw new SsoError('invalid_token', 'The ID token is not a well-formed JWT.');
};

/** PKCE (RFC 7636): the S256 challenge of a verifier. */
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

/** Some IdPs report multi-factor sign-in in `amr` (RFC 8176): "mfa", or two methods or more. */
export function amrIsMultiFactor(amr: unknown): boolean {
  if (!Array.isArray(amr)) return false;
  const m = new Set(amr.filter((x): x is string => typeof x === 'string'));
  return m.has('mfa') || m.size >= 2;
}

/** A claim by dotted path (Keycloak puts roles in realm_access.roles); strings or an array of strings. */
export function claimList(claims: Record<string, unknown>, path: string): string[] {
  let v: unknown = claims;
  for (const k of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  if (typeof v === 'string') return [v];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

interface Cached<T> { value: T; at: number }

export class OidcClient {
  private readonly discoveries = new Map<string, Cached<Discovery>>();
  private readonly jwks = new Map<string, Cached<JsonWebKey[]>>();
  private readonly forced = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly skewS: number;
  private readonly timeoutMs: number;

  constructor(o: { ttlMs?: number; skewS?: number; timeoutMs?: number } = {}) {
    this.ttlMs = o.ttlMs ?? 10 * 60_000; this.skewS = o.skewS ?? 120; this.timeoutMs = o.timeoutMs ?? 10_000;
  }

  private async fetchJson(url: string, init: RequestInit = {}, what: string): Promise<Record<string, unknown>> {
    assertProviderUrl(url, what);
    let res: Response;
    try { res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch (e) { throw new SsoError('provider_unavailable', `${what}: ${(e as Error).message}`); }
    const text = await res.text();
    if (text.length > 512 * 1024) throw new SsoError('provider_error', `${what}: response too large`);
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new SsoError('provider_error', `${what}: HTTP ${res.status}, not JSON`); }
    if (!res.ok) {
      const b = body as { error?: string; error_description?: string };
      throw new SsoError('provider_error', `${what}: HTTP ${res.status} ${b?.error ?? ''} ${b?.error_description ?? ''}`.trim());
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SsoError('provider_error', `${what}: not a JSON object`);
    return body as Record<string, unknown>;
  }

  /** The provider's metadata; its `issuer` must be the configured one (OIDC Discovery §4.3). */
  async discover(issuer: string, fresh = false): Promise<Discovery> {
    const key = trimSlash(issuer);
    const hit = this.discoveries.get(key);
    if (hit && !fresh && Date.now() - hit.at < this.ttlMs) return hit.value;
    const d = await this.fetchJson(`${key}/.well-known/openid-configuration`, {}, 'discovery') as unknown as Discovery;
    if (typeof d.issuer !== 'string' || trimSlash(d.issuer) !== key) throw new SsoError('provider_error', `The provider calls itself ${String(d.issuer)}, not ${issuer}.`);
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
      if (typeof d[k] !== 'string') throw new SsoError('provider_error', `discovery: ${k} is missing`);
      assertProviderUrl(d[k], k);
    }
    if (d.code_challenge_methods_supported && !d.code_challenge_methods_supported.includes('S256')) throw new SsoError('provider_error', 'The provider does not support PKCE with S256.');
    this.discoveries.set(key, { value: d, at: Date.now() });
    return d;
  }

  /** cached: within the TTL; unknown-kid: refetch at most once a minute (forged tokens cannot make it hammer the provider); now: always. */
  private async keys(d: Discovery, mode: 'cached' | 'unknown-kid' | 'now'): Promise<JsonWebKey[]> {
    const hit = this.jwks.get(d.jwks_uri);
    if (hit && mode === 'cached' && Date.now() - hit.at < this.ttlMs) return hit.value;
    if (hit && mode === 'unknown-kid' && Date.now() - (this.forced.get(d.jwks_uri) ?? 0) < 60_000) return hit.value;
    if (mode === 'unknown-kid') this.forced.set(d.jwks_uri, Date.now());
    const set = await this.fetchJson(d.jwks_uri, {}, 'jwks');
    if (!Array.isArray(set.keys)) throw new SsoError('provider_error', 'jwks: no keys');
    const keys = (set.keys as JsonWebKey[]).filter((k) => k && typeof k === 'object' && k.use !== 'enc');
    this.jwks.set(d.jwks_uri, { value: keys, at: Date.now() });
    return keys;
  }

  /** For the administrator's "Test" button: fresh discovery and signing keys. */
  async check(issuer: string): Promise<{ issuer: string; authorization_endpoint: string; token_endpoint: string; userinfo_endpoint: string | null; signing_keys: number }> {
    const d = await this.discover(issuer, true);
    const keys = (await this.keys(d, 'now')).filter((k) => typeof k.kty === 'string' && ['RSA', 'EC', 'OKP'].includes(k.kty));
    if (!keys.length) throw new SsoError('provider_error', 'jwks: no signing keys FiberCore can use (RSA, EC or OKP).');
    return { issuer: d.issuer, authorization_endpoint: d.authorization_endpoint, token_endpoint: d.token_endpoint, userinfo_endpoint: d.userinfo_endpoint ?? null, signing_keys: keys.length };
  }

  /** Exchange the authorization code (client_secret_basic, or _post when that is all the provider takes). */
  async exchange(d: Discovery, o: { clientId: string; clientSecret: string | null; code: string; redirectUri: string; verifier: string }): Promise<{ id_token: string; access_token?: string }> {
    const form = new URLSearchParams({ grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri, code_verifier: o.verifier });
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    const methods = d.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
    if (!o.clientSecret) form.set('client_id', o.clientId);
    else if (!methods.includes('client_secret_basic') && methods.includes('client_secret_post')) { form.set('client_id', o.clientId); form.set('client_secret', o.clientSecret); }
    else headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}`;
    const t = await this.fetchJson(d.token_endpoint, { method: 'POST', headers, body: form.toString() }, 'token');
    if (typeof t.id_token !== 'string') throw new SsoError('provider_error', 'token: no id_token (is the "openid" scope requested?)');
    return { id_token: t.id_token, ...(typeof t.access_token === 'string' ? { access_token: t.access_token } : {}) };
  }

  async userinfo(d: Discovery, accessToken: string): Promise<Record<string, unknown>> {
    if (!d.userinfo_endpoint) return {};
    return this.fetchJson(d.userinfo_endpoint, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } }, 'userinfo');
  }

  /** OIDC Core §3.1.3.7: signature, iss, aud, azp, exp, iat, nonce. */
  async verifyIdToken(d: Discovery, token: string, o: { clientId: string; nonce: string; now?: number }): Promise<Claims> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new SsoError('invalid_token', 'The ID token is not a JWS compact token.');
    const header = b64json(parts[0]!);
    const alg = String(header.alg);
    const spec = ALGS[alg];
    if (!spec) throw new SsoError('invalid_token', `ID token algorithm ${alg} is not accepted.`);
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    const sig = Buffer.from(parts[2]!, 'base64url');
    const kid = typeof header.kid === 'string' ? header.kid : null;
    const pick = (keys: JsonWebKey[]) => keys.filter((k) => k.kty === spec.kty && (!kid || k.kid === kid) && (!k.alg || k.alg === alg) && (!spec.crv || k.crv === spec.crv));
    let candidates = pick(await this.keys(d, 'cached'));
    if (!candidates.length) candidates = pick(await this.keys(d, 'unknown-kid')); // the provider rotated its keys
    if (!candidates.length) throw new SsoError('invalid_token', `No signing key${kid ? ` ${kid}` : ''} for ${alg} at the provider.`);
    const ok = candidates.some((jwk) => {
      let key: KeyObject;
      try { key = createPublicKey({ key: jwk, format: 'jwk' }); } catch { return false; }
      return verifySig(spec.hash, signed, spec.pss ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
        : spec.kty === 'EC' ? { key, dsaEncoding: 'ieee-p1363' } : key, sig);
    });
    if (!ok) throw new SsoError('invalid_token', 'The ID token signature does not verify.');

    const c = b64json(parts[1]!) as Claims;
    const now = o.now ?? Math.floor(Date.now() / 1000);
    if (c.iss !== d.issuer) throw new SsoError('invalid_token', `ID token issuer ${String(c.iss)} is not ${d.issuer}.`);
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!aud.includes(o.clientId)) throw new SsoError('invalid_token', 'The ID token is not for this client.');
    if (aud.length > 1 && c.azp !== undefined && c.azp !== o.clientId) throw new SsoError('invalid_token', 'The ID token was issued to another party (azp).');
    if (typeof c.exp !== 'number' || c.exp + this.skewS < now) throw new SsoError('invalid_token', 'The ID token has expired.');
    if (typeof c.iat !== 'number' || c.iat - this.skewS > now) throw new SsoError('invalid_token', 'The ID token was issued in the future (check the clocks).');
    if (typeof c.nbf === 'number' && c.nbf - this.skewS > now) throw new SsoError('invalid_token', 'The ID token is not valid yet.');
    if (c.nonce !== o.nonce) throw new SsoError('invalid_token', 'The ID token nonce does not match this sign-in.');
    if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) throw new SsoError('invalid_token', 'The ID token has no usable subject.');
    return c;
  }
}
