/**
 * Small stand-ins for the key stores' REST APIs (FC-P10-014), for tests
 * without cloud accounts. Each checks what the real service checks that
 * FiberCore relies on: the sign-in, the bearer token, the key, the bound
 * context, and the key version. Ciphertexts are AES-GCM under the fake's own
 * key, so they are opaque to the client as real ones are.
 */
import { createServer } from 'node:http';
import { createCipheriv, createDecipheriv, createVerify, randomBytes } from 'node:crypto';

const SECRET = randomBytes(32);
const seal = (plain, aad) => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', SECRET, iv); c.setAAD(Buffer.from(aad)); const ct = Buffer.concat([c.update(plain), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]); };
const unseal = (blob, aad) => { const d = createDecipheriv('aes-256-gcm', SECRET, blob.subarray(0, 12)); d.setAAD(Buffer.from(aad)); d.setAuthTag(blob.subarray(12, 28)); return Buffer.concat([d.update(blob.subarray(28)), d.final()]); };
const tryUnseal = (blob, aad) => { try { return unseal(blob, aad); } catch { return null; } };

async function serve(handler) {
  const log = [];
  const s = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const u = new URL(req.url, 'http://x');
    log.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: req.headers, body });
    const send = (status, obj) => { res.writeHead(status, { 'content-type': typeof obj === 'string' ? 'text/plain' : 'application/json' }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
    try { await handler({ req, u, body, json: () => JSON.parse(body || '{}'), form: () => Object.fromEntries(new URLSearchParams(body)) }, send); } catch (e) { send(500, { error: { message: e.message } }); }
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}`;
  return { url, log, stop: () => new Promise((r) => s.close(r)) };
}

/** Google: OAuth token endpoint for service-account JWTs, the metadata server, and Cloud KMS. */
export async function fakeGcp({ publicKey, clientEmail, keyName }) {
  let failNext = 0;
  const f = await serve(async ({ req, u, json, form }, send) => {
    if (failNext > 0) { failNext--; return send(503, { error: { message: 'backend unavailable' } }); }
    if (u.pathname === '/token') {
      const { grant_type, assertion } = form();
      const [h, p, sig] = (assertion ?? '').split('.');
      const claims = JSON.parse(Buffer.from(p ?? '', 'base64url').toString() || '{}');
      const good = grant_type === 'urn:ietf:params:oauth:grant-type:jwt-bearer' && createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(sig ?? '', 'base64url'))
        && claims.iss === clientEmail && claims.scope === 'https://www.googleapis.com/auth/cloudkms' && claims.aud === `${f.url}/token` && claims.exp > Date.now() / 1000;
      return good ? send(200, { access_token: 'ya29.sa', token_type: 'Bearer', expires_in: 3600 }) : send(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
    }
    if (u.pathname === '/computeMetadata/v1/instance/service-accounts/default/token') {
      return req.headers['metadata-flavor'] === 'Google' ? send(200, { access_token: 'ya29.md', expires_in: 3600 }) : send(403, { error: 'missing Metadata-Flavor' });
    }
    const m = /^\/v1\/(.+):(encrypt|decrypt)$/.exec(u.pathname);
    if (!m) return send(404, { error: { message: 'not found' } });
    if (!['Bearer ya29.sa', 'Bearer ya29.md'].includes(req.headers.authorization)) return send(401, { error: { message: 'Request had invalid authentication credentials.' } });
    if (m[1] !== keyName) return send(404, { error: { message: `CryptoKey ${m[1]} not found.` } });
    const b = json(), aad = Buffer.from(b.additionalAuthenticatedData ?? '', 'base64').toString();
    if (m[2] === 'encrypt') return send(200, { name: `${keyName}/cryptoKeyVersions/1`, ciphertext: seal(Buffer.from(b.plaintext, 'base64'), aad).toString('base64') });
    const pt = tryUnseal(Buffer.from(b.ciphertext, 'base64'), aad);
    return pt ? send(200, { plaintext: pt.toString('base64') }) : send(400, { error: { message: 'Decryption failed: the ciphertext is invalid.' } });
  });
  return Object.assign(f, { failNext: (n) => { failNext = n; } });
}

/** Azure: Entra ID token endpoint, App Service managed identity, and Key Vault wrap/unwrap with key versions. */
export async function fakeAzure({ tenantId, clientId, clientSecret, federatedToken, identityHeader, keyName }) {
  const versions = ['v1aaaa'];
  const f = await serve(async ({ req, u, json, form }, send) => {
    if (u.pathname === `/${tenantId}/oauth2/v2.0/token`) {
      const b = form();
      const good = b.grant_type === 'client_credentials' && b.client_id === clientId && b.scope === 'https://vault.azure.net/.default'
        && (b.client_secret === clientSecret || (b.client_assertion_type === 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' && b.client_assertion === federatedToken));
      return good ? send(200, { access_token: 'aad.token', token_type: 'Bearer' }) : send(401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
    }
    if (u.pathname === '/msi/token') {
      return req.headers['x-identity-header'] === identityHeader && u.searchParams.get('resource') === 'https://vault.azure.net' ? send(200, { access_token: 'aad.token' }) : send(400, { error: 'bad identity header' });
    }
    const m = /^\/keys\/([\w-]+)(?:\/([\w-]+))?\/(wrapkey|unwrapkey)$/.exec(u.pathname);
    if (!m) return send(404, { error: { code: 'NotFound', message: 'not found' } });
    if (req.headers.authorization !== 'Bearer aad.token') return send(401, { error: { code: 'Unauthorized', message: 'AKV10000: Request is missing a Bearer or PoP token.' } });
    if (m[1] !== keyName || u.searchParams.get('api-version') !== '7.4') return send(404, { error: { code: 'KeyNotFound', message: `A key with (name/id) ${m[1]} was not found in this key vault.` } });
    const b = json();
    if (b.alg !== 'RSA-OAEP-256') return send(400, { error: { code: 'BadParameter', message: 'Unsupported algorithm' } });
    const version = m[2] ?? versions.at(-1);
    if (!versions.includes(version)) return send(404, { error: { code: 'KeyNotFound', message: 'version not found' } });
    const kid = `${f.url}/keys/${keyName}/${version}`;
    if (m[3] === 'wrapkey') return send(200, { kid, value: seal(Buffer.from(b.value, 'base64url'), version).toString('base64url') });
    const pt = tryUnseal(Buffer.from(b.value, 'base64url'), version);
    return pt ? send(200, { kid, value: pt.toString('base64url') }) : send(400, { error: { code: 'BadParameter', message: 'Unwrap failed.' } });
  });
  return Object.assign(f, { rotate: () => versions.push(`v${versions.length + 1}bbbb`) });
}

/** AWS: KMS Encrypt/Decrypt (the signature checked by `verify`), the container endpoint and IMDSv2. */
export async function fakeAws({ keyId, creds, verify }) {
  const asCreds = { AccessKeyId: creds.accessKeyId, SecretAccessKey: creds.secretAccessKey, Token: creds.sessionToken };
  const imds = (req) => req.headers['x-aws-ec2-metadata-token'] === 'imds-session';
  return serve(async ({ req, u, body, json }, send) => {
    if (u.pathname === '/creds') return req.headers.authorization === 'pod-identity-token' ? send(200, asCreds) : send(401, { message: 'bad token' });
    if (u.pathname === '/latest/api/token') return req.method === 'PUT' && req.headers['x-aws-ec2-metadata-token-ttl-seconds'] ? send(200, 'imds-session') : send(400, 'IMDSv2 needs PUT');
    if (u.pathname === '/latest/meta-data/iam/security-credentials/') return imds(req) ? send(200, 'fibercore-role\n') : send(401, '');
    if (u.pathname === '/latest/meta-data/iam/security-credentials/fibercore-role') return imds(req) ? send(200, asCreds) : send(401, '');
    if (!verify(req.headers, body)) return send(400, { __type: 'com.amazon.coral.service#InvalidSignatureException', message: 'The request signature we calculated does not match the signature you provided.' });
    const b = json();
    if (b.KeyId !== keyId) return send(400, { __type: 'NotFoundException', message: `Key '${b.KeyId}' does not exist` });
    const ctx = JSON.stringify(b.EncryptionContext ?? {});
    if (req.headers['x-amz-target'] === 'TrentService.Encrypt') return send(200, { KeyId: keyId, CiphertextBlob: seal(Buffer.from(b.Plaintext, 'base64'), ctx).toString('base64') });
    const pt = tryUnseal(Buffer.from(b.CiphertextBlob, 'base64'), ctx);
    return pt ? send(200, { KeyId: keyId, Plaintext: pt.toString('base64') }) : send(400, { __type: 'InvalidCiphertextException', message: 'the ciphertext or its encryption context does not match' });
  });
}
