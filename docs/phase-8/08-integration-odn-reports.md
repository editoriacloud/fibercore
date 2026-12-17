# FiberCore OSS — Phase 8, Module 8: Backups, Webhooks, Search, ODN, Reports, Realtime Scope, Collector

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-008 |
| Phase     | 8 — Backend modules (module 8 of 8, FC-P7-001 §15) |
| Status    | **Proposed** (D101–D108), awaiting approval |
| Date      | 2026-12-17 |
| Inputs    | SRS FR-CFG-001…004, FR-WHK-001…009, FR-ODN-001…008, FR-RPT, FR-SYS-003; DB design (`cfg.*`, `intg.*`, `odn.*`, `inv.search_doc`, `ops.collector`); API design FC-P4-001 §10 (events, webhooks, realtime); deployment FC-P7-001 §8 (collector) and §11 (backups); D51–D100 |
| Code      | [`server/src/modules/config/`](../../server/src/modules/config/) (OLT backups, diff, database backups), [`webhooks/`](../../server/src/modules/webhooks/), [`odn/`](../../server/src/modules/odn/), [`reports/`](../../server/src/modules/reports/) (search and reports), [`collector/`](../../server/src/modules/collector/), [`iam/realtime-scope.ts`](../../server/src/modules/iam/realtime-scope.ts), splitter correlation in [`faults/engine.ts`](../../server/src/modules/faults/engine.ts); migration [`270_module8.sql`](../../server/migrations/270_module8.sql); Huawei `display current-configuration` in [`packages/drivers/src/huawei/`](../../packages/drivers/src/huawei/); tests [`server/test/module8.test.ts`](../../server/test/module8.test.ts) |
| Next      | Phase 8 is complete with this module. Next: the React UI against this API (Phase 6 design), then release hardening |

---

## 1. Summary

This is the last backend module. FiberCore now keeps OLT configuration history, tells other systems what happens, finds anything by a fragment of its name, documents the fibre plant and uses it to locate faults, produces reports, limits live events to what each user may see, backs up its own database, and can receive SNMP traps through a collector inside the ISP network.

| Capability | How |
|---|---|
| OLT configuration backups (FR-CFG-001…004) | Job `olt.backup` reads the running configuration through the driver (`ConfigFacet.backup`; Huawei `display current-configuration`). The text is normalised (line endings, trailing blanks, the driver's volatile lines such as the timestamp header) and stored once per distinct content (gzip, SHA-256). Every run records a snapshot with `changed` and a diff summary (lines added and removed, changed sections). A change emits `configuration.changed`. Scheduled every 24 h by default (`FC_CONFIG_BACKUP_HOURS`, per OLT `driver_settings.config_backup_hours`, 0 = off); retention keeps unchanged snapshots 30 days, all snapshots 400 days, and always the newest |
| Configuration diff | `GET /olts/{id}/backups/diff?from&to`: unified diff (Myers, three lines of context) with counts and changed sections; `…/content` downloads the text |
| Webhooks (FR-WHK-001…009) | Endpoints subscribe to event types (`onu.*`, `*`) and can filter by OLT, site or tag. Each committed event becomes one delivery per matching endpoint. Deliveries are CloudEvents signed `FiberCore-Signature: t=…,v1=…` with every live secret; retried 10 s, 30 s, 2 min, 10 min, 30 min, then hourly for 24 h, then `dead`. The log keeps every attempt (status, latency, first 4 KB of the answer). Test ping, redelivery, secret rotation with overlap, pause and resume |
| SSRF guard | The host is resolved on every attempt, every address is checked, and the connection goes only to the checked address (no DNS rebinding). Link-local (cloud metadata), multicast and unspecified addresses are always refused; private and loopback addresses and plain `http` need `allow_private_target` / `allow_http`, which only holders of `tenant:update` can set |
| Event catalogue | `GET /event-types` lists every event type with a description |
| Global search | `GET /search?q=` over ONUs (serial, MAC, LOID, external reference, description, address), OLTs, sites, splitters and ODN nodes, using the trigram-indexed `inv.search_doc` kept current by triggers. Results are ranked (exact, prefix, substring, word similarity) and filtered by the caller's permissions and scope |
| ODN map (FR-ODN-001…004) | Nodes (closures, cabinets, ODFs, FDTs, FATs, poles…) with coordinates and a bounding-box filter, splitters (1:2…1:128, PLC/FBT), cables whose fibres are created and coloured by TIA-598 (12 per tube), fibre status |
| PON tree (FR-ODN-005) | `PUT /odn/tree/splitters/{id}` and `/odn/tree/onus/{id}` attach under a PON port or a splitter output port; the database enforces the ratio, free ports, no cycles and no ONU parents. `GET /odn/tree?pon_port_id=` returns the tree with ONU states, receive levels and per-splitter totals; `GET /odn/mismatches` lists ONUs whose documented PON differs from the OLT's |
| Optical path (FR-ODN-006) | `GET /onus/{id}/optical-path`: the documented hops, estimated loss (splitter insertion loss by ratio unless set, fibre length × attenuation, splices, connectors), class B+ margin, expected receive level and the excess over the measured one, which points at dirty connectors, bends or wrong documentation |
| Splitter fault location (FR-FLT-006) | Where the tree is documented, ONUs that go down together behind one splitter while the rest of the PON stays up open an incident located at that splitter (`location.name` "Splitter SPL-A"). The highest qualifying splitter wins; a PON-wide incident takes precedence |
| Reports (FR-RPT) | `onu-status` (by OLT, PON port or site), `signal` (worst first), `pon-utilisation`, `olt-inventory`, `alarms` (count and time to clear by type and severity). JSON or CSV (`?format=csv`, protected against spreadsheet formula injection); scope-filtered |
| Realtime scope | A Socket.IO client only receives events its principal could read through the API: the event family names the permission, scoped grants are matched against the event's OLT |
| Database backups (FC-P7-001 §11.1) | `node server.js backup` writes a `pg_dump` (custom format) encrypted with AES-256-GCM under a random key sealed by the master key, into `FC_DATA_DIR/backups`, keeping the newest `FC_DB_BACKUP_KEEP` (14). `backup list`, `restore <file> --yes`, `backup-decrypt <file> <out>` (needs only `FC_MASTER_KEY`). Optional schedule on the scheduler leader (`FC_DB_BACKUP_HOURS`). The Docker image includes the PostgreSQL 17 client |
| Remote collector (FC-P7-001 §8) | `POST /collectors` registers a collector and returns its token once. The agent (`FC_ROLE=collector`) receives SNMP traps next to the OLTs and forwards them over HTTPS, outbound only, with a bounded buffer while the core is unreachable, and sends a heartbeat each minute. The core matches forwarded traps to the collector's tenant's OLTs and handles them like local ones. Revoking a collector stops it at once |
| Audit order | Migration `270_module8.sql`: audit entries take `clock_timestamp()`, so two entries written in one transaction (a failed login and the lockout it causes) keep their real order in listings and in the hash chain |
| Errors | Database constraint violations that reach the API are answered as `duplicate_identifier`, `conflict` (still referenced, or an ODN rule such as "splitter 1:4 has no free output port") or `validation_failed`, never as an internal error |

## 2. Configuration backups in detail

The driver returns the text and, optionally, regular expressions for lines that change on every read (Huawei: the `[MA5800V100R019: 1734430000]` header). The core strips those before hashing, so a configuration that did not change gives the same hash and is not stored again. Storing the normalised text rather than the raw output is deliberate: the volatile lines carry no configuration, and keeping them would make every backup unique.

The diff summary names the sections that changed (Huawei `[vlan-config]`, `[gpon]`, `[bbs-config]`), so the event and the snapshot list say *what kind* of change happened without opening the diff. Configurations contain secrets (SNMP communities, PPPoE passwords on some devices), so reading them needs the same permission as taking them (D102).

## 3. Webhook delivery

```
event committed ─► outbox dispatcher ─► webhook sink: one delivery row per matching endpoint
                                          │
           worker (every 2 s, or at once) ▼
           claim due rows (SKIP LOCKED, 2-minute lease) ─► per endpoint in order, endpoints in parallel
           resolve host ─► check every address ─► POST to the checked address ─► record attempt
           2xx: succeeded │ else: retry with back-off ─► after 24 h: dead
           endpoint failing continuously ≥ 24 h (≥ 5 attempts): disabled_failing + webhook.disabled event
```

Receivers verify the signature with the [reference verifiers](../phase-4/01-api-design.md#103-webhook-delivery): HMAC-SHA256 of `<t>.<raw body>` with the secret, constant-time compare, timestamp within five minutes, and deduplication on the CloudEvent `id` (redeliveries keep it). Paused endpoints keep collecting deliveries and receive them when resumed; deleting an endpoint suppresses its open deliveries. Published events are now kept 7 days instead of 1, which bounds manual redelivery.

## 4. API added

| Method and path | Permission |
|---|---|
| `GET /olts/{id}/backups`, `GET …/{snapshot_id}`, `GET …/{snapshot_id}/content`, `GET …/diff` | `olt:backup` (OLT scope) |
| `POST /olts/{id}/backups` (job; `?wait=`) | `olt:backup` |
| `GET /webhooks`, `GET /webhooks/{id}`, `GET …/deliveries`, `GET …/deliveries/{id}/attempts` | `webhook:read` |
| `POST /webhooks`, `PATCH`, `DELETE`, `POST …/rotate-secret`, `…/test`, `…/deliveries/{id}/redeliver` | `webhook:write` (tenant-wide); `allow_http` / `allow_private_target` also `tenant:update` |
| `GET /event-types`, `GET /search` | authenticated; search results by per-type read permission and scope |
| `GET /odn/nodes`, `/odn/splitters`, `/odn/cables` (+ `/{id}`), `GET /odn/tree`, `GET /odn/mismatches`, `GET /onus/{id}/optical-path` | `odn:read` |
| `POST`, `PATCH`, `DELETE` on nodes, splitters, cables; `PATCH /odn/fibers/{id}` | `odn:write` for the sites involved (tenant-wide without a site) |
| `PUT` / `DELETE /odn/tree/splitters/{id}`, `/odn/tree/onus/{id}` | `odn:write` on the PON port's OLT |
| `GET /reports`, `GET /reports/{report}` | `report:read` plus the read permission of the data |
| `GET /collectors` | `platform:status` |
| `POST /collectors`, `DELETE /collectors/{id}`, `POST /collectors/{id}/rotate-token` | `collector:manage` (new, tenant-wide) |
| `POST /collector/heartbeat`, `POST /collector/traps` | collector token (`Authorization: Bearer fcc_…`) |

The OpenAPI document has the new paths ([`fibercore-v1.yaml`](../phase-4/openapi/fibercore-v1.yaml), "Module 8 additions").

## 5. Command line

```bash
node server.js backup                     # encrypted dump to FC_DATA_DIR/backups, keeps FC_DB_BACKUP_KEEP
node server.js backup --without-telemetry # smaller: telemetry rows are re-collectable
node server.js backup list
node server.js restore data/backups/fibercore-db-20261217T020000Z.dump.enc --yes   # stop other processes first
node server.js backup-decrypt <file> out.dump   # plain pg_dump archive for pg_restore elsewhere
```

On cPanel the host's own backups still apply; this adds an encrypted, application-consistent dump that can be copied off the host safely. **The dump is useless without the master key; keep the key somewhere else.**

## 6. Verification

| Check | Result |
|---|---|
| Server tests | 145/145, including `module8.test.ts` (12): diff and normalisation; webhook helpers (patterns, signatures, address checks, CSV); configuration backups (first, unchanged despite a new timestamp, changed with section summary, diff, content, event); webhooks end to end (URL rules, SSRF refusal, signed test ping verified by the receiver, fan-out with filters, failure and back-off, attempt log, redelivery, rotation with two signatures, pause with If-Match); search; ODN (nodes with bbox, unique codes, cable fibres and colours, delete protection, tree with port and ratio limits, tree summary, optical path and margin, splitter search); a splitter-located incident opening and resolving; reports in JSON and CSV; realtime scope; database backup with retention, encryption and tamper detection; a collector agent forwarding a real SNMP trap, then revocation |
| Driver tests | 10/10 (configuration backup) |
| Driver SDK tests | 37/37 |
| Restore | Checked by hand: backup of the test database restored into an empty database with identical row counts |
| `verify.sh` | passed: type check, build, 145 tests, 21 migrations, end-to-end on the built `server.js`, Docker image (254 MB) and Compose stack. In this build environment the Alpine package mirror is not reachable, so the image was built with `PG_CLIENT=` (no `pg_dump` inside); the default build adds `postgresql17-client` |

## 7. Limits of this release

- Configuration **restore** to an OLT (`config:restore`, `ConfigFacet.planRestore`) is not offered yet: pushing a whole configuration back is vendor-specific and risky, so it waits for per-vendor plans and a confirmation flow in the UI.
- Collectors forward traps only. **Polling through a collector** (jobs executed next to the OLTs, device credentials delivered per job encrypted to the collector's key) is the next collector step (D106). Until then a core outside the ISP network needs a route to its OLTs for polling.
- Report definitions (`report:write`), scheduled report e-mails and notification channels (`ntf.*`) come with the UI.
- ODN splices and fibre paths are stored by the schema but have no editing API yet; the optical path uses them when present.
- The SSE stream (`/events/stream`) remains R2 as designed.

## 8. Decisions

| ID | Decision |
|---|---|
| D101 | OLT configuration backups store the **normalised** text (volatile lines removed) once per distinct content, gzip in the database, keyed by SHA-256; every run adds a snapshot with `changed` and a diff summary; a change emits `configuration.changed`. Default schedule 24 h; retention: unchanged snapshots 30 days, all 400 days, newest always. |
| D102 | Viewing and taking OLT backups both need `olt:backup` on the OLT (the catalogue's permission; the API design's `config:read`/`config:backup` are mapped to it) because configurations contain secrets. |
| D103 | Webhooks: signature and headers as designed in FC-P4-001 §10.3; retries 10 s, 30 s, 2 min, 10 min, 30 min, then hourly up to 24 h; client errors other than 408/429 are dead after 3 attempts; an endpoint failing continuously for 24 h (and at least 5 attempts) is disabled. Published events are kept 7 days. Link-local, multicast and unspecified targets are always refused; private targets and plain HTTP need flags that only `tenant:update` holders can set. |
| D104 | Search and reports: `/search` needs only authentication and returns each type by its own read permission and scope (the catalogue has no `search:read`); reports need `report:read` plus the data's read permission. Reports are fixed, parameterised queries in JSON or CSV. |
| D105 | ODN: reading the map needs `odn:read` at any scope (the plant is shared); writes need `odn:write` for the sites of the objects involved; the PON tree needs `odn:write` on the PON port's OLT. Loss estimates use typical PLC insertion losses (1:4 7.4 dB … 1:64 20.5 dB), 0.5 dB per connector, 0.1 dB per splice and class B+ (28 dB). |
| D106 | Collector v1 forwards SNMP traps (with heartbeats, status and per-collector revocable tokens stored as SHA-256). Polling through collectors is deferred to the next release. |
| D107 | Database backups: `pg_dump` custom format encrypted with AES-256-GCM under a per-file key sealed with the master key; commands `backup`, `backup list`, `restore --yes`, `backup-decrypt`; optional schedule on the scheduler leader, off by default; dumps run with row security enabled under the system flag, so every tenant's rows are included. |
| D108 | Realtime events are filtered per socket: the event family maps to a read permission; scoped grants see only events of their OLTs; events without an OLT need the permission tenant-wide. Database constraint violations map to `duplicate_identifier`, `conflict` or `validation_failed`. Splitter incidents open for at least 2 ONUs and 75 % of a splitter's subtree down; the highest such splitter wins and a PON-wide incident takes precedence. |
