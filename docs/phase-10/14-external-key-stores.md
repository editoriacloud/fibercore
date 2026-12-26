# FiberCore OSS — Phase 10 step 14: external key stores

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-014 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed** (D218–D226) |
| Date      | 2026-12-26 |
| Inputs    | FC-P7-001 §11.2 (Vault and cloud KMS adapters planned behind the same interface, R2), FC-P10-013 D216 (the `Keyring` is the seam), NFR-SEC-002, NFR-PORT-004 (no native add-ons), FC-P10-010 (Helm chart) |
| Artifacts | [`kms/`](../../server/src/platform/kms/): [`index.ts`](../../server/src/platform/kms/index.ts) (settings, unwrap with retries, `kms-wrap`), [`http.ts`](../../server/src/platform/kms/http.ts), [`vault.ts`](../../server/src/platform/kms/vault.ts), [`aws.ts`](../../server/src/platform/kms/aws.ts) (with Signature Version 4), [`gcp.ts`](../../server/src/platform/kms/gcp.ts), [`azure.ts`](../../server/src/platform/kms/azure.ts); `masterKeys()` and `resolveMasterKeys()` in [`config.ts`](../../server/src/platform/config.ts); `withMasterKeys()` and `kms-wrap` in [`main.ts`](../../server/src/main.ts); `backup-decrypt` in the config module; the [Helm chart](../../server/deploy/helm/fibercore/) (`serviceAccount`, `secrets.kms`); tests in [`kms.test.ts`](../../server/test/kms.test.ts) with [`kms-fakes.mjs`](../../server/test/helpers/kms-fakes.mjs); the release check in [`verify/e2e.mjs`](../../server/verify/e2e.mjs); the chart check in [`verify-chart.mjs`](../../server/deploy/helm/verify-chart.mjs) |

---

## 1. Why this step

Until now the master key lived in plain text in an environment variable or a file (`FC_MASTER_KEY[_FILE]`). Whoever could read that value, plus a copy of the database, could read every stored OLT password, webhook secret and two-step sign-in seed. FC-P10-013 made the key replaceable, but not better kept.

Many operators already run a key management service:

- HashiCorp Vault (or OpenBao), on premises;
- AWS KMS, Google Cloud KMS or Azure Key Vault, in the cloud.

These services hold a key that never leaves them. They decide who may use it, and they log every use.

**After this step:**

- `FC_MASTER_KEY` can be `kms:<ciphertext>`: the master key, wrapped by the service.
- The value in the environment, file or Kubernetes Secret is useless on its own.
- At start, FiberCore asks the service to unwrap it, using the platform's own identity where there is one. Then no credential is stored at all.
- Revoking FiberCore's access in the service stops every new start. The service's audit log shows each unwrap.

## 2. The service wraps the master key, not each secret (D218)

There are two ways to put a KMS in front of envelope encryption:

| | A. The KMS wraps every data key | B. The KMS wraps the master key (chosen) |
|---|---|---|
| Calls to the KMS | One per secret opened: every device job, poll and webhook | One per process start |
| A KMS outage | Polling, provisioning and webhooks stop | Running processes carry on; new starts wait and retry |
| Latency on device work | A network round trip per credential | None |
| Cost and quotas | Grow with the fleet (AWS and Google bill per request; Vault and Azure throttle) | Constant |
| Where the key is during use | Never in FiberCore | In process memory, as before |
| Changes to modules and rotation | Every seal and open becomes asynchronous | None: the `Keyring` is built once |

B is what Vault's own auto-unseal, Kubernetes' KMS encryption of Secrets, and most applications do. It keeps the guarantees that matter:

- no plain key at rest;
- access is decided and logged by the service;
- revocation is immediate for new processes.

It also keeps FiberCore fast and running through a KMS incident. The one thing A would add, that the key is never in FiberCore's memory, does not help against an attacker who controls a running process: that attacker can call the KMS too.

**In practice:**

- Each value in `FC_MASTER_KEY` and `FC_MASTER_KEY_PREVIOUS` is either a plain 32-byte base64 key, as before, or `kms:<ciphertext>`.
- Plain and wrapped values can be mixed, for example during a migration.
- Rotation (FC-P10-013) works unchanged: `rotate-key` sees a `Keyring` either way.

## 3. Four services (D219)

`FC_KMS` names the service and `FC_KMS_KEY` names its key:

| `FC_KMS` | `FC_KMS_KEY` | Call | Bound to this use by |
|---|---|---|---|
| `vault-transit` | `<key>` or `<mount>/<key>` | `POST /v1/<mount>/encrypt\|decrypt/<key>` | the Transit key (one key per purpose) |
| `aws-kms` | key ARN, key id or `alias/<name>` | `TrentService.Encrypt` / `Decrypt`, Signature Version 4 | the encryption context `{"fibercore": "master-key"}`, which also shows in CloudTrail |
| `gcp-kms` | `projects/…/locations/…/keyRings/…/cryptoKeys/…` | `POST /v1/<key>:encrypt\|decrypt` | additional authenticated data |
| `azure-keyvault` | `https://<vault>.vault.azure.net/keys/<name>` | `wrapkey` / `unwrapkey`, RSA-OAEP-256 | the key; the wrapped value records the key version, so it still unwraps after the key is rotated |

**No SDKs.** Each adapter speaks the service's REST API with `fetch` and `node:crypto`. The four together add 29 KiB to `server.js`. The AWS SDK alone would add several megabytes and a dependency tree to keep patched. This also keeps the single-file artefact (CON-06) and the no-native-add-on rule (NFR-PORT-004).

**AWS Signature Version 4** is implemented in about 30 lines and checked against botocore, the AWS Python SDK's signer, on three requests:

- a long-term key;
- a session token;
- a query string with odd spacing.

The expected signatures are fixed in the unit tests.

## 4. Credentials (D220)

Each adapter reads credentials from its platform's usual sources, under the platform's usual names. So the identity a platform injects works without extra configuration:

| Service | Sources, in order |
|---|---|
| Vault | `VAULT_TOKEN`, or `FC_VAULT_TOKEN_FILE` (re-read at each use, so Vault Agent can renew it); AppRole (`FC_VAULT_ROLE_ID`, `FC_VAULT_SECRET_ID[_FILE]`); Kubernetes (`FC_VAULT_KUBERNETES_ROLE`, the pod's service-account token). `VAULT_NAMESPACE` is honoured, and `FC_VAULT_AUTH_MOUNT` names a non-default auth mount. Exactly one way must be configured |
| AWS | `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (with `AWS_SESSION_TOKEN`); a web identity (EKS IRSA: `AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`); the container endpoint (ECS task roles, EKS Pod Identity); EC2 instance metadata (IMDSv2). The region comes from `AWS_REGION`, `AWS_DEFAULT_REGION` or the key ARN. `AWS_ENDPOINT_URL_KMS` / `AWS_ENDPOINT_URL_STS` select VPC endpoints |
| Google | A service-account key file (`GOOGLE_APPLICATION_CREDENTIALS`), else the metadata server (GKE Workload Identity, Compute Engine, Cloud Run) |
| Azure | A client secret (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET[_FILE]`); workload identity (AKS: `AZURE_FEDERATED_TOKEN_FILE`); a managed identity (App Service `IDENTITY_ENDPOINT`, or the VM endpoint). `AZURE_AUTHORITY_HOST` selects a sovereign cloud; the token audience follows the vault's domain |

**Workload identity is the recommendation wherever the platform offers it:** EKS IRSA or Pod Identity, GKE Workload Identity, AKS Workload Identity, Vault's Kubernetes sign-in. FiberCore then stores no credential at all, and the platform rotates the short-lived token.

**Checked at load.** The settings are validated when the configuration loads, like every other variable: a missing region, two Vault sign-in methods, or a Google key name with a version stops the start with exit 78 and a message. `node server.js config` shows the service, the key and the kind of credential, never a credential.

## 5. At start (D221)

1. The configuration loads. If any master key value is `kms:…`, `masterKey` stays empty and `masterKeySpec` holds the values.
2. `withMasterKeys()` asks the service to unwrap them, all at once, before any module, database pool or listener starts. On success it logs `master key unwrapped` with the service, the key name, the resulting key id and the time taken.
3. On failure the process exits with the service's own reason:
   - **69 (`EX_UNAVAILABLE`)** when the service could not be reached, or answered 429 or 5xx, five times over about 15 seconds (1, 2, 4 and 8 s apart). A supervisor (systemd, Kubernetes, Passenger) starts it again later.
   - **78 (`EX_CONFIG`)** when the service refused (a wrong role, a missing permission, a deleted key) or the value is not a wrapped 32-byte key. Retrying will not help, so FiberCore does not retry.

**Which commands unwrap:**

- `migrate` never unwraps: migrations read no secret, so the migration Job needs no access to the key store.
- `config` does unwrap, which makes it a quick end-to-end check of the key store settings.
- With `FC_API_PROCESSES` above 1, each process unwraps for itself. The key is never passed between processes.

Every endpoint must use HTTPS. Plain HTTP is accepted only for localhost (a local Vault Agent, tests). Redirects are refused.

## 6. `kms-wrap`, migrating, and rotating (D222)

```sh
# An existing key: wrap the same key; nothing needs re-encrypting.
FC_KMS=aws-kms FC_KMS_KEY=alias/fibercore AWS_REGION=eu-west-1 \
  node server.js kms-wrap < master-key.txt
# kms:AQICAHh…   -> set as FC_MASTER_KEY, then remove the plain key everywhere
```

`kms-wrap` needs only the `FC_KMS` settings, not the database. It reads the plain key on standard input, so the key never appears in a process listing or in shell history. It unwraps the result once to check it before printing.

`kms-wrap --new` makes a new random key that exists only wrapped. It prints a warning: if the service loses its key, the stored secrets are lost with it. Use it only where the service's own key backup is trusted, and otherwise keep an offline copy of the plain key (`keygen`, then `kms-wrap`).

**Common cases:**

- **Moving from a plain key to a key store:** wrap the same key. Restart. Nothing else changes, and backups keep working.
- **Rotating the key store's key** (Vault `transit/keys/<k>/rotate`, AWS automatic rotation, a new Google or Azure key version): nothing to do. Values wrapped with older versions still unwrap while the service keeps those versions. Run `kms-wrap` again to move to the newest version.
- **Rotating FiberCore's master key** (FC-P10-013):
  1. `keygen`, then `kms-wrap` the new key.
  2. Set it as `FC_MASTER_KEY` and put the old wrapped value in `FC_MASTER_KEY_PREVIOUS`.
  3. Run `rotate-key`.
- **Moving to another key store:** wrap the same key with the new service, then switch `FC_KMS` and `FC_KMS_KEY`.

`backup-decrypt` and `restore` accept wrapped keys too. Restoring on another machine therefore needs access to the same key store, or a plain copy of the key.

## 7. Kubernetes (D223)

The chart gains:

- **`serviceAccount`** (`create`, `name`, `annotations`, `automountToken`):
  - EKS IRSA reads `eks.amazonaws.com/role-arn`.
  - GKE Workload Identity reads `iam.gke.io/gcp-service-account`.
  - AKS Workload Identity reads `azure.workload.identity/client-id`, plus the `azure.workload.identity/use: "true"` pod label, which goes in `workloads.<name>.podLabels`.
  - Vault's Kubernetes sign-in needs the token mounted: `automountToken: true`.
  - By default nothing changes: the namespace's default account, with no token.
- **`secrets.kms`** (values) and **`secrets.keys.kms`** (with `existingSecret`), for the three credentials that can be files: `FC_VAULT_TOKEN`, `FC_VAULT_SECRET_ID` and `AZURE_CLIENT_SECRET`. They are mounted like the other secrets, as `<NAME>_FILE`. The schema refuses them, and `VAULT_TOKEN`, in `env`.
- **The migration Job** runs as a pre-install hook, before a chart-created service account exists, and needs no key store. It keeps the default account with no token.

The other settings (`FC_KMS`, `FC_KMS_KEY`, `VAULT_ADDR`, `AWS_REGION` and so on) are ordinary `env` values.

```yaml
env:
  FC_KMS: aws-kms
  FC_KMS_KEY: arn:aws:kms:eu-west-1:111122223333:key/…
serviceAccount:
  create: true
  annotations: { eks.amazonaws.com/role-arn: arn:aws:iam::111122223333:role/fibercore }
secrets:
  existingSecret: fibercore        # FC_MASTER_KEY holds the kms:… value
```

## 8. Not in this step (D224)

| Not included | Instead |
|---|---|
| Google `external_account` files (workload identity federation from outside Google Cloud) | A service-account key, or run in Google Cloud |
| AWS shared config and profile files (`~/.aws`), IAM Identity Center | Environment variables or an instance, task or pod role |
| Vault TLS-certificate, LDAP and other sign-in methods; Vault Agent auto-auth | A token file kept by Vault Agent (`FC_VAULT_TOKEN_FILE`) covers every method Vault Agent supports |
| PKCS#11 hardware security modules | Vault, or the cloud HSM tiers (AWS CloudHSM-backed keys, Google Cloud HSM, Azure Managed HSM) through the same adapters |

## 9. Web UI and API

No change. The master key and the key store are server settings, and they never pass through the API.

## 10. How it was verified (D225, D226)

| Check | What it proves |
|---|---|
| Unit: configuration (`kms.test.ts`) | Every rule in §4–5: unknown service, missing key, two Vault sign-ins, HTTPS, the region, the Google key name, the Azure URL, a `kms:` value without `FC_KMS`; config shows the service but no credential |
| Unit: Signature Version 4 | Equal to botocore on the three requests in §3 |
| Unit: AWS against a stand-in that checks every signature | Access key, EKS Pod Identity container credentials and IMDSv2 all round-trip. The encryption context is on every call. A wrong secret is refused with AWS's `InvalidSignatureException` |
| Unit: Google | The service-account JWT is verified with the public key, and the metadata server is used without a key file. AAD is on every decrypt. Two 503s are retried at 1 s and 2 s |
| Unit: Azure | Client secret, workload identity and App Service identity all work. A value wrapped with version 1 still unwraps after a key rotation, and new wraps use version 2. A wrong secret shows Entra ID's reason |
| Unit: Vault | Kubernetes sign-in with the namespace on every call. A token file is re-read after renewal. A 403 is not retried. An unreachable Vault is retried 4 times and reported as unreachable |
| Unit: keyring | Plain and wrapped values mix. A value that does not unwrap to 32 bytes is refused |
| Release check against **Vault 2.2.3** (a real dev server) | AppRole with a least-privilege policy. `kms-wrap` of the release's key, then a Transit key rotation. `key-status --check` proves the unwrapped key opens every stored value. The server starts and logs the unwrap. `config` never prints the key. A wrong role exits 78, and a stopped Vault exits 69 after the retries |
| Release check against **moto 5.2.7** (an AWS KMS emulator) | The same sequence with AWS KMS; also checked by hand with a web identity (STS `AssumeRoleWithWebIdentity`) |
| Chart check | The service account with its annotations, the token switch, a credential file from values or an existing Secret, the migration Job without the account, and no change by default |

These release checks run when `vault` or `moto_server` is on the PATH, and are reported as skipped otherwise.

**Not yet run against real AWS, Google Cloud or Azure accounts.** The adapters follow the published APIs and are checked against stand-ins, an emulator and botocore. Before production, run `node server.js config` once on the target platform: it unwraps the key and reports the service's own error if anything is missing.

## 11. Decisions

| ID | Decision |
|---|---|
| D218 | A key management service wraps the master key, not each data key: `FC_MASTER_KEY` and `FC_MASTER_KEY_PREVIOUS` values may be `kms:<ciphertext>`, unwrapped once per process at start and kept in memory as before. Secrets are still opened locally, so device work never waits on the service and an outage only delays new starts. Plain and wrapped values can be mixed. |
| D219 | `FC_KMS` = `vault-transit`, `aws-kms`, `gcp-kms` or `azure-keyvault`, with `FC_KMS_KEY`, through each service's REST API with `fetch` and `node:crypto` only (no SDK, +29 KiB). Each binds the wrapped key to its use (AWS encryption context, Google AAD, the Transit key, the Azure key version). AWS Signature Version 4 is checked against botocore. |
| D220 | Credentials come from each platform's usual sources and variable names (§4); workload identity is recommended, so no credential is stored. Settings are validated at configuration load (exit 78); credentials are never shown; token files are read at each use. |
| D221 | The master key is unwrapped right after the configuration loads, before anything starts. Network errors, 429 and 5xx are retried at 1, 2, 4 and 8 s, then the process exits 69; a refusal or a bad value exits 78 at once. Success is logged with the key id. `migrate` never asks the key store; `config` does, as a check. Every endpoint is HTTPS except localhost, and redirects are refused. |
| D222 | `node server.js kms-wrap [--new]` wraps a key read on standard input (or a new one) and checks the round trip before printing; it needs no database. Moving to a key store wraps the same key, so nothing is re-encrypted; rotating the service's key needs nothing; rotating the master key follows FC-P10-013 with wrapped values. `backup-decrypt` and `restore` accept wrapped keys. |
| D223 | The Helm chart adds `serviceAccount` (`create`, `name`, `annotations`, `automountToken`) for workload identity and Vault's Kubernetes sign-in, and `secrets.kms` / `secrets.keys.kms` for `FC_VAULT_TOKEN`, `FC_VAULT_SECRET_ID` and `AZURE_CLIENT_SECRET` as files; the schema refuses those in `env`. The migration Job keeps the default account with no token. Defaults are unchanged. |
| D224 | Left out: Google `external_account` files, AWS profile files and IAM Identity Center, Vault sign-in methods other than token, AppRole and Kubernetes (a Vault Agent token file covers the rest), and PKCS#11 hardware modules (§8). |
| D225 | The adapters are verified by unit tests against stand-ins that check what each service checks, by Signature Version 4 vectors from botocore, and by release checks against a real Vault and the moto AWS KMS emulator when installed. They have not run against real AWS, Google Cloud or Azure accounts: `node server.js config` on the target platform is the first check. |
| D226 | The chart check covers the service account, the token switch and the credential files, and that defaults are unchanged. |
