# FiberCore OSS — Architecture Decision Log

Approved and proposed decisions. Any change to an approved decision needs a new entry that supersedes it.

| ID | Date | Decision | Rationale (see) | Status |
|---|---|---|---|---|
| D1 | 2026-12-12 | PostgreSQL is the only supported database for v1. All SQL stays behind repositories, so a MySQL/MariaDB adapter for transactional data can be added later if there is demand. | P1 §7.1 | Approved |
| D2 | 2026-12-12 | Redis is optional. A `QueuePort` has two adapters: BullMQ (Redis) and a PostgreSQL-backed queue. Cache, rate-limit and pub/sub ports follow the same pattern. | P1 §7.2 | Approved |
| D3 | 2026-12-12 | ~~Prisma is used for transactional data.~~ (superseded by D18) Metrics use Kysely/raw SQL, native PostgreSQL partitioning by default, and TimescaleDB when it is detected. | P1 §7.3 | Approved |
| D4 | 2026-12-12 | cPanel is a supported small deployment tier (about 20 OLTs / 5,000 ONUs), running one process in the `all` role, with its limits documented. | P1 §7.4 | Approved |
| D5 | 2026-12-12 | ONU-side configuration goes through TR-069 via a GenieACS adapter running as a separate service, reached over its NBI API. Native TR-369 (USP) is on the roadmap. | P1 §7.5 | Approved |
| D6 | 2026-12-12 | Drivers are split into capability interfaces with a manifest. Provisioning follows intent → plan → apply → verify → rollback. | P1 §7.6 | Approved |
| D7 | 2026-12-12 | The remote collector is part of the core architecture. It is designed now and delivered in v0.3. | P1 §8.6 | Approved |
| D8 | 2026-12-12 | TypeBox schemas are the single source for validation, types and OpenAPI. | P1 §8.8 | Approved |
| D9 | 2026-12-12 | Apache ECharts is the charting library. | P1 §8.11 | Approved |
| D10 | 2026-12-12 | The repository is a pnpm workspaces + Turborepo monorepo. | P1 §8.4 | Approved |
| D11 | 2026-12-12 | MVP vendors are Huawei, ZTE and VSOL. | P1 §10 | Approved |
| D12 | 2026-12-12 | "OSS" means *Operations Support System*. The licence decision is deferred. Until it is made, runtime dependencies are limited to permissive licences (MIT, Apache-2.0, BSD, ISC), so every licensing option (proprietary, open core, Apache, AGPL) stays open. Copyleft components (for example GenieACS) may only run as separate services. | Owner: "proceed with the best way" | Approved (default) |
| D13 | 2026-12-12 | Multi-tenancy is built in from v1 (row-level security). Self-hosted single-tenant deployment means one tenant, so the same code also supports a hosted SaaS. | P1 §12 Q2 | Approved (default) |
| D14 | 2026-12-12 | Driver development uses recorded device fixtures and the SDK simulator. Real lab hardware is used to validate before each driver is released. | P1 §12 Q3 | Approved (default) |
| D15 | 2026-12-12 | The UI uses an i18n framework from day one. English ships at launch, and es, pt, fr, sw and ar (right-to-left) are next. | P1 §12 Q4 | Approved (default) |
| D16 | 2026-12-12 | Integrations are generic first: REST, webhooks, and TypeScript, PHP and Python SDKs. No billing vendor gets special treatment in the core. | P1 §12 Q5 | Approved (default) |
| D17 | 2026-12-12 | The product goal is to be **universal**: any vendor (through drivers), any PON technology (GPON, XG(S)-PON, EPON, 10G-EPON), any deployment target (cPanel → Kubernetes), and any business system (through the API). Every design decision is checked against this goal. | Owner directive | Approved |
| D18 | 2026-12-12 | SQL-first versioned migrations (built-in runner) and Kysely as the single data-access layer. Prisma is removed. This supersedes the "Prisma for transactional data" part of D3. | P3 §11 | Approved |
| D19 | 2026-12-12 | Telemetry retention profiles per deployment tier (`small`, `standard`, `large-native`, `timescale`), amending SRS FR-TEL-006 defaults. | P3 §7.5 | Approved |
| D20 | 2026-12-12 | Fuzzy search and tag filters run on the trigger-maintained `inv.search_doc` projection, which has no RLS, is restricted to the search module, and always takes an explicit tenant filter. | P3 §5.3–5.4 | Approved |
| D21 | 2026-12-12 | The logical PON tree is stored as an adjacency list plus a trigger-maintained closure table. | P3 §6.2 | Approved |
| D22 | 2026-12-12 | One PostgreSQL schema per bounded context, composite tenant FKs, and RLS forced on all tenant tables. | P3 §2, §5 | Approved |
| D23 | 2026-12-12 | JSON field naming is `snake_case` everywhere (API, events, DB), with no mapping layer. | P4 §3 | Approved |
| D24 | 2026-12-12 | Device-state changes are POST action sub-resources that return Jobs, with `wait`, `dry_run` and `Idempotency-Key`. | P4 §7–8 | Approved |
| D25 | 2026-12-12 | Collections use explicit, index-backed filter parameters and cursor pagination. Fuzzy text goes only through `/search`. No generic filter DSL. | P4 §5 | Approved |
| D26 | 2026-12-12 | Errors use RFC 9457 with a stable `code` and `urn:fibercore:problem:*` types. | P4 §6 | Approved |
| D27 | 2026-12-12 | Webhooks, WebSocket and SSE all use CloudEvents 1.0. Webhooks are signed with `FiberCore-Signature` (HMAC-SHA256 over `t.body`). | P4 §10 | Approved |
| D28 | 2026-12-12 | EdDSA JWT access tokens (15 min) plus rotating refresh tokens (HttpOnly cookie for browsers). Permissions are resolved server-side, not embedded in the token. | P4 §4 | Approved |
| D29 | 2026-12-12 | The OpenAPI document is generated from TypeBox and checked against the Phase 4 contract, with an `oasdiff` breaking-change gate in CI. | P4 §1, §11 | Approved |
| D30 | 2026-12-12 | Capability-based Driver SDK: manifest plus optional facets. The brief's 16 driver methods are mapped onto it (`BRIEF_METHOD_MAP`). | P5 §1, §6 | Approved |
| D31 | 2026-12-12 | Drivers return serialisable Plans with compensations. The core's PlanExecutor applies them with one writer per OLT, per-step persistence, reverse compensation, read-back verify and crash resume. | P5 §7 | Approved |
| D32 | 2026-12-12 | All device input passes typed SafeToken validators (reject, never escape); commands are built only with the `cmd` template; raw CLI is `olt:cli`-gated and audited. | P5 §13 | Approved |
| D33 | 2026-12-12 | SNMP bulk walks for telemetry, traps for fast state changes, CLI for configuration. Drivers decode vendor indexes; the core does rates and thresholds. | P5 §10 | Approved |
| D34 | 2026-12-12 | Declarative driver profiles (data only, same engine, validators and conformance suite) for long-tail and white-label OLTs. | P5 §12.4 | Approved |
| D35 | 2026-12-12 | Certification by recorded fixtures, simulator and conformance suite; families labelled certified / community / experimental; support matrix generated from code. | P5 §11 | Approved |
| D36 | 2026-12-12 | Drivers run in-process in worker/poller roles; first-party bundled, third-party admin-installed with integrity pinning; no runtime code download; out-of-process host deferred. | P5 §4.2 | Approved |
| D37 | 2026-12-12 | React 19 + Vite + TypeScript SPA (TanStack Router/Query/Table/Virtual, Radix primitives, Tailwind over CSS-variable tokens); AdminLTE-inspired layout built natively; static build served same-origin by Fastify. | P6 §12 | Approved |
| D38 | 2026-12-12 | Design tokens with chosen light and dark sets; reserved status palette with shape + label per level; validated chart palette; tenant branding limited to logo, name and one contrast-checked accent. | P6 §5 | Approved |
| D39 | 2026-12-12 | The URL holds all view state; saved views stored server-side; UI routes mirror API paths. | P6 §4.3 | Approved |
| D40 | 2026-12-12 | Device-unsupported actions visible but disabled with the capability reason; actions without permission not rendered. | P6 §8.3 | Approved |
| D41 | 2026-12-12 | No optimistic UI for device state: changes are jobs with live steps; dry-run preview for every plan; confirmation scaled to risk. | P6 §8.1–8.2 | Approved |
| D42 | 2026-12-12 | WCAG 2.2 AA for all screens from the MVP, enforced in CI (axe + keyboard e2e, light/dark/phone); every chart has a table view. Amends FR-UI-008. | P6 §10 | Approved |
| D43 | 2026-12-12 | The release is one bundled CommonJS `server.js` (esbuild) plus migrations and static UI, with no native addons and no install step; the same artefact goes into the tarball and the container image. | P7 §2 | Approved |
| D44 | 2026-12-12 | Coordination uses PostgreSQL only: advisory-lock migrations and scheduler leadership (with an `ops.lease` fencing token), `SKIP LOCKED` job claims, expiring leases for poller shards. Redis is optional. | P7 §7.3 | Approved |
| D45 | 2026-12-12 | Environment-only configuration with optional `.env` (real environment wins), `*_FILE` for every secret, all problems reported together, exit 78 on error. | P7 §5 | Approved |
| D46 | 2026-12-12 | cPanel strategy: Passenger-compatible start-up, keep-alive cron plus database-leased work, Socket.IO polling fallback, traps/syslog via the remote collector, PostgreSQL 15+ (external if needed). MySQL not supported. | P7 §6 | Approved |
| D47 | 2026-12-12 | The application's database login owns the database and is never a superuser (RLS stays in force); refused at start in production. | P7 §10.1 | Approved |
| D48 | 2026-12-12 | Forward-only, checksum-locked, expand/contract migrations; rollback is the previous app version; no automatic down-migrations. | P7 §10.2 | Approved |
| D49 | 2026-12-12 | Envelope encryption (AES-256-GCM, owner-bound AAD, re-wrap rotation) and scrypt password hashing use `node:crypto` only; master key backed up separately. | P7 §11.2 | Approved |
| D50 | 2026-12-12 | Container runtime image without npm or build tools, non-root, HEALTHCHECK, graceful SIGTERM, multi-arch; Kubernetes/Helm in R4 with a pre-upgrade migration Job. | P7 §7.2, §7.5 | Approved |
| D51 | 2026-12-16 | `ops.job` is the job queue: claimed with `SKIP LOCKED`, leased, fenced completion, one running job per OLT by unique index. Replaces the separate queue library assumed in P3 §8; a Redis claim path may be added behind the same API later. | P8-1 §6 | Approved |
| D52 | 2026-12-16 | All database access goes through `db.tenant()` / `db.system()`, which set the RLS context with `SET LOCAL` per transaction; no context-free query API. | P8-1 §3 | Approved |
| D53 | 2026-12-16 | Realtime authorizes in the handshake and is fail-closed; topic subscriptions (event types or subjects); per-tenant delivery with optional per-principal filter; best effort, reconciled by `sequence`. | P8-1 §8 | Approved |
| D54 | 2026-12-16 | Server code lives in `server/`; `server/migrations/` is the schema source of truth; `docs/phase-3/ddl/` is the frozen design reference. | P8-1 §2 | Approved |
| D55 | 2026-12-16 | Error catalogue adds `malformed_request`, `method_not_allowed`, `payload_too_large`, `unsupported_media_type`, `internal_error`. | P8-1 §4 | Approved |
| D56 | 2026-12-16 | The permission catalogue and the 10 built-in roles are defined in code and synced at start; built-ins read-only; tenants add custom roles. | P8-2 §4 | Approved |
| D57 | 2026-12-16 | Privilege-escalation guard: roles, assignments and API keys only carry permissions the actor holds tenant-wide; acting on a stronger user is refused; error `grant_exceeds_own` (422). | P8-2 §4 | Approved |
| D58 | 2026-12-16 | First-run setup only while no user exists, with a setup token = HMAC(master key, installation id) from the start-up log or `server.js setup-token`; error `setup_completed` (409). | P8-2 §4 | Approved |
| D59 | 2026-12-16 | Refresh tokens rotate on every use; reuse after a 10 s grace window revokes the whole session. | P8-2 §4 | Approved |
| D60 | 2026-12-16 | Restricted sessions (forced password change, required MFA not yet set up) answer 403 with an `action` field outside the endpoints that resolve them. | P8-2 §4 | Approved |
| D61 | 2026-12-16 | scrypt hashing with bounded concurrency (2 running, 50 queued, then 429) and a dummy hash for unknown accounts; confirms D49 scrypt in place of FR-IAM-001's argon2id. | P8-2 §4 | Approved |
| D62 | 2026-12-16 | Additive endpoints: `/auth/sessions`, `/auth/password`, `/auth/mfa/totp*`, `/setup`, `/users/{id}/mfa`, `/users/{id}/sessions`; CLI `setup-token` and `reset-password`. | P8-2 §4 | Approved |
| D63 | 2026-12-16 | Every `/api/v1` route declares `config.permission`; the server refuses to start otherwise (FR-IAM-014). | P8-2 §4 | Approved |
| D64 | 2026-12-16 | Audit entries from an HTTP hook for every non-GET request (including denied and failed), from services for security events, and from domain modules via `recordAudit(tx)` in their transaction; hook write failures are logged and counted. | P8-3 §7 | Approved |
| D65 | 2026-12-16 | The audit hash chain follows the sealer-assigned `seq`; canonical form, sealing and verification are SQL functions, exposed through the API and the `audit-verify` CLI. | P8-3 §7 | Approved |
| D66 | 2026-12-16 | Each sealing run logs the chain head as an external anchor against a full rewrite by a database administrator. | P8-3 §7 | Approved |
| D67 | 2026-12-16 | Partition maintenance at every start and hourly on the leader; `ModuleContext.periodic` for leader-only periodic tasks. | P8-3 §7 | Approved |
| D68 | 2026-12-16 | Audit entries kept indefinitely until the R2 archive-then-drop (FR-AUD-005); device commands 400 days. | P8-3 §7 | Approved |
| D69 | 2026-12-16 | Sign-in failures for unknown emails are not in any tenant's audit log; rate limits and the server log cover them. | P8-3 §7 | Approved |
| D70 | 2026-12-16 | Credential secrets are write-only, sealed per row (row id as AAD) and validated per kind; the API shows only which secret fields are set; `openCredential()` is the only plaintext path. | P8-4 §7 | Approved |
| D71 | 2026-12-16 | Management addresses that are loopback, link-local (cloud metadata), unspecified or multicast are refused; `FC_DEVICE_HOST_ALLOW` lists exceptions; drivers re-check after DNS. | P8-4 §7 | Approved |
| D72 | 2026-12-16 | ONU model equipment-ID patterns are case-insensitive globs, not regular expressions; built-in models synced from code and read-only; tenant models win. | P8-4 §7 | Approved |
| D73 | 2026-12-16 | Physical inventory reconciled from driver snapshots without deleting rows, with asset history and `olt.inventory_synced` / `olt.inventory_changed` events. | P8-4 §7 | Approved |
| D74 | 2026-12-16 | Scopes: site grants cover their OLTs and ONUs; out of scope is 404; tenant-level objects need tenant-wide permission; delegated ONUs need tenant-wide permission. | P8-4 §7 | Approved |
| D75 | 2026-12-16 | OLT removal is a soft delete refused while ONUs remain; `setOnuOperState()` is the only writer of ONU state and ignores stale observations. | P8-4 §7 | Approved |
| D76 | 2026-12-16 | `auditInTx()` records domain changes inside their transaction; additive endpoints `/regions`, `/olts/{id}/boards`, `/olts/{id}/asset-history`. | P8-4 §7 | Approved |
| D77 | 2026-12-16 | The server ships drivers as source packages bundled into the single `server.js` (`packages/drivers`), loaded through a registry that refuses drivers built for another SDK major; detection picks the highest confidence, ties go to the more certified family. | P8-5 §7 | Approved |
| D78 | 2026-12-16 | SDK 1.1 (additive): `Driver.cli_dialect` (the core builds the CLI engine, so drivers never see sockets or credentials) and `InventoryFacet.readChassis()` (boards of every role, PON and uplink ports, optical modules). | P8-5 §7 | Approved |
| D79 | 2026-12-16 | Every CLI command and SNMP SET a session sends is written to `audit.device_command` with its output excerpt; connection tests before the OLT exists are audited as API requests only. | P8-5 §7 | Approved |
| D80 | 2026-12-16 | SSH host keys: trust on first use, then strict. A changed key fails the job (`host_key_mismatch`), marks the OLT unreachable and needs `DELETE /olts/{id}/ssh-host-key`. Legacy SSH algorithms only per OLT (`driver_settings.ssh_legacy_algorithms`). Telnet only when the OLT lists it. | P8-5 §7 | Approved |
| D81 | 2026-12-16 | `POST /olts/test-connection` runs as a job; inline secrets are sealed into the job input and removed when it ends. A failed test is a succeeded job with `ok: false` and per-channel checks. | P8-5 §7 | Approved |
| D82 | 2026-12-16 | Device work is one job per OLT at a time (existing queue rule); sync jobs make one attempt (the schedule retries); a second sync request returns the queued or running job. Scheduled sync every 6 h per OLT (`driver_settings.sync_interval_hours`), unreachable OLTs at most every 15 min. | P8-5 §7 | Approved |
| D83 | 2026-12-16 | The Huawei SmartAX driver ships as `experimental` (read-only: detection, chassis, ONU list and status, autofind, uptime) until golden fixtures from real devices certify its parsers; ONU lifecycle arrives with the provisioning module. A generic SNMP driver gives any SNMP device identity and uptime. | P8-5 §7 | Approved |
| D84 | 2026-12-16 | `/jobs` API (list, long-poll, steps, cancel) with job visibility by OLT scope; `simulate-olt` CLI runs the bundled simulator on SSH/Telnet for trials, tests and the end-to-end check. | P8-5 §7 | Approved |
| D85 | 2026-12-16 | The plan executor does not compensate a step whose single command the device rejected (nothing applied); other failures (timeout, lost session) are compensated; failed compensation marks drift. | P8-6 §7 | Approved |
| D86 | 2026-12-16 | Job handlers can end a job `succeeded_with_warnings`, `rolled_back` or `failed` with a result (`JobOutcome`); a clean rollback is not retried. | P8-6 §7 | Approved |
| D87 | 2026-12-16 | A cleanly rolled-back provisioning removes the ONU and its reservations and returns the unconfigured ONU to discovery; only drift leaves a `failed` ONU. | P8-6 §7 | Approved |
| D88 | 2026-12-16 | Additive `olt_profiles {line, service}` in service template specs, checked against the last OLT profile sync. | P8-6 §7 | Approved |
| D89 | 2026-12-16 | GPON serials stored in vendor form; 16-hex and dashed forms accepted and converted. | P8-6 §7 | Approved |
| D90 | 2026-12-16 | Zero-touch order: pre-registration, then enabled auto-authorization rules by priority (at least one match condition required); same job and checks as manual provisioning. | P8-6 §7 | Approved |
| D91 | 2026-12-16 | SDK 1.2 (additive): `InventoryFacet.readUsedResources()`; allocation skips values the device already uses. | P8-6 §7 | Approved |
| D92 | 2026-12-16 | Factory reset refused (422) and non-bridge WAN warned about until the TR-069/ACS integration exists. | P8-6 §7 | Approved |
| D93 | 2026-12-16 | Polls are the source of truth for ONU/OLT state; an SNMP trap is recorded and triggers an immediate status poll (≤ 1 per OLT per 15 s), so every vendor works without trap decoders. | P8-7 §7 | Approved |
| D94 | 2026-12-16 | Default poll intervals status 120 s (min 30) and optical 900 s (min 60) per OLT; scheduled polls are priority-8 jobs under the one-job-per-OLT rule. | P8-7 §7 | Approved |
| D95 | 2026-12-16 | Alarm dedup by family per object (`onu.down`, `onu.signal`, `olt.down`): one open alarm that changes type/severity; disabled ONUs raise no down alarms. | P8-7 §7 | Approved |
| D96 | 2026-12-16 | Signal thresholds −25/−27 dBm and −8 dBm overload with 0.5 dB hysteresis; most specific scope wins (ONU, PON, model, OLT, site, tenant). | P8-7 §7 | Approved |
| D97 | 2026-12-16 | PON mass outage: ≥ 4 and ≥ 50 % of enabled ONUs down → one incident typed by majority cause, alarms linked and suppressed; unreachable OLT → `olt_outage` incident. | P8-7 §7 | Approved |
| D98 | 2026-12-16 | Scheduled read-only poll commands are not audited (changes and failures are); finished scheduled jobs deleted after 24 h. | P8-7 §7 | Approved |
| D99 | 2026-12-16 | `telemetry:read` maps to `onu:read`/`olt:read`, `alarm:acknowledge` to `alarm:ack`; thresholds and maintenance windows need `alarm:clear` tenant-wide. | P8-7 §7 | Approved |
| D100 | 2026-12-16 | Trap receiver authenticates by source address, off by default (cPanel), UDP 162 in Docker Compose. | P8-7 §7 | Approved |
| D101 | 2026-12-17 | OLT config backups store normalised text once per content (gzip, SHA-256); snapshot per run with `changed` and diff summary; `configuration.changed`; 24 h schedule; retention 30/400 days, newest kept. | P8-8 §8 | Approved |
| D102 | 2026-12-17 | Viewing and taking OLT backups need `olt:backup` (API design's `config:read`/`config:backup` mapped to it). | P8-8 §8 | Approved |
| D103 | 2026-12-17 | Webhook retries 10 s…hourly for 24 h then dead; 4xx (not 408/429) dead after 3; disable after 24 h continuous failure; events kept 7 days; SSRF guard with admin-only private/HTTP flags. | P8-8 §8 | Approved |
| D104 | 2026-12-17 | `/search` needs authentication, results by per-type read permission and scope; reports need `report:read` plus the data's read permission; JSON or CSV. | P8-8 §8 | Approved |
| D105 | 2026-12-17 | ODN read with `odn:read` at any scope; writes by site scope; PON tree by OLT scope; loss model: typical PLC losses, 0.5 dB connectors, 0.1 dB splices, class B+ 28 dB. | P8-8 §8 | Approved |
| D106 | 2026-12-17 | Collector v1 forwards SNMP traps with heartbeats and revocable tokens; polling through collectors deferred (delivered by D177–D183). | P8-8 §8 | Approved |
| D107 | 2026-12-17 | Database backups: encrypted `pg_dump` (AES-256-GCM, key sealed by master key); `backup`, `restore --yes`, `backup-decrypt`; optional leader schedule, off by default. | P8-8 §8 | Approved |
| D108 | 2026-12-17 | Realtime filtered by permission family and OLT scope; constraint violations mapped to API problems; splitter incidents at ≥ 2 ONUs and 75 % of a subtree, highest splitter wins, PON incident first. | P8-8 §8 | Approved |
| D109 | 2026-12-17 | Web UI in `apps/web` in the same repository; root `npm run build` puts it in `server/dist/public`; one artefact for all targets. | P9-1 §8 | Approved |
| D110 | 2026-12-17 | Plain CSS over the Phase 6 tokens from the verified prototype instead of Tailwind (amends D37). | P9-1 §8 | Approved |
| D111 | 2026-12-17 | Native `<dialog>` and an own drawer with an inert background; Radix only where needed (amends D37). | P9-1 §8 | Approved |
| D112 | 2026-12-17 | Thin hand-written API client and types checked by e2e; generated types arrive with a contract-conformance test (amends D29 for the UI). | P9-1 §8 | Approved |
| D113 | 2026-12-17 | Small accessible SVG charts with keyboard readout and table view; ECharts lazy-loaded later for large series. | P9-1 §8 | Approved |
| D114 | 2026-12-17 | Server serves the UI from memory: gzip once, immutable hashed assets, SPA fallback except API/health/metrics, strict CSP without inline. | P9-1 §8 | Approved |
| D115 | 2026-12-17 | Realtime in the UI only marks queries stale (batched per second); hidden tabs disconnect. | P9-1 §8 | Approved |
| D116 | 2026-12-17 | Authorize `dry_run` (contract fix), `signal-levels` and `signal-histogram` reports, `simulate-olt --onus/--chaos`. | P9-1 §8 | Approved |
| D117 | 2026-12-17 | UI quality gate `apps/web/test/e2e.mjs` (axe WCAG 2.2 AA, console/CSP, overflow, flows) before every release; verify builds and unit-tests the UI. | P9-1 §8 | Approved |
| D118 | 2026-12-17 | Add-OLT wizard composes existing endpoints (test → credential set → OLT → sync → discover); nothing stored before the last step. | P9-2 §8 | Approved |
| D119 | 2026-12-17 | Bulk ONU actions run in the browser: one job per ONU, 4 at a time, ineligible skipped, type the count above 50, Stop, failure list. | P9-2 §8 | Approved |
| D120 | 2026-12-17 | Rule editor live test runs client-side on the last 50 discovered ONUs with a unit-tested mirror of the server matcher. | P9-2 §8 | Approved |
| D121 | 2026-12-17 | Edit ONU changes FiberCore record fields only (If-Match); template change waits for a reprovision endpoint. | P9-2 §8 | Approved |
| D122 | 2026-12-17 | Backups tab: compare any two snapshots, diff with visible +/− markers, view and download; no device restore yet. | P9-2 §8 | Approved |
| D123 | 2026-12-17 | Template and rule saves last-write-wins until the server checks If-Match on them. | P9-2 §8 | Approved |
| D124 | 2026-12-17 | UI assigns roles organisation-wide; scoped assignments shown and preserved, edited via the API until sites have a UI. | P9-3 §7 | Approved |
| D125 | 2026-12-17 | Restricted sessions (admin-set password, required two-step) get a full-page step; completing it refreshes the access token. | P9-3 §7 | Approved |
| D126 | 2026-12-17 | Two-step set-up shows the setup key and an otpauth:// link; no QR code for now. | P9-3 §7 | Approved |
| D127 | 2026-12-17 | Secrets shown once in a highlighted panel with Copy; revoking a key or deleting a webhook needs the name typed. | P9-3 §7 | Approved |
| D128 | 2026-12-17 | Administration pages are on-demand chunks; main bundle stays for the daily network screens. | P9-3 §7 | Approved |
| D129 | 2026-12-17 | Audit export via the signed-in session with the page's filters; chain verification on demand. | P9-3 §7 | Approved |
| D130 | 2026-12-17 | Alarm settings UI covers network-wide and per-OLT thresholds; maintenance windows chosen by OLT. | P9-3 §7 | Approved |
| D131 | 2026-12-17 | Saved views and each user's language are stored on the server (`iam.saved_view`, `PATCH /auth/me`); views are private unless shared, shared views are read-only to others. | P9-4 §7 | Approved |
| D132 | 2026-12-17 | The map is drawn by FiberCore itself; a tile background only when `FC_MAP_TILE_URL` (https) is set, and only that origin is added to the CSP. No third-party requests by default. | P9-4 §7 | Approved |
| D133 | 2026-12-17 | Visible columns live in the URL (`cols=`) and are part of a saved view. | P9-4 §7 | Approved |
| D134 | 2026-12-17 | The installable app (PWA) caches only FiberCore's own files, never API responses; it opens on the field view; camera and location allowed by Permissions-Policy. | P9-4 §7 | Approved |
| D135 | 2026-12-17 | Translations keyed by English text, loaded per language on demand, no i18n library; en, fr, sw, ar (RTL); extraction continues page by page; a test enforces complete catalogs. | P9-4 §7 | Approved |
| D136 | 2026-12-17 | `POST /onus/{id}/read-optical` polls the OLT's optics, reusing a poll queued, running or finished in the last 20 s; permission `onu:read`. | P9-4 §7 | Approved |
| D137 | 2026-12-17 | The PON tree is edited in the UI as documentation only (place, move, remove; measured or typical splitter loss); nothing is sent to the OLT. | P9-4 §7 | Approved |
| D138 | 2026-12-17 | The hand-written OpenAPI document is the contract; a server test enforces paths, methods, permissions, request fields and query parameters against the live routes. Planned items carry `x-release` and are not served. | P10-1 §6 | Approved |
| D139 | 2026-12-17 | The served API document (`/api/v1/openapi.json`) and Swagger UI (`/api/docs/`) ship inside the release: public, strict CSP, no CDN. | P10-1 §6 | Approved |
| D140 | 2026-12-17 | TypeScript SDK: types generated from the served document, a dependency-free fetch client, generated file checked by a test; automatic retries only for GET, PUT and DELETE. | P10-1 §6 | Approved |
| D141 | 2026-12-17 | Where the document and the server disagreed, the document follows the server (only change: factory reset validates its body); unbuilt items such as `Idempotency-Key` and OAuth2 are marked planned. | P10-1 §6 | Approved |
| D142 | 2026-12-17 | Stock is a ledger: every change of place, status or quantity is an immutable movement; an item's history is its movements. | P10-2 §8 | Approved |
| D143 | 2026-12-17 | An item's place follows from its status (database-enforced); serialised items move whole; quantity stock merges per SKU and place; installed or scrapped quantity leaves the ledger; RMA only for serialised items. | P10-2 §8 | Approved |
| D144 | 2026-12-17 | At each node a fibre end is spliced once or terminated on one panel port, only where its cable ends; free fibres become used; an OLT port is patched to one panel port. | P10-2 §8 | Approved |
| D145 | 2026-12-17 | Provisioning or importing an ONU, or an OLT sync finding an SFP, installs the in-stock or issued item with that serial automatically; deleting an ONU does not return it. | P10-2 §8 | Approved |
| D146 | 2026-12-17 | New permissions `stock:read`/`stock:write`, granted tenant-wide only for now; new Storekeeper role; engineers get `stock:write`, field technicians and planners `stock:read`. | P10-2 §8 | Approved |
| D147 | 2026-12-17 | Fibre traces are computed on request through splices to panel ports or open ends, with a loss estimate using the optical-path constants. | P10-2 §8 | Approved |
| D148 | 2026-12-17 | Manuals live in `docs/guides/` and describe the software as built; phase documents remain the design record; `docs/guides/README.md` maps the brief's documentation list. | P10-3 §4 | Approved |
| D149 | 2026-12-17 | Guides document only what is built and name designed-but-unbuilt features where readers look for them. | P10-3 §4 | Approved |
| D150 | 2026-12-17 | The plugin guide covers the real extension points (API, SDK, webhooks, realtime, drivers); no in-process loader for third-party code (D36). | P10-3 §4 | Approved |
| D151 | 2026-12-17 | A BRD derived from the brief, FC-P1-001 and SRS goals G1–G7, with each goal's current status stated honestly. | P10-3 §4 | Approved |
| D152 | 2026-12-17 | Mermaid diagrams are checked by rendering; the FC-P3-001 ER diagrams were reformatted to valid syntax, content unchanged. | P10-3 §4 | Approved |
| D153 | 2026-12-17 | Before planning, provisioning checks the reserved ONU index on the device; an unmanaged ONU there moves a system-chosen index to a free one with a warning, and refuses an operator-chosen index with `resource_exhausted`; drivers report used ONU ids per PON. | P10-4 §3 | Approved |
| D154 | 2026-12-17 | The OLT simulator keeps a persistent SSH host key per port in the data directory (0600), replaced only with `--new-host-key`. | P10-4 §3 | Approved |
| D155 | 2026-12-17 | One ZTE driver for C300/C320 and C600 with family-chosen interface naming; device numbering (ONU ids from 1); both families `experimental` until checked against real-device captures. | P10-5 §3 | Approved |
| D156 | 2026-12-17 | The ZTE ONU type comes from the model's `vendor_type_profiles.zte.onu_type`, else the OLT's `default_onu_type` setting, else the job is refused; the engine matches the model from the discovered equipment id and passes `onu_type` in the intent. | P10-5 §3 | Approved |
| D157 | 2026-12-17 | On ZTE a template's line profile names the T-CONT profile; the service profile is unused. | P10-5 §3 | Approved |
| D158 | 2026-12-17 | A vendor-neutral simulator server; `simulate-olt --vendor huawei\|zte`. | P10-5 §3 | Approved |
| D159 | 2026-12-17 | Driver settings are validated against the driver's `settings_schema` on OLT create/update; `GET /drivers` returns the schema; the UI builds the settings form from it. | P10-5 §3 | Approved |
| D160 | 2026-12-17 | The load test is part of the product: `simulate-olt --olts N` (fleet with unique serials) and `server/load/run.mjs` / `ingest.mjs`, each run reporting against the SRS targets. | P10-6 §5 | Approved |
| D161 | 2026-12-17 | `FC_WORKER_CONCURRENCY` sets jobs at once per worker; tier defaults 2 / 8 / 32 (device jobs mostly wait on OLTs). | P10-6 §5 | Approved |
| D162 | 2026-12-17 | SSH and Telnet device connections send without write batching (`noDelay`); the network simulator sends whole segments. | P10-6 §5 | Approved |
| D163 | 2026-12-17 | Polls write telemetry set-based (one statement per table per poll); the poll scheduler runs every 5 s. | P10-6 §5 | Approved |
| D164 | 2026-12-17 | ONU import is race-safe: the unique index decides between concurrent imports; the loser counts the ONU as skipped. | P10-6 §5 | Approved |
| D165 | 2026-12-17 | Under the RLS policy (`is_system() OR tenant_id = …`), list indexes lead with filtered or sorted columns, not `tenant_id`; migration 300 adds the active-alarm list index. | P10-6 §5 | Approved |
| D166 | 2026-12-17 | At the G6 size: API and workers in separate processes, `FC_TIER=large`, PostgreSQL on its own node; tier table gives measured figures. | P10-6 §5 | Approved |
| D167 | 2026-12-17 | A repeated parameterised query runs as a named prepared statement (from its second run, at most 500 per process); `DATABASE_PREPARE` defaults to on, off when `DATABASE_SESSION_URL` is set; PgBouncer 1.21+ with `max_prepared_statements` may turn it on. | P10-7 §7 | Approved |
| D168 | 2026-12-17 | Per-OLT ONU and PON-port counts live in `inv.olt_count`, kept by triggers; no tenant column or row-level security, read only through `inv.olt`. | P10-7 §7 | Approved |
| D169 | 2026-12-17 | Dashboard reports (`onu-status`, `signal-levels`, `signal-histogram`) are shared for `FC_REPORT_CACHE_SECONDS` (default 5) per tenant, scope and parameters, one run at a time per key; lists, single resources and the alarm summary are never cached. | P10-7 §7 | Approved |
| D170 | 2026-12-17 | One API process is bound by one core; read throughput scales with more API processes behind a sticky load balancer. A built-in multi-process mode is a separate step. | P10-7 §7 | Approved |
| D171 | 2026-12-17 | `FC_API_PROCESSES` (default 1, a number or `auto`) makes `node server.js` a supervisor: one migration, N API processes on one port, one process with the other roles, restart on death, SIGTERM to all (exit 78 on a child's configuration error). Ignored under Passenger and for CLI commands. | P10-8 §5 | Approved |
| D172 | 2026-12-17 | Socket.IO session ids carry the API process number; long-polling requests and upgrades for another process's session go to its loopback port, so one instance needs no sticky sessions. | P10-8 §5 | Approved |
| D173 | 2026-12-17 | The supervisor keeps the login and refresh limits for all processes; a process counts locally if it gets no answer within 1 s. | P10-8 §5 | Approved |
| D174 | 2026-12-17 | `/metrics` covers every process (one TYPE line per metric, `process` label, `fc_cluster_*`); health endpoints answer for the process reached. | P10-8 §5 | Approved |
| D175 | 2026-12-17 | API processes split `DATABASE_POOL_MAX` (`ceil(max / N)`, at least 4); the jobs process keeps it whole. | P10-8 §5 | Approved |
| D176 | 2026-12-17 | An OLT's or ONU's `version` and `updated_at` change only when a column other than its live state changes (migration 320); polls and ONU state changes never make an edit fail with 412. | P10-8 §5 | Approved |
| D177 | 2026-12-18 | An OLT with a `collector_id` is reached through that collector for every device job and connection test; the split is at the raw channel: the core keeps driver choice, driver logic, the plan executor and the device-command audit; the collector opens SNMP and SSH/Telnet and runs the CLI engine from its own copy of the named bundled driver, rebuilding each command with the one-line check. | P10-9 §8 | Approved |
| D178 | 2026-12-18 | Relayed operations are rows in the unlogged `ops.collector_call`: worker inserts and NOTIFYs; collectors long-poll any API process (≤25 s, `SKIP LOCKED`, live connections only) and post results, which wake the worker by NOTIFY with a 2 s re-check; the worker deletes the row as it reads it; deadline = operation time + 30 s; the leader purges leftovers. | P10-9 §8 | Approved |
| D179 | 2026-12-18 | Device credentials go to a collector per session, sealed to the X25519 key it creates in `FC_DATA_DIR` (0600) and reports in its heartbeat (ephemeral key, HKDF-SHA256, AES-256-GCM, bound to `collector:session`); collectors never store credentials; the collector token stays the root of trust. | P10-9 §8 | Approved |
| D180 | 2026-12-18 | A job for an OLT whose collector is revoked, offline (3 minutes without contact) or unable to poll fails at once with that reason, as a normal driver error. | P10-9 §8 | Approved |
| D181 | 2026-12-18 | One LISTEN connection per process for all channels (`PgListener`), offered to modules as `ctx.listen(channel, fn, resync)` with a resync after every reconnect; realtime events use it. | P10-9 §8 | Approved |
| D182 | 2026-12-18 | Wire format: octet strings base64, 64-bit counters decimal strings, driver errors as code, message and JSON-safe detail; a walk returns its rows in one result (≤50,000); on a collector, calls of one session run in order, ≤64 calls at once, sessions idle 2 minutes are closed. | P10-9 §8 | Approved |
| D183 | 2026-12-18 | Web UI: Administration → Collectors (create with the token shown once, new token, revoke) and a “Reach it through” choice in the Add OLT wizard and on the OLT page; only collectors that can poll may be chosen. | P10-9 §8 | Approved |
| D184 | 2026-12-18 | Kubernetes ships as a Helm chart in `server/deploy/helm/fibercore` running the D50 image with `node server.js`; workloads are a map of Deployments with validated roles, default `api` (2) and `jobs` (worker, poller, scheduler; 2). | P10-10 §9 | Proposed |
| D185 | 2026-12-18 | Migrations run in a pre-install/pre-upgrade hook Job by default (`migrations.mode: start` for tools without hooks); a server with `FC_MIGRATE_ON_START=false` waits up to 10 minutes until every bundled migration is applied before it serves, on every target. | P10-10 §9 | Proposed |
| D186 | 2026-12-18 | Secrets reach pods only as `*_FILE` files from `secrets.existingSecret` or a chart Secret that is a pre-install hook kept on uninstall; the chart never generates the master key; missing or misplaced secrets fail at render time. | P10-10 §9 | Proposed |
| D187 | 2026-12-18 | Pods run non-root (uid 1000), read-only root, no capabilities, seccomp `RuntimeDefault`, no service-account token, `emptyDir` data and memory `/tmp`, 0440 secret files. | P10-10 §9 | Proposed |
| D188 | 2026-12-18 | Startup probe up to 10 minutes, readiness/liveness on `/health/*`, 5 s `preStop` pause, 45 s grace, surge-first rolling updates, a PDB per workload, spread over nodes, optional CPU HPA for `api`. | P10-10 §9 | Proposed |
| D189 | 2026-12-18 | A ClusterIP Service for `api`; optional Ingress with documented affinity; traps through a UDP Service with `externalTrafficPolicy: Local` only to a poller workload; optional inbound NetworkPolicy. | P10-10 §9 | Proposed |
| D190 | 2026-12-18 | Optional ServiceMonitor over every workload, with the metrics token from the same Secret. | P10-10 §9 | Proposed |
| D191 | 2026-12-18 | Remote collectors have their own chart `fibercore-collector`: one pod per token with the `Recreate` strategy, token as a file, `emptyDir` key storage, a traps UDP Service, the same hardening. | P10-10 §9 | Proposed |
| D192 | 2026-12-18 | Charts are verified without a cluster by `helm lint`, `kubeconform -strict` (Kubernetes 1.29 and the CRD catalog) and render-and-run of the rendered commands against the release and PostgreSQL (`verify.sh` step 4); a real-cluster install remains a release-time check. | P10-10 §9 | Proposed |
