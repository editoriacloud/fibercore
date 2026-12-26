# FiberCore OSS — progress

Where the project stands, what works today, how it was verified, and what comes next.
Updated at every step. Last update: **2026-12-26, Phase 10 step 15** (version `0.9.0-dev`).

## 1. Summary

FiberCore is a working, self-contained fibre network management platform. It runs from one artefact (`server/dist/`, 16 MB, no native add-ons) on cPanel, plain Linux, Docker and Kubernetes, with PostgreSQL as its only required service.

**Built and verified end to end:** first-run setup, sign-in with two-step verification and single sign-on (OpenID Connect), OLT onboarding by wizard, inventory, ONU discovery and one-dialog authorization with a command preview and automatic rollback, auto-authorization rules, service templates, ONU operations (edit, reboot, enable or disable, bulk jobs), telemetry with signal history, alarms and incident correlation, config backups with diff, the documented fibre plant (ODN trees, cables, splices, panels, traces), stock and technicians, map and a technician phone view, reports, users, roles and API keys, remote collectors that poll and configure OLTs on private networks (each with an enrolled key that signs its requests), signed webhooks, realtime events, a tamper-evident audit log, master-key rotation while running, the REST API with an OpenAPI 3.1 contract, Swagger UI and a typed SDK, and the full documentation set.

**Two vendor drivers that configure devices:**

- Huawei MA5600/MA5800, over SSH or Telnet;
- ZTE ZXA10 C300/C320 and C600, over SSH or Telnet, `experimental` until checked on real devices.

They run side by side in one fleet through the same API, templates and screens. A generic SNMP driver adds read-only monitoring of any OLT.

## 2. Phases

| Phase | What | Status | Document |
|---|---|---|---|
| 1 | Market research and architecture recommendation | Approved | [FC-P1-001](docs/phase-1/01-market-research-and-architecture.md) |
| 2 | Software Requirements Specification | Approved | [FC-P2-001](docs/phase-2/01-software-requirements-specification.md) |
| 3 | Database design, ER diagrams, reference DDL | Approved | [FC-P3-001](docs/phase-3/01-database-design.md) |
| 4 | API design, OpenAPI 3.1 contract | Approved | [FC-P4-001](docs/phase-4/01-api-design.md) |
| 5 | Driver design and driver SDK | Approved | [FC-P5-001](docs/phase-5/01-driver-design.md) |
| 6 | UI/UX design and clickable prototype | Approved | [FC-P6-001](docs/phase-6/01-ui-ux-design.md) |
| 7 | Deployment design and deploy templates | Approved | [FC-P7-001](docs/phase-7/01-deployment-design.md) |
| 8 | Backend, modules 1–8: platform core, identity and access, audit, inventory, drivers, provisioning and discovery, telemetry and faults, backups/webhooks/search/ODN/reports/collector | Approved | [docs/phase-8/](docs/phase-8/) |
| 9 | Web UI, increments 1–4: operations, configuration, administration, field and network | Approved | [docs/phase-9/](docs/phase-9/) |
| 10.1 | Complete API contract, Swagger UI, generated SDK | Approved | [FC-P10-001](docs/phase-10/01-api-contract.md) |
| 10.2 | Physical plant and stock | Approved | [FC-P10-002](docs/phase-10/02-physical-plant-and-stock.md) |
| 10.3 | The documentation set (manuals, BRD, diagrams) | Approved | [FC-P10-003](docs/phase-10/03-documentation-set.md) |
| 10.4 | Whole-system verification and hardening | Approved | [FC-P10-004](docs/phase-10/04-verification-and-hardening.md) |
| 10.5 | ZTE ZXA10 driver, driver settings validated against the driver's schema | Approved | [FC-P10-005](docs/phase-10/05-zte-driver.md) |
| 10.6 | Load test at the G6 size (500 OLTs, 100,000 ONUs), with the fixes it found | Approved | [FC-P10-006](docs/phase-10/06-load-test.md) |
| 10.7 | Read throughput: prepared statements, per-OLT counts, shared dashboard reports | Approved | [FC-P10-007](docs/phase-10/07-read-throughput.md) |
| 10.8 | Several API processes on one port (`FC_API_PROCESSES`), NFR-PERF-002 met | Approved | [FC-P10-008](docs/phase-10/08-multi-process-api.md) |
| 10.9 | Polling and configuring OLTs through remote collectors | Approved (D177–D183) | [FC-P10-009](docs/phase-10/09-remote-collector-polling.md) |
| 10.10 | Helm charts for Kubernetes (core and collector), schema wait for external migrations | Approved | [FC-P10-010](docs/phase-10/10-helm-chart.md) |
| 10.11 | Single sign-on with OpenID Connect: per-tenant providers, group-to-role mapping, enforced SSO | Approved | [FC-P10-011](docs/phase-10/11-single-sign-on.md) |
| 10.12 | Pinned collector keys: each collector enrolls an Ed25519 key and signs every request, so a stolen token alone is refused | Approved | [FC-P10-012](docs/phase-10/12-collector-keys.md) |
| 10.13 | Master-key rotation: `FC_MASTER_KEY_PREVIOUS`, `rotate-key` and `key-status`, online and resumable, backups included | Approved | [FC-P10-013](docs/phase-10/13-master-key-rotation.md) |
| 10.14 | External key stores: the master key wrapped by Vault Transit, AWS KMS, Google Cloud KMS or Azure Key Vault, unwrapped at start with workload identity; `kms-wrap` | Approved | [FC-P10-014](docs/phase-10/14-external-key-stores.md) |
| 10.15 | Field recordings and driver certification: `driver-record` (read-only, anonymised), `driver-replay`, recordings as fixtures, `certified` earned from two real devices, generated support matrix | **Proposed** (D227–D234) | [FC-P10-015](docs/phase-10/15-field-recordings.md) |

The [decision log](docs/decisions.md) holds all 234 decisions: D1–D226 are approved and D227–D234 are proposed.

## 3. Verification

All of these ran on 2026-12-26 against the code in this commit.

| Check | Command | Result |
|---|---|---|
| Unit and integration tests | `npm test` (with `FC_TEST_DATABASE_URL`) | Server **210/210** (real PostgreSQL, row-level security, as a non-superuser), driver SDK **44/44**, drivers **26/26** (Huawei 10, ZTE 11, recordings 5), SDK **6/6**, web **36/36** |
| Type checks | `npm run typecheck` | Clean in all five packages |
| API document | `npx @redocly/cli@1 lint` | Valid; a contract test checks that every served route is documented |
| Browser checks: every page in light, dark and phone layouts, and every flow | `node apps/web/test/e2e.mjs --authorize --changes --wizard … --zte … --admin --hook … --field --plant --sso` | **174/174** with two Huawei simulators and one ZTE simulator |
| Load test at the G6 size: 500 simulated OLTs (400 Huawei, 100 ZTE), 100,005 ONUs | `node server/load/run.mjs …` ([FC-P10-006](docs/phase-10/06-load-test.md)) | Onboarded in 82 s; all OLTs polled, longest gap between status polls 129 s (target 150 s); reads p95 60 ms, p99 83 ms while polling; ingestion 77,000 rows/s. Mixed-read throughput 543 req/s on one shared 4 vCPU host (target 1,000 with PostgreSQL on its own node): **not met** |
| Read throughput, API process alone on the G6 database | `burst.mjs` and per-endpoint runs ([FC-P10-007](docs/phase-10/07-read-throughput.md)) | Mixed reads **705–713 req/s** (from 543), one ONU 2,264–2,852, OLT list 450–516 (from 233), dashboard reports 3,114 req/s at p95 32 ms (from 34 req/s at 3.3 s). One API process is now bound by its own CPU core |
| Several API processes on one port | `FC_API_PROCESSES=1…4`, API alone ([FC-P10-008](docs/phase-10/08-multi-process-api.md)) | Mixed reads **747 / 990 / 1,119 / 1,248 req/s** with 1 / 2 / 3 / 4 processes on the shared 4 vCPU host: NFR-PERF-002 (1,000) **met** from 3. At full size with `FC_API_PROCESSES=2` and all roles: 500 of 500 OLTs polled, longest gap 129.9 s, reads p95 49 ms while polling, no database errors |
| Polling through a remote collector | Integration test and a release check with a real `FC_ROLE=collector` process ([FC-P10-009](docs/phase-10/09-remote-collector-polling.md)) | Sync, poll and connection test through the collector; credentials only sealed in the database; restart and revocation handled. Status poll 422 ms direct, 457 ms through a collector (simulator, same host) |
| Release verification against the built artefact | `FC_VERIFY_DOCKER=0 npm run verify` | **ALL CHECKS PASSED**, 19/19 end-to-end |
| Helm charts (core and collector) | `verify.sh` step 4: `helm lint`, `kubeconform -strict` (Kubernetes 1.29), [`verify-chart.mjs`](server/deploy/helm/verify-chart.mjs) ([FC-P10-010](docs/phase-10/10-helm-chart.md)) | Both charts lint clean; 23 rendered resources valid (with the collector chart in both key modes); 11/11 render-and-run checks: pods wait for the migration Job then pass every probe, `helm test` passes, a collector pod connects to the API, SIGTERM exits 0 in both migration modes. **Not yet installed on a real cluster** |
| Single sign-on | Integration tests and the release and browser checks against a test OpenID Connect provider that signs real tokens ([FC-P10-011](docs/phase-10/11-single-sign-on.md)) | Sign-in by button and by email domain, account linking and creation, group-to-role mapping, provider MFA, key rotation, forged and replayed responses refused, enforced SSO, `sso-disable`. **Not yet run against a commercial provider** |
| Pinned collector keys | Integration and unit tests, the release check with a key from `collector-keygen`, the chart check and the browser check ([FC-P10-012](docs/phase-10/12-collector-keys.md)) | A token alone, another key, a forged enrollment, a stale, replayed or changed request and another endpoint's signature are all refused; the refused key is shown and audited; *New token* forgets the key; the chart keeps the key across restarts and refuses to render without a key store |
| Master-key rotation | Unit and integration tests, the release check with `rotate-key` on the artefact, the chart check ([FC-P10-013](docs/phase-10/13-master-key-rotation.md)) | Every declared value (credentials, webhook secrets, MFA, SSO, signing keys, connection-test input, backup headers) moves to the new key in batches and then opens with the new key alone; a second run does nothing; a value no held key opens is reported and never overwritten; no undeclared sealed column holds data; the server starts on the new key alone |
| External key stores | Unit tests against stand-ins for Google Cloud KMS, Azure Key Vault, AWS KMS and Vault that check tokens, signatures and bound context; AWS signatures equal to botocore's; release checks on the artefact against a real Vault 2.2.3 and the moto 5.2.7 AWS KMS emulator; the chart check ([FC-P10-014](docs/phase-10/14-external-key-stores.md)) | `kms-wrap` then start on the wrapped key alone (after a Vault key rotation); `key-status --check` proves it is the same key; a refusal exits 78, an unreachable service 69 after 15 s of retries, and `migrate` runs without the service. Every credential source of the four services round-trips. **Not yet run against real AWS, Google Cloud or Azure accounts** |
| Field recordings | SDK and drivers tests, by hand against both simulators over SSH, a release check on the artefact ([FC-P10-015](docs/phase-10/15-field-recordings.md)) | Only read commands reach the device and SNMP SET never does; serials, descriptions, names, host names, secrets and addresses are replaced with same-shaped stand-ins and none is left; the anonymised recording reads the same; both simulator recordings replay identically through today's drivers; `certified` without two real-device recordings fails a test; the support matrix is current. **No real OLT recorded yet**, so every family keeps its level |
| Container image | `npm run verify` with Docker | **Not run in this environment** (no Docker) |

What `verify.sh` proves against the artefact, copied to an empty folder with no `node_modules`:

- two instances race to migrate, and exactly one applies the 29 migrations;
- scheduler leader failover takes 231 ms;
- Socket.IO works over long-polling and over WebSocket;
- the UI and the API document are served with their CSP: 225 operations, 155 paths;
- SIGTERM drains in-flight requests;
- restarting is a migration no-op, and idle memory is 132 MiB RSS;
- the API and worker roles can run split;
- with `FC_API_PROCESSES=3`, one port serves three API processes: long-polling sessions reach the process holding them, the login limit counts for the whole set, `/metrics` covers every process, and SIGTERM stops them all, cleanly even when sent the moment they are ready (five times in a row);
- realtime is fail-closed;
- bad configuration exits 78;
- `*_FILE` secrets work;
- a Passenger (cPanel) style load works;
- setup works through to a verified audit chain, single sign-on signs in through a test provider and `sso-disable` turns it off, and an OLT syncs both directly and through a separate collector process that enrolls a key from `collector-keygen`, while a token-only request is refused;
- `rotate-key` moves the database values and a backup header to a new key, `key-status --check` confirms it, and the server and `backup-decrypt` then work with the new key alone;
- `kms-wrap` wraps the release's key with a real Vault (AppRole, least-privilege policy) and with the moto AWS KMS emulator; the server starts on the wrapped key, a refusal exits 78 and an unreachable service 69, and `migrate` never needs the service;
- `driver-record` reads the ZTE simulator over SSH with read commands only and writes a recording without any of its serials or descriptions; `driver-replay` reads the same, and reports a changed result;
- `selftest` passes.

## 4. The system in numbers

| | |
|---|---|
| Database | 29 migrations, 111 tables in 13 schemas, 104 with forced row-level security per tenant |
| API | 225 operations on 155 paths served; 5 more designed and marked planned |
| Permissions and roles | 51 permissions, 11 built-in roles, plus custom roles with scopes |
| Webhook events | 52 event types, CloudEvents, HMAC-signed |
| Web UI | 25 pages, light and dark themes, phone layout, keyboard navigation |
| Code (TypeScript) | Server 13.1k lines, web UI 7.8k, driver SDK 2.3k, drivers 1.6k, typed SDK |
| Tests | 44 test files, 322 tests, 2 recordings replayed as fixtures, 174 browser checks, a fleet load test |
| Documentation | 51 documents, about 8,500 lines: design record per phase, 11 guides, decision log |

## 5. What is next

These features are designed but not built yet. The guides name them where a reader would look for them (D149). In order of business value:

1. **A load test with PostgreSQL on its own node** and on real OLTs at scale, when that hardware is available; the harness runs as is.
2. **The first real-device recordings**: an operator with a ZTE C300/C320/C600 or a Huawei MA5600/MA5800 runs `driver-record` ([Driver SDK guide](docs/guides/driver-sdk-guide.md) §9); two per family make it `certified`. Then **VSOL and other drivers** through the same SDK.
3. **Runtime driver install** and **declarative profiles**.
4. **ACS (TR-069) integration** for ONU configuration through an auto-configuration server.

## 6. Known limits today

- No driver family is `certified` yet: Huawei and ZTE are complete against their simulators and vendor documentation, and stay `experimental` until two real devices of each family are recorded with `driver-record` ([support matrix](docs/guides/support-matrix.md)). Other vendors are monitored read-only through SNMP.
- ZTE: SN authentication only (no password/LOID), no ONU factory reset, GPON only.
- The Helm charts are linted, schema-validated and their rendered commands run against the release (FC-P10-010 §8), but they have not been installed on a real Kubernetes cluster yet: do a staging install before production.
- Single sign-on is OpenID Connect only; SAML-only providers connect through a broker such as Keycloak (D193). It is verified against a test provider, not yet against Microsoft Entra ID, Google, Okta or Keycloak: use **Test** and a first sign-in when setting one up.
- External key stores are verified against a real Vault, an AWS KMS emulator and stand-ins, not yet against real AWS, Google Cloud or Azure accounts: run `node server.js config` once on the target platform (FC-P10-014 §10).
- The container image stage of `verify.sh` was not run in this environment. Run `npm run verify` where Docker is available before a production release.
- Scale is measured on simulators (FC-P10-006), not yet on 500 real OLTs. Read throughput is measured with PostgreSQL on the same 4 vCPU host as the API; the SRS reference puts it on its own node (FC-P10-008 §4).

## 7. Where to start

- Run it: [README quick start](README.md#quick-start-from-a-clone), then the [deployment guide](docs/guides/deployment-guide.md).
- Learn it: the [documentation index](docs/guides/README.md).
- Change it: the [developer guide](docs/guides/developer-guide.md) and the [testing guide](docs/guides/testing-guide.md).
- Deliverables: [`deliverables/`](deliverables/) holds the prebuilt release zip for cPanel and a source zip.
