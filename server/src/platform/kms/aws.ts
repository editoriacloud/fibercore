/**
 * AWS KMS: TrentService.Encrypt / Decrypt (JSON 1.1), signed with
 * Signature Version 4. FC_KMS_KEY is a key ARN, key id or alias
 * (alias/fibercore). The region comes from AWS_REGION, AWS_DEFAULT_REGION
 * or the ARN. Credentials, in the order the AWS SDKs use: AWS_ACCESS_KEY_ID
 * and AWS_SECRET_ACCESS_KEY (and AWS_SESSION_TOKEN); a web identity token
 * (EKS IRSA: AWS_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE); the container
 * endpoint (ECS, EKS Pod Identity); EC2 instance metadata (IMDSv2).
 *
 * Every call carries the encryption context {"fibercore": "master-key"}: it
 * binds the ciphertext to this use and shows in CloudTrail.
 */
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { endpointProblem, KmsError, ok, request, type KeyWrapper, type Read } from './http.ts';

export const ENCRYPTION_CONTEXT = { fibercore: 'master-key' } as const;

export interface AwsCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

interface Env { [k: string]: string | null }
export interface AwsSettings { key: string; region: string; endpoint: string; stsEndpoint: string; env: Env; credentials: string }

const ENV_NAMES = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_ROLE_ARN', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_SESSION_NAME',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_AUTHORIZATION_TOKEN', 'AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE',
  'AWS_EC2_METADATA_DISABLED', 'AWS_EC2_METADATA_SERVICE_ENDPOINT'];

export function parseAws(r: Read, key: string, problems: string[]): AwsSettings {
  const fromArn = /^arn:aws[\w-]*:kms:([a-z0-9-]+):/.exec(key)?.[1];
  const region = r.str('AWS_REGION') ?? r.str('AWS_DEFAULT_REGION') ?? fromArn ?? '';
  if (!region) problems.push('Set AWS_REGION (or give FC_KMS_KEY as a key ARN) for FC_KMS=aws-kms.');
  const endpoint = (r.str('AWS_ENDPOINT_URL_KMS') ?? r.str('AWS_ENDPOINT_URL') ?? `https://kms.${region}.amazonaws.com`).replace(/\/+$/, '');
  const stsEndpoint = (r.str('AWS_ENDPOINT_URL_STS') ?? r.str('AWS_ENDPOINT_URL') ?? `https://sts.${region}.amazonaws.com`).replace(/\/+$/, '');
  for (const [n, u] of [['AWS_ENDPOINT_URL_KMS', endpoint], ['AWS_ENDPOINT_URL_STS', stsEndpoint]] as const) { const p = region ? endpointProblem(n, u) : null; if (p) problems.push(p); }
  const env: Env = Object.fromEntries(ENV_NAMES.map((n) => [n, r.str(n)]));
  if (!!env.AWS_ACCESS_KEY_ID !== !!env.AWS_SECRET_ACCESS_KEY) problems.push('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY go together.');
  if (!!env.AWS_ROLE_ARN !== !!env.AWS_WEB_IDENTITY_TOKEN_FILE && !env.AWS_ACCESS_KEY_ID) problems.push('AWS_ROLE_ARN and AWS_WEB_IDENTITY_TOKEN_FILE go together (web identity, e.g. EKS IRSA).');
  const credentials = env.AWS_ACCESS_KEY_ID ? 'access key' : env.AWS_WEB_IDENTITY_TOKEN_FILE ? 'web identity' : env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || env.AWS_CONTAINER_CREDENTIALS_FULL_URI ? 'container' : 'instance metadata';
  return { key, region, endpoint, stsEndpoint, env, credentials };
}

// ---------------------------------------------------------------- SigV4
const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();
/** RFC 3986 encoding, as SigV4 wants it. */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Signature Version 4 headers for one request (FC-P10-014 §4: checked against botocore). */
export function signV4(o: { method: string; url: string; headers: Record<string, string>; body: string; region: string; service: string; creds: AwsCredentials; now?: Date }): Record<string, string> {
  const u = new URL(o.url);
  const amzDate = (o.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const date = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...o.headers, host: u.host, 'x-amz-date': amzDate, ...(o.creds.sessionToken ? { 'x-amz-security-token': o.creds.sessionToken } : {}) };
  const lower = Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signed = lower.map(([k]) => k).join(';');
  const query = [...u.searchParams].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a! < b! ? -1 : a! > b! ? 1 : x! < y! ? -1 : x! > y! ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const path = u.pathname.split('/').map((s) => enc(decodeURIComponent(s))).join('/') || '/';
  const canonical = [o.method, path, query, lower.map(([k, v]) => `${k}:${v}\n`).join(''), signed, sha256(o.body)].join('\n');
  const scope = `${date}/${o.region}/${o.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${o.creds.secretAccessKey}`, date), o.region), o.service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.creds.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
}

// ---------------------------------------------------------------- credentials
const xml = (t: string, tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(t)?.[1];

export async function awsCredentials(s: AwsSettings): Promise<AwsCredentials> {
  const e = s.env;
  if (e.AWS_ACCESS_KEY_ID && e.AWS_SECRET_ACCESS_KEY) return { accessKeyId: e.AWS_ACCESS_KEY_ID, secretAccessKey: e.AWS_SECRET_ACCESS_KEY, ...(e.AWS_SESSION_TOKEN ? { sessionToken: e.AWS_SESSION_TOKEN } : {}) };
  if (e.AWS_WEB_IDENTITY_TOKEN_FILE && e.AWS_ROLE_ARN) {
    // AssumeRoleWithWebIdentity is not signed: the token is the proof.
    const q = new URLSearchParams({ Action: 'AssumeRoleWithWebIdentity', Version: '2011-06-15', RoleArn: e.AWS_ROLE_ARN, RoleSessionName: e.AWS_ROLE_SESSION_NAME ?? 'fibercore', WebIdentityToken: readFileSync(e.AWS_WEB_IDENTITY_TOKEN_FILE, 'utf8').trim() });
    const what = 'AWS STS AssumeRoleWithWebIdentity';
    const r = await request(`${s.stsEndpoint}/`, { headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: q.toString(), what });
    ok(r, what);
    const c = r.body?.AssumeRoleWithWebIdentityResponse?.AssumeRoleWithWebIdentityResult?.Credentials;
    const id = c?.AccessKeyId ?? xml(r.text, 'AccessKeyId'), secret = c?.SecretAccessKey ?? xml(r.text, 'SecretAccessKey'), token = c?.SessionToken ?? xml(r.text, 'SessionToken');
    if (!id || !secret) throw new KmsError(`${what}: no credentials in the answer.`, false);
    return { accessKeyId: id, secretAccessKey: secret, ...(token ? { sessionToken: token } : {}) };
  }
  if (e.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || e.AWS_CONTAINER_CREDENTIALS_FULL_URI) {
    const url = e.AWS_CONTAINER_CREDENTIALS_FULL_URI ?? `http://169.254.170.2${e.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI}`;
    const auth = e.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE ? readFileSync(e.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE, 'utf8').trim() : e.AWS_CONTAINER_AUTHORIZATION_TOKEN;
    const what = 'AWS container credentials';
    const c = ok(await request(url, { method: 'GET', headers: auth ? { authorization: auth } : {}, what, timeoutMs: 3000 }), what);
    return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, ...(c.Token ? { sessionToken: c.Token } : {}) };
  }
  if (e.AWS_EC2_METADATA_DISABLED === 'true') throw new KmsError('no AWS credentials: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, a web identity, or run with an instance role.', false);
  const base = (e.AWS_EC2_METADATA_SERVICE_ENDPOINT ?? 'http://169.254.169.254').replace(/\/+$/, '');
  const what = 'AWS instance metadata (IMDSv2)';
  const tok = await request(`${base}/latest/api/token`, { method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '300' }, what, timeoutMs: 2000 });
  if (tok.status !== 200) throw new KmsError(`${what}: no session token (HTTP ${tok.status}); is an instance role attached?`, false);
  const h = { 'x-aws-ec2-metadata-token': tok.text };
  const role = (await request(`${base}/latest/meta-data/iam/security-credentials/`, { method: 'GET', headers: h, what, timeoutMs: 2000 })).text.split('\n')[0]?.trim();
  if (!role) throw new KmsError(`${what}: no instance role attached.`, false);
  const c = ok(await request(`${base}/latest/meta-data/iam/security-credentials/${role}`, { method: 'GET', headers: h, what, timeoutMs: 2000 }), what);
  return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, ...(c.Token ? { sessionToken: c.Token } : {}) };
}

export function awsKms(s: AwsSettings): KeyWrapper {
  const call = async (op: 'Encrypt' | 'Decrypt', payload: object) => {
    const body = JSON.stringify(payload);
    const headers = signV4({ method: 'POST', url: `${s.endpoint}/`, headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `TrentService.${op}` }, body, region: s.region, service: 'kms', creds: await awsCredentials(s) });
    const what = `AWS KMS ${op} with ${s.key}`;
    return ok(await request(`${s.endpoint}/`, { headers, body, what }), what);
  };
  return {
    async wrap(key) {
      const r = await call('Encrypt', { KeyId: s.key, Plaintext: key.toString('base64'), EncryptionContext: ENCRYPTION_CONTEXT });
      if (typeof r?.CiphertextBlob !== 'string') throw new KmsError('AWS KMS Encrypt: no CiphertextBlob in the answer.', false);
      return r.CiphertextBlob;
    },
    async unwrap(wrapped) {
      const r = await call('Decrypt', { KeyId: s.key, CiphertextBlob: wrapped, EncryptionContext: ENCRYPTION_CONTEXT });
      if (typeof r?.Plaintext !== 'string') throw new KmsError('AWS KMS Decrypt: no Plaintext in the answer.', false);
      return Buffer.from(r.Plaintext, 'base64');
    },
  };
}
