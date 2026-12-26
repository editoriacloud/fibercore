/**
 * HashiCorp Vault (or OpenBao) Transit: POST /v1/<mount>/encrypt|decrypt/<key>.
 * FC_KMS_KEY is `<key>` (mount `transit`) or `<mount>/<key>`. Signs in with
 * one of: a token (VAULT_TOKEN or FC_VAULT_TOKEN_FILE, e.g. from Vault
 * Agent), AppRole (FC_VAULT_ROLE_ID and FC_VAULT_SECRET_ID[_FILE]) or the
 * Kubernetes service account (FC_VAULT_KUBERNETES_ROLE).
 */
import { readFileSync } from 'node:fs';
import { endpointProblem, KmsError, ok, request, type KeyWrapper, type Read } from './http.ts';

const SA_TOKEN = '/var/run/secrets/kubernetes.io/serviceaccount/token';

type Auth =
  | { kind: 'token'; token: string | null; tokenFile: string | null }
  | { kind: 'approle'; roleId: string; secretId: string; mount: string }
  | { kind: 'kubernetes'; role: string; jwtFile: string; mount: string };

export interface VaultSettings { key: string; addr: string; namespace: string | null; mount: string; name: string; auth: Auth; credentials: string }

export function parseVault(r: Read, key: string, problems: string[]): VaultSettings {
  const addr = (r.str('VAULT_ADDR') ?? '').replace(/\/+$/, '');
  if (!addr) problems.push('VAULT_ADDR is required with FC_KMS=vault-transit, e.g. https://vault.example.net:8200.');
  else { const p = endpointProblem('VAULT_ADDR', addr); if (p) problems.push(p); }
  const m = /^(?:([\w.-]+(?:\/[\w.-]+)*)\/)?([\w.-]+)$/.exec(key);
  if (!m) problems.push('FC_KMS_KEY for vault-transit is "<key>" or "<mount>/<key>", e.g. transit/fibercore.');
  const authMount = r.str('FC_VAULT_AUTH_MOUNT');
  const tokenFile = r.str('FC_VAULT_TOKEN_FILE'), token = r.str('VAULT_TOKEN');
  const roleId = r.str('FC_VAULT_ROLE_ID'), k8sRole = r.str('FC_VAULT_KUBERNETES_ROLE');
  const chosen = [token || tokenFile ? 'a token' : null, roleId ? 'AppRole' : null, k8sRole ? 'Kubernetes' : null].filter(Boolean);
  let auth: Auth = { kind: 'token', token, tokenFile };
  if (chosen.length !== 1) problems.push(`Vault needs exactly one way to sign in: VAULT_TOKEN or FC_VAULT_TOKEN_FILE, FC_VAULT_ROLE_ID with FC_VAULT_SECRET_ID, or FC_VAULT_KUBERNETES_ROLE${chosen.length ? ` (got ${chosen.join(' and ')})` : ''}.`);
  else if (token && tokenFile) problems.push('VAULT_TOKEN and FC_VAULT_TOKEN_FILE are both set; use one.');
  else if (roleId) {
    const secretId = r.secret('FC_VAULT_SECRET_ID');
    if (!secretId) problems.push('FC_VAULT_SECRET_ID (or FC_VAULT_SECRET_ID_FILE) is required with FC_VAULT_ROLE_ID.');
    auth = { kind: 'approle', roleId, secretId: secretId ?? '', mount: authMount ?? 'approle' };
  } else if (k8sRole) auth = { kind: 'kubernetes', role: k8sRole, jwtFile: r.str('FC_VAULT_KUBERNETES_TOKEN_FILE') ?? SA_TOKEN, mount: authMount ?? 'kubernetes' };
  return { key, addr, namespace: r.str('VAULT_NAMESPACE'), mount: m?.[1] ?? 'transit', name: m?.[2] ?? key, auth, credentials: auth.kind === 'token' ? (tokenFile ? 'token file' : 'token') : auth.kind };
}

export function vaultTransit(s: VaultSettings): KeyWrapper {
  const headers = (token?: string): Record<string, string> => ({ 'content-type': 'application/json', ...(token ? { 'x-vault-token': token } : {}), ...(s.namespace ? { 'x-vault-namespace': s.namespace } : {}) });
  const signIn = async (): Promise<string> => {
    const a = s.auth;
    if (a.kind === 'token') {
      // A file is read at each use: Vault Agent renews it in place.
      const t = a.tokenFile ? readFileSync(a.tokenFile, 'utf8').trim() : a.token;
      if (!t) throw new KmsError(`Vault token file ${a.tokenFile} is empty.`, false);
      return t;
    }
    const body = a.kind === 'approle' ? { role_id: a.roleId, secret_id: a.secretId } : { role: a.role, jwt: readFileSync(a.jwtFile, 'utf8').trim() };
    const what = `Vault ${a.kind === 'approle' ? 'AppRole' : 'Kubernetes'} sign-in (auth/${a.mount})`;
    const r = ok(await request(`${s.addr}/v1/auth/${a.mount}/login`, { headers: headers(), body: JSON.stringify(body), what }), what);
    const t = r?.auth?.client_token;
    if (!t) throw new KmsError(`${what}: no client_token in the answer.`, false);
    return t;
  };
  const call = async (op: 'encrypt' | 'decrypt', body: object) => {
    const what = `Vault Transit ${op} with ${s.mount}/${s.name}`;
    return ok(await request(`${s.addr}/v1/${s.mount}/${op}/${encodeURIComponent(s.name)}`, { headers: headers(await signIn()), body: JSON.stringify(body), what }), what)?.data;
  };
  return {
    async wrap(key) {
      const ct = (await call('encrypt', { plaintext: key.toString('base64') }))?.ciphertext;
      if (typeof ct !== 'string' || !ct.startsWith('vault:')) throw new KmsError('Vault Transit encrypt: no ciphertext in the answer.', false);
      return ct;
    },
    async unwrap(wrapped) {
      if (!wrapped.startsWith('vault:')) throw new KmsError('this master key was not wrapped by Vault Transit (it should read kms:vault:v<N>:…).', false);
      const pt = (await call('decrypt', { ciphertext: wrapped }))?.plaintext;
      if (typeof pt !== 'string') throw new KmsError('Vault Transit decrypt: no plaintext in the answer.', false);
      return Buffer.from(pt, 'base64');
    },
  };
}
