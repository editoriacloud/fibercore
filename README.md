# FiberCore OSS

API-first, vendor-neutral GPON/EPON fibre network management platform.

FiberCore is the network management layer between physical PON networks
(OLTs, ONUs, splitters, fibre) and external business software (billing, CRM,
ERP). It is **not** a billing system: everything outside network management
integrates through its public REST API and signed webhooks.

## Quick start (from a clone)

You need **Node.js 22.18+** and **PostgreSQL 15+**. Nothing else: there are
no native add-ons, and Redis and Docker are optional.

```bash
git clone <this repository> fibercore && cd fibercore
npm install                 # installs the server's and the web UI's dependencies
npm run build               # builds the web UI, then the single-file server: server/dist/ (UI in server/dist/public)

# A database owned by a normal (non-superuser) login:
sudo -u postgres psql -c "CREATE ROLE fibercore LOGIN PASSWORD 'change-me'" \
                      -c "CREATE DATABASE fibercore OWNER fibercore"

cp server/deploy/env.example .env
npm run keygen              # paste the output into FC_MASTER_KEY in .env
# edit DATABASE_URL in .env, and set FC_PUBLIC_URL=http://localhost:3000 for a local try

npm start                   # applies migrations, then listens on PORT (3000)
```

On first start the log prints a **setup token**; you can also get it with `npm run setup-token`.
Open `http://localhost:3000` and the web UI walks you through setup with it. The same works over the API:

```bash
curl -s localhost:3000/api/v1/setup -H 'content-type: application/json' -d '{
  "setup_token": "<token>",
  "tenant": { "slug": "my-isp", "name": "My ISP" },
  "admin":  { "email": "admin@example.net", "display_name": "Admin", "password": "a long passphrase here" } }'
```

The web UI uses exactly these endpoints; everything it does can also be scripted over the API.

Other ways to run it (cPanel/Passenger, systemd, Docker Compose, Kubernetes, reverse proxies) are in the
[deployment guide](docs/guides/deployment-guide.md), with ready-made files in [`server/deploy/`](server/deploy/).
All manuals (user, administrator, operations, security, developer, driver SDK, integration, testing) start at the
[documentation index](docs/guides/README.md).
A prebuilt release (no build step, for cPanel uploads) is in [`deliverables/`](deliverables/).

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm run build` | Build the web UI and `server/dist/` (the deployable artefact) |
| `npm run dev:web` | Web UI dev server with live reload, proxying the API to `FC_DEV_API` (default `http://localhost:3000`) |
| `npm start` | Run the server with `./.env` |
| `npm run migrate` | Apply database migrations only |
| `npm run keygen` | Print a new master key |
| `npm run setup-token` | Print the first-run setup token |
| `node server/dist/server.js audit-verify` | Check every tenant's audit hash chain (exit 1 if broken) |
| `node server/dist/server.js reset-password <email>` | Give a locked-out user a temporary password |
| `node server/dist/server.js backup` | Encrypted database dump to `data/backups` (needs `pg_dump`); `backup list`, `restore <file> --yes`, `backup-decrypt <file> <out>` |
| `node server/dist/server.js simulate-olt` | Run a simulated Huawei MA5800 on SSH port 2222 (user/password `admin`) to try FiberCore without hardware (`--vendor zte` for a ZTE C320; `--onus 300 --chaos` for a realistic, changing fleet; `--olts 500` for a load-test fleet); set `FC_DEVICE_HOST_ALLOW=127.0.0.1` on the server to manage it |
| `npm test` | Unit and integration tests (set `FC_TEST_DATABASE_URL` to an empty database to include the database tests) |
| `npm run typecheck` | TypeScript checks of every package (server, web, SDK, driver SDK, drivers) |
| `npm run verify` | Full check: tests, end-to-end on the built artefact, container image (needs local PostgreSQL; Docker optional) |

## Repository layout

```text
fibercore/
├── PROGRESS.md             where the project stands, verification results, what is next
├── package.json            one set of commands for the whole project
├── server/                 the FiberCore server (one artefact for every role)
│   ├── src/main.ts         composition root and CLI
│   ├── src/platform/       platform core: config, database + tenant isolation, jobs, outbox, realtime, crypto
│   ├── src/modules/        business modules (iam/, audit/, inventory/, jobs/, drivers/, then provisioning, ...)
│   ├── migrations/         the database schema (source of truth, applied in order)
│   ├── test/               unit and integration tests
│   ├── deploy/             Dockerfile, Compose, systemd, Caddy, nginx, env.example
│   └── verify.sh           full verification script
├── apps/web/               the web UI (React SPA), built into server/dist/public and served same-origin
├── packages/driver-sdk/    OLT driver SDK: contracts, safe command builder, plan executor, CLI engine, simulator
├── packages/drivers/       drivers bundled with the server: Huawei SmartAX, ZTE ZXA10, generic SNMP
├── packages/sdk/           TypeScript API client: types generated from the OpenAPI document
├── docs/                   guides/ (manuals: start at docs/guides/README.md), design documents per phase, decision log
└── deliverables/           prebuilt release zip
```

## Status

**Where the project stands, what is verified and what comes next: [PROGRESS.md](PROGRESS.md).**

Phases 1–7 (design), 8 (backend), 9 (web UI) and Phase 10 steps 1–12 are approved; step 13 is proposed.

- Phase 1 — [Market research & architecture recommendation](docs/phase-1/01-market-research-and-architecture.md) *(approved)*
- Phase 2 — [Software Requirements Specification](docs/phase-2/01-software-requirements-specification.md) *(approved)*
- Phase 3 — [Database design](docs/phase-3/01-database-design.md) + [reference DDL](docs/phase-3/ddl/) *(approved)*
- Phase 4 — [API design](docs/phase-4/01-api-design.md) + [OpenAPI 3.1 contract](docs/phase-4/openapi/fibercore-v1.yaml) *(approved)*
- Phase 5 — [Driver design](docs/phase-5/01-driver-design.md) + [Driver SDK](packages/driver-sdk/) *(approved)*
- Phase 6 — [UI/UX design](docs/phase-6/01-ui-ux-design.md) + [clickable prototype](docs/phase-6/prototype/index.html) *(approved)*
- Phase 7 — [Deployment design](docs/phase-7/01-deployment-design.md) + [deploy templates](server/deploy/) *(approved)*
- Phase 8 — Backend modules ([`server/`](server/)):
  - Module 1 — [Platform core](docs/phase-8/01-platform-core.md) *(approved)*
  - Module 2 — [Identity and access](docs/phase-8/02-iam.md) *(approved)*
  - Module 3 — [Audit](docs/phase-8/03-audit.md) *(approved)*
  - Module 4 — [Inventory](docs/phase-8/04-inventory.md) *(approved)*
  - Module 5 — [Driver runtime and the first driver family](docs/phase-8/05-drivers.md) *(approved)*
  - Module 6 — [Provisioning and discovery](docs/phase-8/06-provisioning.md) *(approved)*
  - Module 7 — [Telemetry and faults](docs/phase-8/07-telemetry-faults.md) *(approved)*
  - Module 8 — [Backups, webhooks, search, ODN, reports, realtime scope, collector](docs/phase-8/08-integration-odn-reports.md) *(approved)*
- Phase 9 — [Web UI, increment 1](docs/phase-9/01-web-ui.md) *(approved)*: setup, sign-in, dashboard, ONUs, ONU detail, authorize, OLTs, alarms and incidents, jobs
- Phase 9 — [Web UI, increment 2: configuration](docs/phase-9/02-configuration-ui.md) *(approved)*: add-OLT wizard, service templates, auto-authorization rules, config backups with diff, ONU edit, bulk actions
- Phase 9 — [Web UI, increment 3: administration](docs/phase-9/03-administration-ui.md) *(approved)*: users and roles, API keys, webhooks with delivery log, audit log with chain check and export, alarm thresholds and maintenance windows, my account with two-step sign-in
- Phase 9 — [Web UI, increment 4: field and network](docs/phase-9/04-field-network-ui.md) *(approved)*: documented PON trees with editing, fibre path and loss budget, map, technician phone view (installable app) with fresh optical readings, saved views and column chooser, French, Swahili and Arabic (right-to-left)
- Phase 10 — [API contract, reference and SDK](docs/phase-10/01-api-contract.md) *(approved)*: the OpenAPI document covers every route and is enforced by a test, Swagger UI at `/api/docs/`, the document at `/api/v1/openapi.json`, a TypeScript SDK ([`packages/sdk`](packages/sdk/README.md))
- Phase 10 step 2 — [Physical plant and stock](docs/phase-10/02-physical-plant-and-stock.md) *(approved)*: warehouses, technicians and a stock ledger (receive, transfer, issue, return, install, RMA, scrap) with stock linked to ONUs and SFPs by serial; patch-panel ports, splices and fibre traces; SFP modules as assets
- Phase 10 step 3 — [The documentation set](docs/phase-10/03-documentation-set.md) *(approved)*: [documentation index](docs/guides/README.md), BRD, deployment guide, operations, administrator and user manuals, security, developer, driver SDK, plugin/integration and testing guides, architecture diagrams
- Phase 10 step 4 — [Whole-system verification and hardening](docs/phase-10/04-verification-and-hardening.md) *(approved)*: every test suite, type checks of every package, the release verification and all browser flows in one run; fixes for ONU indexes used on the device by unmanaged ONUs, the simulator's host key and drawer focus
- Phase 10 step 5 — [ZTE ZXA10 driver](docs/phase-10/05-zte-driver.md) *(approved)*: C300/C320 and C600 over SSH or Telnet, side by side with Huawei; ONU types from the model catalogue; driver settings validated against the driver's schema and edited from the OLT page; a ZTE simulator
- Phase 10 step 6 — [Load test at the G6 size](docs/phase-10/06-load-test.md) *(approved)*: 500 simulated OLTs and 100,000 ONUs measured against the SRS targets with a reusable harness (`server/load/`); fixes for device connection latency, concurrent ONU import, poll scheduling, set-based telemetry writes and the alarm list; `FC_WORKER_CONCURRENCY`
- Phase 10 step 7 — [Read throughput](docs/phase-10/07-read-throughput.md) *(approved)*: prepared statements (`DATABASE_PREPARE`), per-OLT ONU and port counts kept by triggers, dashboard reports shared for a few seconds per scope (`FC_REPORT_CACHE_SECONDS`); mixed reads 543 → 710 req/s per API process, dashboard reports 34 → 3,114 req/s
- Phase 10 step 8 — [Several API processes on one port](docs/phase-10/08-multi-process-api.md) *(approved)*: `FC_API_PROCESSES=N` or `auto` runs N API processes and one jobs process under a supervisor, with long-polling routed to the process holding the session, shared login limits, merged `/metrics` and a split connection pool; mixed reads 747 → 1,248 req/s with 4 processes (NFR-PERF-002 met); polls and ONU state changes no longer change the edit version (no false 412s)
- Phase 10 step 9 — [Polling OLTs through remote collectors](docs/phase-10/09-remote-collector-polling.md): an OLT on a private network is polled, synced, backed up and provisioned through a collector that connects out only; drivers, plans and the audit stay in the core, the collector runs the device channels; credentials travel sealed to the collector's own key per session; Administration → Collectors page and a "Reach it through" choice for OLTs
- Phase 10 step 10 — [Helm charts for Kubernetes](docs/phase-10/10-helm-chart.md): `helm install` for the core (migration Job, secrets as files, hardened pods, traps, metrics) and for a remote collector next to the OLTs.
- Phase 10 step 11 — [Single sign-on](docs/phase-10/11-single-sign-on.md): sign in with Microsoft Entra ID, Google, Okta, Keycloak or any OpenID Connect provider; group-to-role mapping, provider MFA honoured, password sign-in off per provider, `sso-disable` break-glass.
- Phase 10 step 12 — [Pinned collector keys](docs/phase-10/12-collector-keys.md): each remote collector enrolls an Ed25519 key and signs every request, so a stolen token alone is refused; works through any TLS-terminating proxy; `collector-keygen` for Kubernetes Secrets.
- Phase 10 step 13 — [Master-key rotation](docs/phase-10/13-master-key-rotation.md): `FC_MASTER_KEY_PREVIOUS` plus `node server.js rotate-key` re-wraps every stored secret and backup header under a new key while FiberCore runs; `key-status --check` says when the old key can go.
- Phase 10 step 14 — [External key stores](docs/phase-10/14-external-key-stores.md): the master key can be wrapped by HashiCorp Vault, AWS KMS, Google Cloud KMS or Azure Key Vault (`FC_KMS`, `kms-wrap`), unwrapped once per start with the platform's workload identity, so no plain key or credential is stored.
- Phase 10 step 15 — [Field recordings and driver certification](docs/phase-10/15-field-recordings.md) *(proposed)*: `driver-record` reads a real OLT read-only and writes an anonymised recording; `driver-replay` replays it into the driver; two real-device recordings make a family `certified`, and the [support matrix](docs/guides/support-matrix.md) is generated from them.
- [Architecture decision log](docs/decisions.md)
