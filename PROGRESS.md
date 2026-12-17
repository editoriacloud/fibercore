# FiberCore OSS — progress

Where the project stands, what works today, how it was verified, and what comes next.
Updated at every step. Last update: **2026-12-17, Phase 10 step 4** (version `0.9.0-dev`).

## 1. Summary

FiberCore is a working, self-contained fibre network management platform. It runs from one artefact (`server/dist/`, 16 MB, no native add-ons) on cPanel, plain Linux, Docker and Kubernetes, with PostgreSQL as its only required service.

**Built and verified end to end:** first-run setup, sign-in with two-step verification, OLT onboarding by wizard, inventory, ONU discovery and one-dialog authorization with a command preview and automatic rollback, auto-authorization rules, service templates, ONU operations (edit, reboot, enable or disable, bulk jobs), telemetry with signal history, alarms and incident correlation, config backups with diff, the documented fibre plant (ODN trees, cables, splices, panels, traces), stock and technicians, map and a technician phone view, reports, users, roles and API keys, signed webhooks, realtime events, a tamper-evident audit log, the REST API with an OpenAPI 3.1 contract, Swagger UI and a typed SDK, and the full documentation set.

**One complete vendor driver** (Huawei MA5600/MA5800 over SSH or Telnet), plus a generic SNMP driver for read-only monitoring of any OLT. The driver SDK is ready for more vendors; ZTE is next.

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
| 10.4 | Whole-system verification and hardening | **Proposed** (D153–D154) | [FC-P10-004](docs/phase-10/04-verification-and-hardening.md) |

The [decision log](docs/decisions.md) holds all 154 decisions: D1–D152 are approved and D153–D154 are proposed.

## 3. Verification

All of these ran on 2026-12-17 against the code in this commit.

| Check | Command | Result |
|---|---|---|
| Unit and integration tests | `npm test` (with `FC_TEST_DATABASE_URL`) | Server **160/160** (real PostgreSQL, row-level security, as a non-superuser), driver SDK **37/37**, drivers **10/10**, SDK **6/6**, web **35/35** |
| Type checks | `npm run typecheck` | Clean in all five packages |
| API document | `npx @redocly/cli@1 lint` | Valid; a contract test checks that every served route is documented |
| Browser checks: every page in light, dark and phone layouts, and every flow | `node apps/web/test/e2e.mjs --authorize --changes --wizard … --admin --hook … --field --plant` | **157/157**, twice in a row |
| Release verification against the built artefact | `FC_VERIFY_DOCKER=0 npm run verify` | **ALL CHECKS PASSED**, 14/14 end-to-end |
| Container image | `npm run verify` with Docker | **Not run in this environment** (no Docker) |

What `verify.sh` proves against the artefact, copied to an empty folder with no `node_modules`:

- two instances race to migrate, and exactly one applies the 23 migrations;
- scheduler leader failover takes 335 ms;
- Socket.IO works over long-polling and over WebSocket;
- the UI and the API document are served with their CSP: 212 operations, 145 paths;
- SIGTERM drains in-flight requests;
- restarting is a migration no-op, and idle memory is 117 MiB RSS;
- the API and worker roles can run split;
- realtime is fail-closed;
- bad configuration exits 78;
- `*_FILE` secrets work;
- a Passenger (cPanel) style load works;
- setup works through to a verified audit chain;
- `selftest` passes.

## 4. The system in numbers

| | |
|---|---|
| Database | 23 migrations, 107 tables in 13 schemas, 101 with forced row-level security per tenant |
| API | 212 operations on 145 paths served; 5 more designed and marked planned |
| Permissions and roles | 50 permissions, 11 built-in roles, plus custom roles with scopes |
| Webhook events | 52 event types, CloudEvents, HMAC-signed |
| Web UI | 23 pages, light and dark themes, phone layout, keyboard navigation |
| Code (TypeScript) | Server 11.7k lines, web UI 7.6k, driver SDK 1.9k, drivers 0.7k, typed SDK |
| Tests | 34 test files, 248 tests, 157 browser checks |
| Documentation | 35 documents, about 7,500 lines: design record per phase, 11 guides, decision log |

## 5. What is next

These features are designed but not built yet. The guides name them where a reader would look for them (D149). In order of business value:

1. **ZTE driver** (C300/C600). The CLI dialect is already in the driver SDK. This completes goal G1, a mixed-vendor fleet.
2. **Load test at the goal G6 size** (500 OLTs, 100,000 ONUs) with simulators, then tune polling and the API from the measurements.
3. **Polling through remote collectors.** Today a collector forwards SNMP traps and heartbeats; polling through it is planned (D106).
4. **VSOL and other drivers**, through the same SDK.
5. **Helm chart** (Kubernetes runs today from the documented rules).
6. **Single sign-on** (OIDC/SAML).
7. **Master-key rotation** and **external key stores**.
8. **Runtime driver install** and **declarative profiles**.

## 6. Known limits today

- Device changes are certified on Huawei only. Other vendors are monitored read-only through SNMP.
- The container image stage of `verify.sh` was not run in this environment. Run `npm run verify` where Docker is available before a production release.
- Not yet load-tested at the goal G6 size: see §5, item 2.

## 7. Where to start

- Run it: [README quick start](README.md#quick-start-from-a-clone), then the [deployment guide](docs/guides/deployment-guide.md).
- Learn it: the [documentation index](docs/guides/README.md).
- Change it: the [developer guide](docs/guides/developer-guide.md) and the [testing guide](docs/guides/testing-guide.md).
- Deliverables: [`deliverables/`](deliverables/) holds the prebuilt release zip for cPanel and a source zip.
