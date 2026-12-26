# FiberCore OSS — Phase 10 step 13: master-key rotation

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-013 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed** (D210–D217) |
| Date      | 2026-12-26 |
| Inputs    | FC-P7-001 §11.2 (envelope encryption; rotation planned as `FC_MASTER_KEY_PREVIOUS` plus `rotate-key`), FR-SYS-007, NFR-SEC-002, FC-P10-003 D149 (guides name the gap), FC-P10-010 (Helm chart) |
| Artifacts | `Keyring` in [`crypto.ts`](../../server/src/platform/crypto.ts), `masterKeys()` in [`config.ts`](../../server/src/platform/config.ts), [`keyrotation.ts`](../../server/src/platform/keyrotation.ts), `FcModule.sealed` in [`modules.ts`](../../server/src/platform/modules.ts), the declarations in the inventory, IAM, webhooks, drivers and config modules, `rewrapBackup()` in [`dbbackup.ts`](../../server/src/modules/config/dbbackup.ts), the `rotate-key` and `key-status` commands in [`main.ts`](../../server/src/main.ts), the [Helm chart](../../server/deploy/helm/fibercore/) values, tests in [`keyrotation.test.ts`](../../server/test/keyrotation.test.ts), [`crypto.test.ts`](../../server/test/crypto.test.ts) and [`config.test.ts`](../../server/test/config.test.ts), the release check in [`verify/e2e.mjs`](../../server/verify/e2e.mjs) and the chart check in [`verify-chart.mjs`](../../server/deploy/helm/verify-chart.mjs) |

---

## 1. Why this step

Every stored secret is sealed with envelope encryption (FC-P7-001 §11.2):

- each value has its own random data key, which encrypts it with AES-256-GCM;
- the master key (`FC_MASTER_KEY`) wraps that data key;
- the value records the id of the wrapping key (`kid`, 8 hex characters).

The design always meant to support replacing the master key. Until this step, though, every place that opened a value knew only one key. A new key meant re-entering every OLT password, rotating every webhook secret and asking every user to set up two-step sign-in again (operations manual §4.4). The security guide listed this as a known limit.

**After this step:**

- `FC_MASTER_KEY_PREVIOUS` lets a process open values sealed with older keys.
- `node server.js rotate-key` re-wraps every stored value under the current key while FiberCore keeps running.
- `node server.js key-status` shows which key wraps what, and tells you when the old key can be removed.

Secrets are never decrypted to disk and never re-encrypted: only the wrapped data keys change.

## 2. One keyring for every sealed value (D210)

Seven call sites built their own one-key map: credentials, MFA, SSO, signing keys, webhooks, connection tests and backups (`new Map([[keyId(master), master]])`). They are replaced by one type, `Keyring`:

| Member | What it does |
|---|---|
| `current`, `kid` | The key that seals, and its id |
| `keys`, `kids` | Every key held (current first): the ones that open |
| `seal(text, context)` | Seals with the current key |
| `open(sealed, context)` | Opens with whichever held key wrapped the value |
| `rewrap(sealed, context)` | Returns the value re-wrapped under the current key, `null` if it already is, and throws if no held key opens it |

The configuration builds the keyring from:

- `FC_MASTER_KEY` (or `_FILE`): the current key, as before;
- `FC_MASTER_KEY_PREVIOUS` (or `_FILE`): one or more older keys, separated by commas or new lines. They open values but never seal one.

Both are validated when the configuration loads: a bad key stops the start with exit code 78 and a message. Both are redacted from `node server.js config`.

**Why one type:** a key held in one module and forgotten in another would make a rotation half work. With one type there is one place to get right, and a later external key store (§8) replaces it without touching any module.

## 3. Modules declare where their sealed values live (D211)

The modules own their tables: by the module contract ([`modules.ts`](../../server/src/platform/modules.ts)) they never reach into each other's tables. So each module declares its sealed values in `FcModule.sealed`, next to the code that seals them, and uses the same exported context function for both:

| Module | Sealed values | Context (bound as AAD) |
|---|---|---|
| inventory | `inv.credential_set.secret_enc`, with `kek_id` kept in step | `inv.credential_set:<id>` |
| iam | `iam.mfa_factor.secret_enc` | `iam.mfa_factor:<id>` |
| iam | `iam.identity_provider.client_secret_enc` | `iam.identity_provider:<id>` |
| iam | `iam.signing_key.private_key_sealed` (jsonb) | `iam.signing_key:<kid>` |
| webhooks | `intg.webhook_secret.secret_enc` | `intg.webhook_secret:<endpoint id>` |
| drivers | `ops.job.input.sealed`: secrets typed for a connection test, kept until the job ends | `ops.job:olt.test_connection` |
| config | encrypted database backups in `FC_DATA_DIR/backups` (files) | `fibercore:db-backup:v1` |

The rotation code in the platform only reads these declarations.

**Safety net:** `key-status` also looks through the database for every column named `*_enc` or `*_sealed` that no module declares. If such a column holds values, it is listed, and `key-status --check` fails. Today `inv.onu.auth_secret_enc` and `ntf.channel.secret_enc` are reserved and always empty. A future change that starts writing to them without declaring them is caught by the integration test and by the check.

## 4. `rotate-key` (D212)

```sh
FC_MASTER_KEY=<new> FC_MASTER_KEY_PREVIOUS=<old> node server.js rotate-key
```

For each declared column, `rotate-key` does the following:

1. It selects up to 200 rows whose value is not under the current key, in key order, with `FOR UPDATE`, in one short system transaction.
2. For each row, it calls `Keyring.rewrap()`, which unwraps the data key with the old key and wraps it with the new one. The ciphertext and the context are untouched. It then updates the row, and `kek_id` where there is one.
3. It repeats until a batch comes back short. Then it moves to the backup files.

**Properties:**

- **Online.** Transactions are short and lock only their own rows, so the API, jobs and webhooks keep running. A request that is updating the same row waits a few milliseconds.
- **Idempotent and resumable.** Values already under the current key are skipped. A run that was stopped (Ctrl-C, a lost connection) is completed by running it again.
- **Never destructive.** A value that no held key opens is counted as *failed*, with its row id, and left exactly as it was. It is never deleted or overwritten.
- **Checked at the end.** `rotate-key` runs `key-status` afterwards. It exits 0 only if nothing is left under another key; otherwise it exits 1.
- **Audited.** Every tenant's audit trail gets a `system.master_key_rotated` entry with the new key id, the old key ids, and the counts re-wrapped, failed and remaining. Rotation changes the whole installation, so every tenant's chain records it.

`key-status [--check] [--json]` prints, for each location, how many values each key wraps. It flags keys the process does not hold, and says when the old key can be removed. With `--check` it exits 1 while anything remains, which suits a pipeline step or a monitoring probe.

## 5. Backups (D213)

An encrypted backup file has a one-line JSON header, which holds the sealed data key and its `kid`, followed by the encrypted dump.

- **Rotation** rewrites only the header: it writes a new file, streams the dump bytes into it unchanged, and renames the new file over the old one. The file keeps its modification time, so the backup schedule and retention are not affected.
- **`restore` and `backup-decrypt`** accept the keyring. A backup made with an older key is restored by listing that key in `FC_MASTER_KEY_PREVIOUS`. The error message names the backup's key id and the ids this process holds.
- **Copies made before the rotation** (off-host or offline) still use the old key. Keep the old key with them for as long as you keep the copies, or make a new backup after rotating. If you restore such a backup, its database values are under the old key too: restore with the old key in `FC_MASTER_KEY_PREVIOUS`, then run `rotate-key` again.

## 6. The procedure (D214)

**One process or one host** (cPanel, systemd, Docker Compose, `FC_API_PROCESSES` > 1 included: every process restarts together):

1. `node server.js keygen`. Store the new key next to the old one (password manager, sealed envelope).
2. Set `FC_MASTER_KEY` to the new key and `FC_MASTER_KEY_PREVIOUS` to the old one. Restart.
3. `node server.js rotate-key`.
4. `node server.js key-status --check` must report that nothing is left.
5. Remove `FC_MASTER_KEY_PREVIOUS`. Restart.

**Several hosts or replicas** (split roles, Kubernetes) restart one at a time. A process that still has only the old key cannot open what an updated process sealed with the new key. So add one step first:

0. Add the **new** key as `FC_MASTER_KEY_PREVIOUS` everywhere, keeping the old one as `FC_MASTER_KEY`, and roll out. Every process can now open both.

Then do steps 2–5. Step 2 swaps the two keys and rolls out again.

**Helm:** `secrets.masterKeyPrevious` (or `secrets.keys.masterKeyPrevious` with `existingSecret`) mounts the key as `FC_MASTER_KEY_PREVIOUS_FILE` in every pod. Run step 3 with `kubectl exec deploy/<release>-fibercore-api -- node server.js rotate-key`.

**When to rotate:**

- on a schedule your policy sets, for example yearly;
- when someone who could read the key leaves;
- at once if the key may have leaked.

A leaked key is a special case. Rotation keeps the secrets themselves, and someone who holds a copy of the database and the old key can still read them. So also change the OLT passwords and rotate the webhook secrets (operations manual §4.5).

## 7. Values derived from the key (D215)

Two values are not stored sealed. They are computed from the current key:

- **Pagination cursors** (HMAC). A cursor issued before the switch answers `invalid_cursor`, and the client starts the listing again. Cursors live for one listing, so carrying them over would add a second verification path for little gain.
- **The first-run setup token.** It matters only before the first administrator exists.

API access tokens are signed with the Ed25519 signing keys. Rotation re-wraps their private halves but does not change them, so signed-in users stay signed in.

## 8. External key stores (D216)

HashiCorp Vault, AWS KMS, GCP KMS and Azure Key Vault (FC-P7-001 §11.2, R2) are not part of this step. `Keyring` is the seam they plug into: an adapter supplies the current and older keys, or performs the wrap and unwrap itself. Rotation, status and every module stay as they are. This is listed as the next security item.

## 9. Web UI and API

No new screen or endpoint (one web fix found by the browser run is below). Rotation is an operator task on the server, done with the same CLI on every platform, and the key never passes through the API. The audit entry is visible on the Audit page, and the OpenAPI document is unchanged (225 operations on 155 paths).

## 10. How it was verified (D217)

| Check | What it proves |
|---|---|
| Unit: `crypto.test.ts` | The current key seals; every held key opens; `rewrap` moves only old values, refuses unknown keys, and still binds the context |
| Unit: `config.test.ts` | `FC_MASTER_KEY_PREVIOUS` parses lists and refuses bad keys, and the old key is redacted |
| Integration: `keyrotation.test.ts` | Values made through the API and services (an OLT credential, a webhook secret, MFA, SSO, signing keys, a connection-test job, a database backup) all move to the new key in batches of 2. A second run does nothing. Afterwards each one opens **with the new key alone**; `kek_id` follows; the backup still authenticates and keeps its time; the old key is refused with a clear message. No undeclared sealed column holds data. A value no held key opens is reported and never overwritten |
| Release check (`verify/e2e.mjs`) on the built artefact | A backup is taken. `key-status --check` passes with the old key and fails with the new key alone. `rotate-key` re-wraps the values and the backup header. `key-status --check --json` reports 0 remaining. `backup-decrypt` and a full server start work with the new key alone |
| Chart check (`verify-chart.mjs`) | `masterKeyPrevious`, from values or from an existing Secret, reaches every Deployment as `FC_MASTER_KEY_PREVIOUS_FILE`, and is absent otherwise |

### Also fixed: the ONU model in the web UI

The full browser run found a bug that predates this step. When an ONU matches a catalogue model, the API returns `model` as an object (`{id, vendor, model, device_type}`), as the OpenAPI document says. The web UI typed it as text and rendered it directly, so the ONU list and the ONU page failed to render as soon as such an ONU was listed. The type now follows the contract, and one helper (`onuModel()` in `lib/format.ts`, unit-tested) gives both pages the catalogue model or else the reported equipment id. The browser check passes 174/174. A direct check, with one ONU set to a catalogue model, shows it on both pages without an error.

## 11. Decisions

| ID | Decision |
|---|---|
| D210 | One `Keyring` type opens and seals every stored value: `FC_MASTER_KEY` seals, and `FC_MASTER_KEY_PREVIOUS[_FILE]` (a comma- or line-separated list) only opens. Both are validated at configuration load (exit 78) and redacted. It replaces seven duplicated one-key maps. |
| D211 | Each module declares its sealed columns and files (`FcModule.sealed`) with the same context function it seals with; the platform's rotation only reads the declarations. `key-status` lists any `*_enc`/`*_sealed` column holding values that no module declares, and `--check` fails on it. |
| D212 | `rotate-key` re-wraps only data keys, in batches of 200 rows in short system transactions with row locks, alongside live traffic. It is idempotent and resumable, never overwrites a value it cannot open, keeps `kek_id` in step, exits 1 while anything remains, and writes `system.master_key_rotated` to every tenant's audit trail. `key-status [--check] [--json]` reports which key wraps what. |
| D213 | Backups are rotated by rewriting the header line only, keeping the dump bytes and the file time. `restore` and `backup-decrypt` accept the keyring; restoring an older backup needs its key in `FC_MASTER_KEY_PREVIOUS`, then another `rotate-key`. |
| D214 | Procedure: new key current and old key previous, restart, `rotate-key`, `key-status --check`, remove the old key. With several hosts or replicas, first roll out the new key as previous everywhere. The Helm chart takes `secrets.masterKeyPrevious` / `secrets.keys.masterKeyPrevious`. A leaked key also needs device passwords and webhook secrets changed. |
| D215 | Pagination cursors and the setup token follow the current key; cursors issued before the switch answer `invalid_cursor`. Signing keys keep their private halves, so sessions survive a rotation. |
| D216 | External key stores (Vault and cloud KMS) are left for a later step behind the `Keyring` seam. |
| D217 | Rotation is verified by unit tests, an integration round trip over every declared value with the old key removed afterwards, the release check on the built artefact, and the chart check. |
