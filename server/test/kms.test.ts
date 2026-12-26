/** External key stores (FC-P10-014): configuration, AWS signing, every provider's sign-in, retries, and the keyring they produce. */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, redacted, resolveMasterKeys, masterKeys } from '../src/platform/config.ts';
import { keyId } from '../src/platform/crypto.ts';
import { KmsError, parseKms, unwrapKeyring, wrapMasterKey, type KmsSettings } from '../src/platform/kms/index.ts';
import { signV4, type AwsCredentials } from '../src/platform/kms/aws.ts';
import { fakeAws, fakeAzure, fakeGcp } from './helpers/kms-fakes.mjs';

const KEY = randomBytes(32).toString('base64');
const BASE = { DATABASE_URL: 'postgres://fc:pw@db:5432/fc' };
const load = (env: Record<string, string>) => loadConfig({ env: { ...BASE, ...env }, appDir: '/nonexistent', fileExists: () => false });
const problems = (env: Record<string, string>) => { try { load(env); return []; } catch (e) { return (e as { problems: string[] }).problems; } };
const settings = (env: Record<string, string | undefined>): KmsSettings => {
  const p: string[] = [];
  const s = parseKms({ str: (n) => env[n] ?? null, secret: (n) => env[n] ?? null }, p);
  assert.deepEqual(p, []);
  return s!;
};
const noSleep = async () => {};

describe('configuration', () => {
  test('a kms: master key needs FC_KMS; FC_KMS needs a known provider, a key and its sign-in', () => {
    assert.match(problems({ FC_MASTER_KEY: 'kms:vault:v1:abc' })[0]!, /FC_KMS is not set/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'hsm' })[0]!, /FC_KMS must be one of vault-transit, aws-kms, gcp-kms, azure-keyvault/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'aws-kms' })[0]!, /FC_KMS_KEY is required/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'vault-transit', FC_KMS_KEY: 'fibercore' }).join(' '), /VAULT_ADDR is required.*exactly one way to sign in/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'vault-transit', FC_KMS_KEY: 'fibercore', VAULT_ADDR: 'http://vault.example.net', VAULT_TOKEN: 't' })[0]!, /https/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'vault-transit', FC_KMS_KEY: 'fibercore', VAULT_ADDR: 'https://v', VAULT_TOKEN: 't', FC_VAULT_ROLE_ID: 'r' })[0]!, /exactly one way.*a token and AppRole/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'aws-kms', FC_KMS_KEY: 'alias/fc' })[0]!, /AWS_REGION/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'gcp-kms', FC_KMS_KEY: 'projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1' })[0]!, /no version/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'azure-keyvault', FC_KMS_KEY: 'https://v.vault.azure.net/secrets/x' })[0]!, /key URL/);
    assert.match(problems({ FC_MASTER_KEY: KEY, FC_KMS: 'azure-keyvault', FC_KMS_KEY: 'https://v.vault.azure.net/keys/x', AZURE_CLIENT_SECRET: 's' })[0]!, /AZURE_TENANT_ID and AZURE_CLIENT_ID/);
  });

  test('wrapped values wait for resolveMasterKeys; the key store and its key show in config, never a credential', () => {
    const c = load({ FC_MASTER_KEY: 'kms:vault:v1:abc', FC_MASTER_KEY_PREVIOUS: KEY, FC_KMS: 'vault-transit', FC_KMS_KEY: 'transit/fibercore', VAULT_ADDR: 'https://vault.example.net:8200', VAULT_TOKEN: 'hvs.secret-token' });
    assert.equal(c.masterKey, null);
    assert.deepEqual(c.masterKeySpec, { current: 'kms:vault:v1:abc', previous: [KEY] });
    const r = JSON.stringify(redacted(c));
    assert.ok(r.includes('"wrapped by FC_KMS"') && r.includes('"vault-transit"') && r.includes('transit/fibercore'));
    assert.equal(r.includes('hvs.secret-token'), false);
    // Plain keys with FC_KMS set are ready at once (a migration in progress).
    assert.ok(load({ FC_MASTER_KEY: KEY, FC_KMS: 'aws-kms', FC_KMS_KEY: 'alias/fc', AWS_REGION: 'eu-west-1' }).masterKey);
    assert.match(masterKeys('kms:', null, settings({ FC_KMS: 'aws-kms', FC_KMS_KEY: 'k', AWS_REGION: 'x' })).problems[0]!, /nothing after it/);
  });
});

describe('AWS Signature Version 4', () => {
  // Expected values computed by botocore 1.45.8 (SigV4Auth) for the same requests at 2026-12-26T10:11:12Z.
  const now = new Date('2026-12-26T10:11:12Z');
  const sig = (method: string, url: string, headers: Record<string, string>, body: string, region: string, service: string, creds: AwsCredentials) => signV4({ method, url, headers, body, region, service, creds, now }).authorization;
  test('matches botocore: KMS with a long-term key, with a session token, and a query string with odd spacing', () => {
    const k = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
    assert.equal(sig('POST', 'https://kms.eu-west-1.amazonaws.com/', { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'TrentService.Decrypt' }, '{"KeyId":"alias/fibercore","CiphertextBlob":"AQID","EncryptionContext":{"fibercore":"master-key"}}', 'eu-west-1', 'kms', k),
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261226/eu-west-1/kms/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=00b130ce2de79d23a7bea0c59fe1e879985425ea58c12fb8aabda179df9726bf');
    assert.equal(sig('POST', 'https://kms.us-east-1.amazonaws.com/', { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'TrentService.Encrypt' }, '{}', 'us-east-1', 'kms', { accessKeyId: 'ASIAEXAMPLE', secretAccessKey: 'secret/with+chars', sessionToken: 'FQoGZXIvYXdzEXAMPLE//token==' }),
      'AWS4-HMAC-SHA256 Credential=ASIAEXAMPLE/20261226/us-east-1/kms/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target, Signature=06ca27a8d6ea211bb2c7f8b3aedf58590329e04510dcbca1db271c1184fdde06');
    assert.equal(sig('GET', 'https://sts.amazonaws.com/?Version=2011-06-15&Action=GetCallerIdentity&b=a%20b&a=1', { Accept: 'application/json', 'X-Custom': '  two   spaces  ' }, '', 'us-east-1', 'sts', k),
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261226/us-east-1/sts/aws4_request, SignedHeaders=accept;host;x-amz-date;x-custom, Signature=a713ded5001d34f3790c3507dd8eaf92a2a037a7b7048facd9ac67c1abc49e71');
  });
});

describe('providers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fc-kms-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const roundTrip = async (s: KmsSettings) => {
    const { wrapped, key } = await wrapMasterKey(s, null);
    assert.match(wrapped, /^kms:/);
    const ring = await unwrapKeyring({ current: wrapped, previous: [], kms: s, sleep: noSleep });
    assert.ok(ring.current.equals(key));
    return wrapped;
  };

  test('AWS KMS: access key, container credentials (EKS Pod Identity) and IMDSv2; context bound; signature checked', async () => {
    const creds = { accessKeyId: 'ASIAFAKE', secretAccessKey: 'fake/secret+key', sessionToken: 'session-token' };
    const keyArn = 'arn:aws:kms:eu-west-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab';
    let base = '';
    const aws = await fakeAws({ keyId: keyArn, creds, verify: (h: Record<string, string>, body: string) => {
      const now = new Date(h['x-amz-date']!.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      const want = signV4({ method: 'POST', url: `${base}/`, headers: { 'content-type': h['content-type']!, 'x-amz-target': h['x-amz-target']! }, body, region: 'eu-west-1', service: 'kms', creds, now });
      return h.authorization === want.authorization && h['x-amz-security-token'] === creds.sessionToken;
    } });
    base = aws.url;
    try {
      const common = { FC_KMS: 'aws-kms', FC_KMS_KEY: keyArn, AWS_ENDPOINT_URL_KMS: aws.url };
      const wrapped = await roundTrip(settings({ ...common, AWS_ACCESS_KEY_ID: creds.accessKeyId, AWS_SECRET_ACCESS_KEY: creds.secretAccessKey, AWS_SESSION_TOKEN: creds.sessionToken }));
      writeFileSync(join(dir, 'pod-token'), 'pod-identity-token\n');
      await roundTrip(settings({ ...common, AWS_CONTAINER_CREDENTIALS_FULL_URI: `${aws.url}/creds`, AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE: join(dir, 'pod-token') }));
      await roundTrip(settings({ ...common, AWS_EC2_METADATA_SERVICE_ENDPOINT: aws.url }));
      // The wrong signing key is refused by the service, with its reason.
      await assert.rejects(unwrapKeyring({ current: wrapped, previous: [], kms: settings({ ...common, AWS_ACCESS_KEY_ID: 'ASIAFAKE', AWS_SECRET_ACCESS_KEY: 'wrong' }), sleep: noSleep }), /InvalidSignatureException: The request signature/);
      const decrypts = aws.log.filter((r: { headers: Record<string, string> }) => r.headers['x-amz-target'] === 'TrentService.Decrypt');
      assert.ok(decrypts.every((r: { body: string }) => JSON.parse(r.body).EncryptionContext.fibercore === 'master-key'), 'every call carries the encryption context');
    } finally { await aws.stop(); }
  });

  test('Google Cloud KMS: service-account key and metadata server; AAD bound; retries a 503', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keyName = 'projects/fc/locations/europe-west1/keyRings/fibercore/cryptoKeys/master';
    const gcp = await fakeGcp({ publicKey, clientEmail: 'fibercore@fc.iam.gserviceaccount.com', keyName });
    try {
      const sa = join(dir, 'sa.json');
      writeFileSync(sa, JSON.stringify({ type: 'service_account', client_email: 'fibercore@fc.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `${gcp.url}/token` }));
      const s = settings({ FC_KMS: 'gcp-kms', FC_KMS_KEY: keyName, FC_KMS_ENDPOINT: gcp.url, GOOGLE_APPLICATION_CREDENTIALS: sa });
      assert.equal(s.credentials, 'service-account key');
      const wrapped = await roundTrip(s);
      const md = settings({ FC_KMS: 'gcp-kms', FC_KMS_KEY: keyName, FC_KMS_ENDPOINT: gcp.url, GCE_METADATA_HOST: new URL(gcp.url).host });
      assert.equal(md.credentials, 'metadata server');
      await roundTrip(md);
      gcp.failNext(2);
      const waits: number[] = [];
      const ring = await unwrapKeyring({ current: wrapped, previous: [], kms: md, sleep: async (ms) => { waits.push(ms); } });
      assert.deepEqual(waits, [1000, 2000], 'backs off and tries again on 503');
      assert.equal(ring.kids.length, 1);
      assert.ok(gcp.log.filter((r: { path: string }) => r.path.endsWith(':decrypt')).every((r: { body: string }) => JSON.parse(r.body).additionalAuthenticatedData));
    } finally { await gcp.stop(); }
  });

  test('Azure Key Vault: client secret, workload identity and App Service identity; the wrapped key survives a key rotation', async () => {
    const az = await fakeAzure({ tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'shh', federatedToken: 'federated.jwt', identityHeader: 'idh', keyName: 'fibercore' });
    try {
      const common = { FC_KMS: 'azure-keyvault', FC_KMS_KEY: `${az.url}/keys/fibercore`, AZURE_AUTHORITY_HOST: az.url };
      const s = settings({ ...common, AZURE_TENANT_ID: 'tenant-1', AZURE_CLIENT_ID: 'client-1', AZURE_CLIENT_SECRET: 'shh' });
      const wrapped = await roundTrip(s);
      assert.match(wrapped, /^kms:v1aaaa\./, 'records the key version');
      az.rotate();
      assert.ok((await unwrapKeyring({ current: wrapped, previous: [], kms: s, sleep: noSleep })).current, 'old version still unwraps after rotation');
      assert.match(await roundTrip(s), /^kms:v2bbbb\./, 'new wraps use the new version');
      writeFileSync(join(dir, 'azure-token'), 'federated.jwt');
      await roundTrip(settings({ ...common, AZURE_TENANT_ID: 'tenant-1', AZURE_CLIENT_ID: 'client-1', AZURE_FEDERATED_TOKEN_FILE: join(dir, 'azure-token') }));
      await roundTrip(settings({ ...common, IDENTITY_ENDPOINT: `${az.url}/msi/token`, IDENTITY_HEADER: 'idh' }));
      await assert.rejects(wrapMasterKey(settings({ ...common, AZURE_TENANT_ID: 'tenant-1', AZURE_CLIENT_ID: 'client-1', AZURE_CLIENT_SECRET: 'wrong' }), null), /HTTP 401: AADSTS7000215/);
    } finally { await az.stop(); }
  });

  test('Vault: Kubernetes sign-in with the service-account token, and a token file read at each use', async () => {
    const calls: string[] = [];
    const srv = createServer(async (req, res) => {
      let body = ''; for await (const c of req) body += c;
      calls.push(`${req.url} ${req.headers['x-vault-token'] ?? ''} ${req.headers['x-vault-namespace'] ?? ''}`);
      const send = (s: number, o: object) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/v1/auth/k8s/login') return JSON.parse(body).jwt === 'sa.jwt' && JSON.parse(body).role === 'fibercore' ? send(200, { auth: { client_token: 'hvs.k8s' } }) : send(403, { errors: ['permission denied'] });
      if (!['hvs.k8s', 'hvs.file-2'].includes(String(req.headers['x-vault-token']))) return send(403, { errors: ['1 error occurred:\n\t* permission denied\n\n'] });
      const b = JSON.parse(body);
      if (req.url === '/v1/kv-transit/encrypt/master') return send(200, { data: { ciphertext: `vault:v1:${Buffer.from(b.plaintext, 'base64').toString('hex')}` } });
      if (req.url === '/v1/kv-transit/decrypt/master') return send(200, { data: { plaintext: Buffer.from(b.ciphertext.slice(9), 'hex').toString('base64') } });
      send(404, { errors: [] });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const addr = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    try {
      writeFileSync(join(dir, 'sa-token'), 'sa.jwt\n');
      await roundTrip(settings({ FC_KMS: 'vault-transit', FC_KMS_KEY: 'kv-transit/master', VAULT_ADDR: addr, VAULT_NAMESPACE: 'noc', FC_VAULT_KUBERNETES_ROLE: 'fibercore', FC_VAULT_AUTH_MOUNT: 'k8s', FC_VAULT_KUBERNETES_TOKEN_FILE: join(dir, 'sa-token') }));
      assert.ok(calls.every((c) => c.endsWith(' noc')), 'namespace on every call');
      const tf = join(dir, 'vault-token');
      writeFileSync(tf, 'hvs.file-1');
      const s = settings({ FC_KMS: 'vault-transit', FC_KMS_KEY: 'kv-transit/master', VAULT_ADDR: addr, FC_VAULT_TOKEN_FILE: tf });
      await assert.rejects(wrapMasterKey(s, null), (e: Error) => e instanceof KmsError && !e.retryable && /HTTP 403: 1 error occurred: \* permission denied$/.test(e.message));
      writeFileSync(tf, 'hvs.file-2'); // Vault Agent renewed it
      await roundTrip(s);
    } finally { await new Promise((r) => srv.close(r)); }
  });
});

describe('keyring', () => {
  test('plain values need no key store; a wrapped value without FC_KMS, a wrong-size key and a refusal fail at once', async () => {
    const k1 = randomBytes(32);
    const ring = await unwrapKeyring({ current: KEY, previous: [k1.toString('base64')], kms: null, sleep: noSleep });
    assert.equal(ring.kid, keyId(Buffer.from(KEY, 'base64')));
    assert.deepEqual(ring.kids, [keyId(Buffer.from(KEY, 'base64')), keyId(k1)]);
    await assert.rejects(unwrapKeyring({ current: 'kms:x', previous: [], kms: null }), /FC_KMS is not set/);
    // A value that unwraps to something else than a 32-byte key, and a 403: no retries.
    const srv = createServer(async (req, res) => {
      let body = ''; for await (const c of req) body += c;
      res.writeHead(req.headers['x-vault-token'] === 'ok' ? 200 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.headers['x-vault-token'] === 'ok' ? { data: { plaintext: Buffer.from('short').toString('base64') } } : { errors: ['permission denied'] }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const addr = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    try {
      const waits: number[] = [];
      const sleep = async (ms: number) => { waits.push(ms); };
      await assert.rejects(unwrapKeyring({ current: 'kms:vault:v1:x', previous: [], kms: settings({ FC_KMS: 'vault-transit', FC_KMS_KEY: 'k', VAULT_ADDR: addr, VAULT_TOKEN: 'ok' }), sleep }), /not a 32-byte key/);
      await assert.rejects(unwrapKeyring({ current: KEY, previous: ['kms:vault:v1:x'], kms: settings({ FC_KMS: 'vault-transit', FC_KMS_KEY: 'k', VAULT_ADDR: addr, VAULT_TOKEN: 'no' }), sleep }), /HTTP 403: permission denied/);
      assert.deepEqual(waits, []);
      // Nothing listening: retried, then reported as the key store being unreachable.
      const gone = settings({ FC_KMS: 'vault-transit', FC_KMS_KEY: 'k', VAULT_ADDR: 'http://127.0.0.1:1', VAULT_TOKEN: 'ok' });
      await assert.rejects(unwrapKeyring({ current: 'kms:vault:v1:x', previous: [], kms: gone, sleep }), (e: Error) => e instanceof KmsError && e.retryable && /could not be reached/.test(e.message));
      assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
    } finally { await new Promise((r) => srv.close(r)); }
  });

  test('resolveMasterKeys leaves a plain configuration alone', async () => {
    const c = load({ FC_MASTER_KEY: KEY });
    assert.equal(await resolveMasterKeys(c), c);
  });
});
