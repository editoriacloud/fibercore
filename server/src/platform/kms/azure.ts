/**
 * Azure Key Vault (or Managed HSM): wrapkey / unwrapkey with RSA-OAEP-256.
 * FC_KMS_KEY is the key's URL, https://<vault>.vault.azure.net/keys/<name>
 * (optionally with a version). The wrapped value records the key version
 * it was wrapped with, so it still unwraps after the key is rotated.
 * Credentials, as the Azure SDKs take them: a client secret
 * (AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET), workload identity
 * (AKS: AZURE_FEDERATED_TOKEN_FILE with the tenant and client), else the
 * managed identity (App Service IDENTITY_ENDPOINT, or the VM endpoint).
 */
import { readFileSync } from 'node:fs';
import { endpointProblem, form, KmsError, ok, request, type KeyWrapper, type Read } from './http.ts';

const API = 'api-version=7.4';
const ALG = 'RSA-OAEP-256';

export interface AzureSettings {
  key: string; base: string; name: string; version: string | null; resource: string; authority: string;
  tenantId: string | null; clientId: string | null; clientSecret: string | null; federatedTokenFile: string | null;
  identityEndpoint: string | null; identityHeader: string | null; imds: string; credentials: string;
}

export function parseAzure(r: Read, key: string, problems: string[]): AzureSettings {
  const m = /^(https?:\/\/[^/]+)\/keys\/([\w-]+)(?:\/([\w-]+))?\/?$/.exec(key);
  if (!m) problems.push('FC_KMS_KEY for azure-keyvault is the key URL: https://<vault>.vault.azure.net/keys/<name>[/<version>].');
  else { const p = endpointProblem('FC_KMS_KEY', m[1]!); if (p) problems.push(p); }
  const host = m ? new URL(m[1]!).hostname : '';
  // The token's audience follows the cloud: vault.azure.net, vault.azure.cn, managedhsm.azure.net ...
  const suffix = /^[^.]+\.((?:vault|managedhsm)\..+)$/.exec(host)?.[1] ?? 'vault.azure.net';
  const tenantId = r.str('AZURE_TENANT_ID'), clientId = r.str('AZURE_CLIENT_ID'), clientSecret = r.secret('AZURE_CLIENT_SECRET'), federatedTokenFile = r.str('AZURE_FEDERATED_TOKEN_FILE');
  if ((clientSecret || federatedTokenFile) && !(tenantId && clientId)) problems.push('AZURE_TENANT_ID and AZURE_CLIENT_ID are required with AZURE_CLIENT_SECRET or AZURE_FEDERATED_TOKEN_FILE.');
  const authority = (r.str('AZURE_AUTHORITY_HOST') ?? 'https://login.microsoftonline.com').replace(/\/+$/, '');
  const p = endpointProblem('AZURE_AUTHORITY_HOST', authority); if (p) problems.push(p);
  return {
    key, base: m?.[1] ?? '', name: m?.[2] ?? '', version: m?.[3] ?? null, resource: `https://${suffix}`, authority, tenantId, clientId, clientSecret, federatedTokenFile,
    identityEndpoint: r.str('IDENTITY_ENDPOINT'), identityHeader: r.secret('IDENTITY_HEADER'), imds: 'http://169.254.169.254',
    credentials: clientSecret ? 'client secret' : federatedTokenFile ? 'workload identity' : 'managed identity',
  };
}

async function accessToken(s: AzureSettings): Promise<string> {
  let t: any;
  if (s.tenantId && s.clientId && (s.clientSecret || s.federatedTokenFile)) {
    const what = `Azure sign-in as ${s.clientId}`;
    const cred: Record<string, string> = s.clientSecret ? { client_secret: s.clientSecret }
      : { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: readFileSync(s.federatedTokenFile!, 'utf8').trim() };
    t = ok(await request(`${s.authority}/${encodeURIComponent(s.tenantId)}/oauth2/v2.0/token`, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'client_credentials', client_id: s.clientId, scope: `${s.resource}/.default`, ...cred }), what }), what);
  } else if (s.identityEndpoint && s.identityHeader) {
    const what = 'Azure managed identity (App Service)';
    const q = new URLSearchParams({ 'api-version': '2019-08-01', resource: s.resource, ...(s.clientId ? { client_id: s.clientId } : {}) });
    t = ok(await request(`${s.identityEndpoint}?${q}`, { method: 'GET', headers: { 'x-identity-header': s.identityHeader }, what, timeoutMs: 3000 }), what);
  } else {
    const what = 'Azure managed identity (instance metadata)';
    const q = new URLSearchParams({ 'api-version': '2018-02-01', resource: s.resource, ...(s.clientId ? { client_id: s.clientId } : {}) });
    t = ok(await request(`${s.imds}/metadata/identity/oauth2/token?${q}`, { method: 'GET', headers: { metadata: 'true' }, what, timeoutMs: 3000 }), what);
  }
  if (!t?.access_token) throw new KmsError('Azure sign-in: no access_token in the answer.', false);
  return t.access_token;
}

export function azureKeyVault(s: AzureSettings): KeyWrapper {
  const call = async (path: string, op: 'wrapkey' | 'unwrapkey', value: string) => {
    const what = `Azure Key Vault ${op} with ${s.name}`;
    return ok(await request(`${s.base}/keys/${s.name}${path}/${op}?${API}`, { headers: { 'content-type': 'application/json', authorization: `Bearer ${await accessToken(s)}` }, body: JSON.stringify({ alg: ALG, value }), what }), what);
  };
  return {
    async wrap(key) {
      const r = await call(s.version ? `/${s.version}` : '', 'wrapkey', key.toString('base64url'));
      const version = typeof r?.kid === 'string' ? r.kid.split('/').pop() : null;
      if (!version || typeof r.value !== 'string') throw new KmsError('Azure Key Vault wrapkey: no kid or value in the answer.', false);
      return `${version}.${r.value}`;
    },
    async unwrap(wrapped) {
      const [version, value] = wrapped.split('.');
      if (!version || !value) throw new KmsError('this master key was not wrapped by Azure Key Vault (it should read kms:<key version>.<value>).', false);
      const r = await call(`/${version}`, 'unwrapkey', value);
      if (typeof r?.value !== 'string') throw new KmsError('Azure Key Vault unwrapkey: no value in the answer.', false);
      return Buffer.from(r.value, 'base64url');
    },
  };
}
