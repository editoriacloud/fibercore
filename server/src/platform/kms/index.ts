/**
 * External key stores (FC-P10-014). The master key may be stored wrapped by
 * a key management service: FC_MASTER_KEY (and each FC_MASTER_KEY_PREVIOUS
 * entry) is then `kms:<ciphertext>`, and each process asks the service to
 * unwrap it once, at start. The key in the environment or file is useless
 * without access to the service; the service decides and records who may
 * unwrap it. Secrets are still opened locally (crypto.Keyring), so device
 * jobs never wait on the service and its outage only delays new starts.
 *
 * Providers: HashiCorp Vault Transit, AWS KMS, Google Cloud KMS, Azure Key
 * Vault. Each speaks its REST API with fetch and node:crypto only (no SDK,
 * no native add-on: NFR-PORT-004) and takes credentials from its platform's
 * usual sources.
 */
import { randomBytes } from 'node:crypto';
import { Keyring } from '../crypto.ts';
import { awsKms, parseAws, type AwsSettings } from './aws.ts';
import { azureKeyVault, parseAzure, type AzureSettings } from './azure.ts';
import { gcpKms, parseGcp, type GcpSettings } from './gcp.ts';
import { KmsError, type KeyWrapper, type Read } from './http.ts';
import { parseVault, vaultTransit, type VaultSettings } from './vault.ts';

export { endpointProblem, KmsError, type KeyWrapper, type Read } from './http.ts';

export const KMS_PROVIDERS = ['vault-transit', 'aws-kms', 'gcp-kms', 'azure-keyvault'] as const;
export type KmsProvider = (typeof KMS_PROVIDERS)[number];
export const WRAPPED_PREFIX = 'kms:';

export type KmsSettings =
  | ({ provider: 'vault-transit' } & VaultSettings)
  | ({ provider: 'aws-kms' } & AwsSettings)
  | ({ provider: 'gcp-kms' } & GcpSettings)
  | ({ provider: 'azure-keyvault' } & AzureSettings);


/** FC_KMS and its provider's settings; null when FC_KMS is not set. */
export function parseKms(r: Read, problems: string[]): KmsSettings | null {
  const provider = r.str('FC_KMS');
  if (!provider) return null;
  if (!(KMS_PROVIDERS as readonly string[]).includes(provider)) { problems.push(`FC_KMS must be one of ${KMS_PROVIDERS.join(', ')} (got "${provider}").`); return null; }
  const key = r.str('FC_KMS_KEY');
  if (!key) { problems.push(`FC_KMS_KEY is required with FC_KMS=${provider}: the key that wraps the master key (see the deployment guide, external key stores).`); return null; }
  const before = problems.length;
  const s: KmsSettings | null =
    provider === 'vault-transit' ? { provider, ...parseVault(r, key, problems) }
    : provider === 'aws-kms' ? { provider, ...parseAws(r, key, problems) }
    : provider === 'gcp-kms' ? { provider, ...parseGcp(r, key, problems) }
    : { provider: 'azure-keyvault', ...parseAzure(r, key, problems) };
  return problems.length > before ? null : s;
}

export function keyWrapper(s: KmsSettings): KeyWrapper {
  switch (s.provider) {
    case 'vault-transit': return vaultTransit(s);
    case 'aws-kms': return awsKms(s);
    case 'gcp-kms': return gcpKms(s);
    case 'azure-keyvault': return azureKeyVault(s);
  }
}

/** For `node server.js config`: what is used, never a credential. */
export const describeKms = (s: KmsSettings | null) => (s ? { provider: s.provider, key: s.key, credentials: s.credentials } : null);


export const isWrapped = (v: string) => v.startsWith(WRAPPED_PREFIX);

/** Unwrap with retries for what may pass (network, 429, 5xx); a refusal or a bad value fails at once. */
async function unwrapOne(w: KeyWrapper, wrapped: string, sleep: (ms: number) => Promise<void>): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    try {
      const k = await w.unwrap(wrapped.slice(WRAPPED_PREFIX.length));
      if (k.length !== 32) throw new KmsError('the unwrapped value is not a 32-byte key: was it wrapped with "node server.js kms-wrap"?', false);
      return k;
    } catch (e) {
      if (!(e instanceof KmsError) || !e.retryable || attempt >= 5) throw e;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
}

/** The keyring from the configured values, unwrapping the `kms:` ones. */
export async function unwrapKeyring(o: { current: string; previous: readonly string[]; kms: KmsSettings | null; sleep?: (ms: number) => Promise<void> }): Promise<Keyring> {
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const w = o.kms ? keyWrapper(o.kms) : null;
  const one = async (v: string) => {
    if (!isWrapped(v)) return Buffer.from(v, 'base64');
    if (!w) throw new KmsError('a master key starts with "kms:" but FC_KMS is not set.', false);
    return unwrapOne(w, v, sleep);
  };
  const [current, ...previous] = await Promise.all([o.current, ...o.previous].map(one));
  return new Keyring(current!, previous);
}

/** `kms-wrap`: the given key (or a new one) wrapped, ready for FC_MASTER_KEY. */
export async function wrapMasterKey(s: KmsSettings, key: Buffer | null): Promise<{ wrapped: string; key: Buffer }> {
  const k = key ?? randomBytes(32);
  const w = keyWrapper(s);
  const wrapped = WRAPPED_PREFIX + (await w.wrap(k));
  // Round trip before handing it out: a value that does not unwrap is worse than none.
  if (!(await w.unwrap(wrapped.slice(WRAPPED_PREFIX.length))).equals(k)) throw new KmsError('the key did not unwrap to the same value; nothing was printed.', false);
  return { wrapped, key: k };
}

/** For commands that run without the full configuration (kms-wrap, backup-decrypt): NAME or NAME_FILE from the environment. */
export function envRead(env: NodeJS.ProcessEnv, problems: string[], readFile: (p: string) => string): Read {
  const str = (n: string) => { const v = env[n]?.trim(); return v ? v : null; };
  return {
    str,
    secret(n) {
      const f = str(`${n}_FILE`);
      if (f && str(n)) { problems.push(`${n} and ${n}_FILE are both set; use one.`); return null; }
      if (!f) return str(n);
      try { return readFile(f).trim(); } catch { problems.push(`${n}_FILE points to ${f}, which cannot be read.`); return null; }
    },
  };
}
