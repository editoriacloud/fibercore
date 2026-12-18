/**
 * A minimal OpenID Connect provider for tests (FC-P10-011): discovery, JWKS,
 * an authorization endpoint that signs in whoever `next()` names without a
 * login form, a token endpoint that checks the client, the redirect URI and
 * PKCE, and userinfo. ID tokens are really signed (RS256 by default, or
 * ES256), so the relying party's verification is exercised for real.
 *
 * Plain JavaScript so the unit tests, the release check (verify/e2e.mjs) and
 * the browser check (apps/web/test/e2e.mjs) can all use it.
 */
import { createServer } from 'node:http';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

/**
 * @param {{ clientId: string, clientSecret?: string | null, port?: number, alg?: 'RS256' | 'ES256', authMethods?: string[] }} o
 */
export async function startIdp(o) {
  const alg = o.alg ?? 'RS256';
  let kid = 'k1';
  let pair = newPair();
  function newPair() { return alg === 'ES256' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 }); }
  const codes = new Map();
  const access = new Map();
  /** @type {Record<string, unknown>[]} */
  const queue = [];
  let fallback = null;
  const log = [];
  let issuer = '';

  const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
  function sign(claims, tamper) {
    const head = b64({ alg, kid, typ: 'JWT' });
    const body = b64(claims);
    const s = createSign('sha256').update(`${head}.${body}`);
    let sig = s.sign(alg === 'ES256' ? { key: pair.privateKey, dsaEncoding: 'ieee-p1363' } : pair.privateKey);
    if (tamper) { sig = Buffer.from(sig); sig[0] ^= 0xff; }
    return `${head}.${body}.${sig.toString('base64url')}`;
  }
  const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
  const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => r(s)); });

  const server = createServer(async (req, res) => {
    const u = new URL(req.url, issuer);
    log.push(`${req.method} ${u.pathname}`);
    if (u.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, userinfo_endpoint: `${issuer}/userinfo`,
        response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: [alg], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: o.authMethods ?? ['client_secret_basic', 'client_secret_post'] });
    }
    if (u.pathname === '/jwks') {
      const jwk = pair.publicKey.export({ format: 'jwk' });
      return json(res, 200, { keys: [{ ...jwk, kid, alg, use: 'sig' }] });
    }
    if (u.pathname === '/authorize') {
      const q = Object.fromEntries(u.searchParams);
      const id = queue.shift() ?? fallback;
      const back = new URL(q.redirect_uri);
      if (q.client_id !== o.clientId || q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !q.code_challenge || !q.state || !q.nonce) {
        return json(res, 400, { error: 'invalid_request', got: q });
      }
      if (!id || id.error) { back.searchParams.set('error', id?.error ?? 'access_denied'); back.searchParams.set('state', q.state); res.writeHead(302, { location: back.toString() }); return res.end(); }
      const code = randomBytes(16).toString('base64url');
      codes.set(code, { q, id });
      back.searchParams.set('code', code); back.searchParams.set('state', q.state);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      const f = Object.fromEntries(new URLSearchParams(await readBody(req)));
      let cid = f.client_id, secret = f.client_secret ?? null;
      const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '');
      if (basic) { const [a, b] = Buffer.from(basic[1], 'base64').toString().split(':'); cid = decodeURIComponent(a); secret = decodeURIComponent(b); }
      if (cid !== o.clientId || (o.clientSecret ?? null) !== secret) return json(res, 401, { error: 'invalid_client' });
      const c = codes.get(f.code);
      codes.delete(f.code);
      if (!c || f.grant_type !== 'authorization_code' || f.redirect_uri !== c.q.redirect_uri) return json(res, 400, { error: 'invalid_grant' });
      if (createHash('sha256').update(f.code_verifier ?? '').digest('base64url') !== c.q.code_challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      const now = Math.floor(Date.now() / 1000);
      const { error: _e, tamper, userinfoOnly = [], claims: over = {}, ...ident } = c.id;
      const all = { ...ident };
      const inToken = Object.fromEntries(Object.entries(all).filter(([k]) => !userinfoOnly.includes(k)));
      const at = randomBytes(16).toString('base64url');
      access.set(at, { sub: all.sub, ...all });
      return json(res, 200, { token_type: 'Bearer', access_token: at, expires_in: 300,
        id_token: sign({ iss: issuer, aud: o.clientId, iat: now, exp: now + 300, nonce: c.q.nonce, ...inToken, ...over }, tamper) });
    }
    if (u.pathname === '/userinfo') {
      const t = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      const v = t && access.get(t);
      return v ? json(res, 200, v) : json(res, 401, { error: 'invalid_token' });
    }
    json(res, 404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(o.port ?? 0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${server.address().port}`;
  return {
    issuer,
    log,
    /** The identity the next /authorize signs in: claims (sub, email, groups, amr …), or { error }. Extra: tamper, userinfoOnly, claims (overrides). */
    next(id) { queue.push(id); },
    /** Who signs in when nothing is queued (the browser check). */
    always(id) { fallback = id; },
    /** A new signing key with a new key id (the relying party must fetch the JWKS again). */
    rotate() { pair = newPair(); kid = `k${Number(kid.slice(1)) + 1}`; },
    stop: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
