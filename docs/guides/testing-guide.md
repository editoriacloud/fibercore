# FiberCore OSS — Testing Guide

| Field | Value |
|---|---|
| Document | FC-GUIDE-TST |
| Applies to | 0.9.0-dev |
| Audience | Developers and reviewers |
| See also | [Developer guide](developer-guide.md) |

Every change is checked at five levels. All of them run on a laptop with Node.js 22 and a local PostgreSQL; none needs an OLT.

| Level | Where | Runs with | Checks |
|---|---|---|---|
| 1. Unit and package tests | `packages/driver-sdk/test`, `packages/drivers/test`, `packages/sdk/test`, `apps/web/test/*.test.ts` | `npm test` | Command builder, CLI engine, plan executor and rollback, Huawei parsers and planner against the simulator, SDK client, UI logic, translation catalogs |
| 2. Server integration tests | `server/test/*.test.ts` | `npm test --prefix server` with a test database | Every module against real PostgreSQL with row-level security, as a non-superuser |
| 3. API contract | `server/test/openapi.test.ts`, Redocly lint, SDK freshness test | part of level 2; `npx -y @redocly/cli@1 lint` | Routes and the OpenAPI document agree (paths, methods, permissions); the generated SDK matches |
| 4. Artefact verification | `server/verify.sh` | `npm run verify` | Build, no native modules, end-to-end against the built `server.js` in an empty folder, and the Docker image and Compose stack when Docker is present |
| 5. Browser checks | `apps/web/test/e2e.mjs` | against a running server | Every page in light, dark and phone layouts with axe (WCAG 2.2 AA), console and CSP errors, horizontal overflow; user flows end to end |

## 1. Test database

Server tests need an **empty database owned by a non-superuser** (row-level security does not apply to superusers, so tests as a superuser would prove nothing):

```sh
sudo -u postgres psql -c "CREATE ROLE fc_test LOGIN PASSWORD 'x'" -c "CREATE DATABASE fc_test OWNER fc_test"
export FC_TEST_DATABASE_URL=postgres://fc_test:x@localhost/fc_test
npm test --prefix server                                   # all suites, one at a time
cd server && node --test --test-concurrency=1 test/plant.test.ts   # one suite
```

Without `FC_TEST_DATABASE_URL`, database suites are skipped (reported as skipped, not passed). The helpers in `server/test/helpers/` reset the schema, create tenants and users, and build an app instance with test routes; `oidc-idp.mjs` is a test OpenID Connect provider (discovery, JWKS with key rotation, signed ID tokens, client and PKCE checks) used by the SSO tests and the release and browser checks; `kms-fakes.mjs` stands in for Google Cloud KMS, Azure Key Vault and AWS KMS, checking tokens, signatures and bound context as the real services do. The release check also runs against a real Vault dev server and the moto AWS KMS emulator when `vault` or `moto_server` is on the PATH, and reports them as skipped otherwise. Recordings in `packages/drivers/recordings/` (FC-P10-015) are replayed by `packages/drivers/test/recordings.test.ts`: a driver change that reads a recorded device differently fails, and a recording from a real OLT is the best regression test there is.

## 2. What a server test should prove

For each endpoint or job, the established pattern (see `plant.test.ts`, `provisioning.test.ts`):

- the happy path, through HTTP (`app.inject`), with the real permission checks;
- validation: unknown fields and bad values give `422` with the field path;
- invariants enforced by the database give the right problem code (`409 duplicate_identifier`, `409 conflict`);
- **authorization:** a user without the permission gets `403`; a user scoped to another OLT or site cannot see or change the row;
- **tenant isolation:** another tenant sees nothing;
- concurrency: a stale `If-Match` gives `412`;
- side effects: the audit entry and the outbox event are written in the same transaction;
- device work: jobs against the Huawei simulator, including a failing step and its rollback.

Create test users with `must_change_password: false`, or every call answers "change your password first".

## 3. Simulator

`node server/dist/server.js simulate-olt --ssh-port 2222 --onus 300 [--chaos]` runs a simulated Huawei MA5800 over SSH (and Telnet with `--telnet-port`). It has boards, PON ports, SFPs, profiles, 300 ONUs (some LOS, offline or weak), 4 ONUs waiting for authorization, and `--chaos` changes an ONU's state every 15 seconds. Add it in the UI as an OLT at `127.0.0.1:2222` with user `admin`, password `admin`. `--vendor zte` runs a ZTE C320 instead: six cards (one offline), three ONUs (one in LOS), one waiting for authorization, T-CONT profiles and ONU types. Tests use the same simulators in-process.

The simulator keeps its SSH host key per port in `<data dir>/simulator/ssh_host_rsa_<port>.pem` (mode 0600; `--key-dir` to choose the folder), so restarting it does not trip FiberCore's pinned host key (D80, D154). `--new-host-key` makes a new one, as a replaced OLT would; clear the OLT's pinned key afterwards (`DELETE /olts/{id}/ssh-host-key`).

## 4. Browser checks

Start a server with a database and an administrator, then:

```sh
cd apps/web
FC_E2E_URL=http://localhost:3000 FC_E2E_EMAIL=admin@example.net FC_E2E_PASSWORD='…' \
  node test/e2e.mjs [--shots dir] [--authorize] [--changes] [--wizard 127.0.0.1:2223] [--zte 127.0.0.1:2224] [--admin --hook <url>] [--field] [--plant] [--sso]
```

Without flags it sweeps every page (light, dark, phone) for accessibility, console/CSP errors and overflow. The flags add flows: `--authorize` (preview and a real authorize), `--changes` (edit, bulk reboot, templates, rules, backups), `--wizard` (add an OLT through the wizard against a simulator), `--zte` (add a ZTE OLT against a `--vendor zte` simulator, the driver settings drawer, a T-CONT template, discovery and authorization), `--admin` (users, forced password change, roles, API keys, a collector enrolling its key and another key refused, webhooks with a receiver, audit, two-step sign-in with a real TOTP code), `--field` (fibre tree, map, field view), `--plant` (stock ledger, panels, splices, trace), `--sso` (single sign-on against a test OpenID Connect provider started inside the run: add and test a provider, sign in by button and by email, a refused sign-in, delete; the server needs `FC_PUBLIC_URL`). Flows clean up the data they create. `--shots` writes screenshots, which are the ones in `docs/phase-*/screens/`.

Playwright with Chromium is needed (`require('playwright')`).

The browser run leaves no test OLT behind (the wizard flow removes its OLT and imported ONUs through the API). When a check fails it reports what the page showed (alerts and form errors), the last browser console errors, and API requests of that step that failed or never finished, and with `--shots` saves `fail-<layout>-<check>.png`.

## 5. Full verification before a release

```sh
npm test                                  # all packages
npm run typecheck                         # TypeScript, every package, no emit
cd docs/phase-4/openapi && npx -y @redocly/cli@1 lint fibercore-v1.yaml && cd -
FC_VERIFY_DOCKER=0 npm run verify         # or with Docker available, drop FC_VERIFY_DOCKER=0
```

`verify.sh` needs a PostgreSQL role allowed to create databases (`FC_VERIFY_ADMIN_URL`) or `sudo -u postgres`. It builds the web UI and the server, runs the unit tests, copies `dist/` to an empty folder (no `node_modules` anywhere), and runs the end-to-end checks against the artefact as a non-superuser: two instances racing to migrate, scheduler failover, Socket.IO over long-polling and WebSocket, the UI and the API document served from the artefact with their CSP, graceful shutdown, restart and idle memory, split roles, fail-closed realtime, exit 78 on bad configuration, `*_FILE` secrets, a Passenger-style load, first-run setup through to a signed-in API call and a verified audit chain, and `selftest`. If `helm` is on the `PATH` (or `HELM=/path/to/helm`; skip with `FC_VERIFY_HELM=0`), it then lints both Helm charts, validates every rendered manifest with `kubeconform` when installed, and runs [`deploy/helm/verify-chart.mjs`](../../server/deploy/helm/verify-chart.mjs): the pods' commands exactly as the chart renders them (secret files, environment, ports), waiting for the migration Job, passing their probes, the `helm test` pod, a collector pod reporting to the API, and a clean SIGTERM, in both migration modes. It does not replace a real cluster; see [FC-P10-010](../phase-10/10-helm-chart.md) §6. The last line must be `== ALL CHECKS PASSED`.

## 6. Load test

[`server/load/run.mjs`](../../server/load/run.mjs) measures a running server against the SRS scale and performance targets with a simulated fleet (D160):

1. `simulate-olt --olts N --onus M` runs N OLTs on consecutive ports, with serial numbers unique across the fleet.
2. The harness onboards them through the API, waits for every OLT's first status poll, and soaks while the server's own scheduler polls and readers call the API.
3. It writes `report.md` and `report.json`: job run and wait times, the longest gap between status polls of an OLT (NFR-PERF-004), API latency per endpoint (NFR-PERF-001), burst throughput (NFR-PERF-002), CPU per component and database size.

`--readers 0` measures polling alone. [`server/load/ingest.mjs`](../../server/load/ingest.mjs) measures telemetry storage capacity (NFR-PERF-006). Run both against a database made for the test. Keep `--key-dir` the same across runs against the same OLTs, or FiberCore refuses the simulators' changed host keys, as it should. [FC-P10-006](../phase-10/06-load-test.md) has the procedure and the results at 500 OLTs and 100,000 ONUs.

## 7. Results of the current release

The figures for each step are in its write-up, and the latest full run is in [PROGRESS.md](../../PROGRESS.md#3-verification). At Phase 10 step 15: 210 server tests, 44 driver SDK, 26 driver, 6 SDK and 36 web tests; `npm run typecheck` clean in all five packages; the API document lints clean; 174 browser checks with every flag (`--authorize --changes --wizard --zte --admin --hook --field --plant --sso`); and `verify.sh` passing 19/19 end-to-end checks plus its Helm step (both charts linted, 23 rendered resources valid, 11/11 render-and-run checks). The load test at 500 OLTs and 100,000 ONUs is in [FC-P10-006](../phase-10/06-load-test.md), read throughput in [FC-P10-007](../phase-10/07-read-throughput.md), several API processes in [FC-P10-008](../phase-10/08-multi-process-api.md), polling through a remote collector in [FC-P10-009](../phase-10/09-remote-collector-polling.md), the Helm charts in [FC-P10-010](../phase-10/10-helm-chart.md), single sign-on in [FC-P10-011](../phase-10/11-single-sign-on.md), pinned collector keys in [FC-P10-012](../phase-10/12-collector-keys.md), master-key rotation in [FC-P10-013](../phase-10/13-master-key-rotation.md), external key stores in [FC-P10-014](../phase-10/14-external-key-stores.md), and field recordings in [FC-P10-015](../phase-10/15-field-recordings.md).
