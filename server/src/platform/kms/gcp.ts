/**
 * Google Cloud KMS: POST /v1/<key>:encrypt|decrypt. FC_KMS_KEY is the key's
 * resource name, projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>.
 * Credentials: a service-account key file (GOOGLE_APPLICATION_CREDENTIALS),
 * else the metadata server (GKE Workload Identity, Compute Engine, Cloud
 * Run). Every call carries additional authenticated data that binds the
 * ciphertext to this use.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { b64url, endpointProblem, form, KmsError, ok, request, type KeyWrapper, type Read } from './http.ts';

const SCOPE = 'https://www.googleapis.com/auth/cloudkms';
export const AAD = Buffer.from('fibercore master key').toString('base64');

export interface GcpSettings { key: string; endpoint: string; keyFile: string | null; metadataHost: string; credentials: string }

export function parseGcp(r: Read, key: string, problems: string[]): GcpSettings {
  if (!/^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+$/.test(key)) problems.push('FC_KMS_KEY for gcp-kms is the key\'s resource name: projects/<project>/locations/<location>/keyRings/<ring>/cryptoKeys/<key> (no version).');
  const endpoint = (r.str('FC_KMS_ENDPOINT') ?? 'https://cloudkms.googleapis.com').replace(/\/+$/, '');
  const p = endpointProblem('FC_KMS_ENDPOINT', endpoint); if (p) problems.push(p);
  const keyFile = r.str('GOOGLE_APPLICATION_CREDENTIALS');
  if (keyFile) {
    try {
      const j = JSON.parse(readFileSync(keyFile, 'utf8'));
      if (j.type !== 'service_account') problems.push(`GOOGLE_APPLICATION_CREDENTIALS (${keyFile}) is a "${j.type}" file; FiberCore reads service-account keys. On GKE, use Workload Identity (the metadata server) instead.`);
    } catch { problems.push(`GOOGLE_APPLICATION_CREDENTIALS points to ${keyFile}, which is not a readable JSON key file.`); }
  }
  return { key, endpoint, keyFile, metadataHost: r.str('GCE_METADATA_HOST') ?? 'metadata.google.internal', credentials: keyFile ? 'service-account key' : 'metadata server' };
}

async function accessToken(s: GcpSettings): Promise<string> {
  if (s.keyFile) {
    const sa = JSON.parse(readFileSync(s.keyFile, 'utf8')) as { client_email: string; private_key: string; token_uri?: string };
    const aud = sa.token_uri ?? 'https://oauth2.googleapis.com/token';
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64url(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))}.${b64url(Buffer.from(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud, iat: now, exp: now + 600 })))}`;
    const assertion = `${body}.${b64url(createSign('RSA-SHA256').update(body).sign(sa.private_key))}`;
    const what = `Google sign-in as ${sa.client_email}`;
    const t = ok(await request(aud, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), what }), what);
    if (!t?.access_token) throw new KmsError(`${what}: no access_token in the answer.`, false);
    return t.access_token;
  }
  const what = 'Google metadata server';
  const t = ok(await request(`http://${s.metadataHost}/computeMetadata/v1/instance/service-accounts/default/token?scopes=${encodeURIComponent(SCOPE)}`, { method: 'GET', headers: { 'metadata-flavor': 'Google' }, what, timeoutMs: 3000 }), what);
  if (!t?.access_token) throw new KmsError(`${what}: no access_token in the answer.`, false);
  return t.access_token;
}

export function gcpKms(s: GcpSettings): KeyWrapper {
  const call = async (op: 'encrypt' | 'decrypt', payload: object) => {
    const what = `Google Cloud KMS ${op} with ${s.key}`;
    return ok(await request(`${s.endpoint}/v1/${s.key}:${op}`, { headers: { 'content-type': 'application/json', authorization: `Bearer ${await accessToken(s)}` }, body: JSON.stringify(payload), what }), what);
  };
  return {
    async wrap(key) {
      const r = await call('encrypt', { plaintext: key.toString('base64'), additionalAuthenticatedData: AAD });
      if (typeof r?.ciphertext !== 'string') throw new KmsError('Google Cloud KMS encrypt: no ciphertext in the answer.', false);
      return r.ciphertext;
    },
    async unwrap(wrapped) {
      const r = await call('decrypt', { ciphertext: wrapped, additionalAuthenticatedData: AAD });
      if (typeof r?.plaintext !== 'string') throw new KmsError('Google Cloud KMS decrypt: no plaintext in the answer.', false);
      return Buffer.from(r.plaintext, 'base64');
    },
  };
}
