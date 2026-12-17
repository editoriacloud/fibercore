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
npm install                 # installs the server's dependencies (server/)
npm run build               # builds the single-file server: server/dist/server.js

# A database owned by a normal (non-superuser) login:
sudo -u postgres psql -c "CREATE ROLE fibercore LOGIN PASSWORD 'change-me'" \
                      -c "CREATE DATABASE fibercore OWNER fibercore"

cp server/deploy/env.example .env
npm run keygen              # paste the output into FC_MASTER_KEY in .env
# edit DATABASE_URL in .env, and set FC_PUBLIC_URL=http://localhost:3000 for a local try

npm start                   # applies migrations, then listens on PORT (3000)
```

On first start the log prints a **setup token**; you can also get it with `npm run setup-token`.
Create the first company and administrator with it:

```bash
curl -s localhost:3000/api/v1/setup -H 'content-type: application/json' -d '{
  "setup_token": "<token>",
  "tenant": { "slug": "my-isp", "name": "My ISP" },
  "admin":  { "email": "admin@example.net", "display_name": "Admin", "password": "a long passphrase here" } }'
```

The answer contains an access token for the API. The web UI (Phase 6 design) will use the same endpoints.

Other ways to run it (cPanel/Passenger, systemd, Docker Compose, reverse proxies) are in the
[deployment design](docs/phase-7/01-deployment-design.md) with ready-made files in [`server/deploy/`](server/deploy/).
A prebuilt release (no build step, for cPanel uploads) is in [`deliverables/`](deliverables/).

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm run build` | Build `server/dist/` (the deployable artefact) |
| `npm start` | Run the server with `./.env` |
| `npm run migrate` | Apply database migrations only |
| `npm run keygen` | Print a new master key |
| `npm run setup-token` | Print the first-run setup token |
| `node server/dist/server.js audit-verify` | Check every tenant's audit hash chain (exit 1 if broken) |
| `node server/dist/server.js reset-password <email>` | Give a locked-out user a temporary password |
| `node server/dist/server.js backup` | Encrypted database dump to `data/backups` (needs `pg_dump`); `backup list`, `restore <file> --yes`, `backup-decrypt <file> <out>` |
| `node server/dist/server.js simulate-olt` | Run a simulated Huawei MA5800 on SSH port 2222 (user/password `admin`) to try FiberCore without hardware; set `FC_DEVICE_HOST_ALLOW=127.0.0.1` on the server to manage it |
| `npm test` | Unit and integration tests (set `FC_TEST_DATABASE_URL` to an empty database to include the database tests) |
| `npm run verify` | Full check: tests, end-to-end on the built artefact, container image (needs local PostgreSQL; Docker optional) |

## Repository layout

```text
fibercore/
├── package.json            one set of commands for the whole project
├── server/                 the FiberCore server (one artefact for every role)
│   ├── src/main.ts         composition root and CLI
│   ├── src/platform/       platform core: config, database + tenant isolation, jobs, outbox, realtime, crypto
│   ├── src/modules/        business modules (iam/, audit/, inventory/, jobs/, drivers/, then provisioning, ...)
│   ├── migrations/         the database schema (source of truth, applied in order)
│   ├── test/               unit and integration tests
│   ├── deploy/             Dockerfile, Compose, systemd, Caddy, nginx, env.example
│   └── verify.sh           full verification script
├── packages/driver-sdk/    OLT driver SDK: contracts, safe command builder, plan executor, CLI engine, simulator
├── packages/drivers/       drivers bundled with the server: Huawei SmartAX, generic SNMP
├── docs/                   design documents, one folder per phase, and the decision log
└── deliverables/           prebuilt release zip
```

## Status

Phases 1–7 (design) are approved; Phase 8 builds the backend one module at a time. With module 8 the backend is feature-complete for the MVP.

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
- [Architecture decision log](docs/decisions.md)
