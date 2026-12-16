# FiberCore OSS — Phase 8, Module 4: Inventory

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-004 |
| Phase     | 8 — Backend modules (module 4 of 8, FC-P7-001 §15) |
| Status    | **Approved 2026-12-16** (D70–D76) |
| Date      | 2026-12-16 |
| Inputs    | SRS FR-INV-001…013, 020, 024; database design FC-P3-001 (`inv` schema, 030_inventory.sql); API design FC-P4-001 §12; driver design FC-P5-001; D49 (envelope encryption), D51–D69 |
| Code      | [`server/src/modules/inventory/`](../../server/src/modules/inventory/); migration [`server/migrations/230_inventory.sql`](../../server/migrations/230_inventory.sql); tests [`server/test/inventory.test.ts`](../../server/test/inventory.test.ts) |
| Next      | Module 5 — Driver runtime and the first driver family (test connection, detect, inventory sync, PlanExecutor, SNMP telemetry) |

---

## 1. Summary

Inventory is FiberCore's record of the network: where equipment is, how to reach it, what is inside each OLT, and every ONU with its state.

| Capability | How |
|---|---|
| Regions and sites (FR-INV-020) | Region hierarchy (loops refused), sites by kind (central office, POP, cabinet, building, data centre) with address, GPS position and tags |
| Device credentials (FR-INV-007) | Credential sets per kind: SSH, Telnet, SNMP v2c, SNMP v3, NETCONF, HTTP API. Each set's checks match its kind; for example, SNMPv3 `authPriv` needs both protocols and both keys. Secrets are **write-only**: sealed with envelope encryption (D49) bound to their own row, never returned. The API only says which secret fields are set. One set can serve many OLTs |
| OLTs (FR-INV-001, 006) | Name, site, vendor/model, driver selection, management address and ports per transport, credentials per slot (CLI, SNMP, NETCONF), lifecycle (`planned` → `staging` → `active` ⇄ `maintenance` → `decommissioned`), tags, notes and position. The right credential kind is enforced per slot, and so are unique names, optimistic concurrency (ETag / If-Match) and events (`olt.created`, `olt.updated`, `olt.lifecycle_changed`, `olt.deleted`) |
| Physical inventory (FR-INV-004/005) | Boards, PON/uplink ports and SFP modules are kept in step with what a driver reads from the chassis (§3). Changes become events and asset history |
| ONU model catalogue (FR-INV-011) | 18 built-in models: Huawei, ZTE, Nokia, FiberHome and V-SOL; SFU and HGU; GPON and EPON. Each lists equipment-ID patterns, port counts, Wi-Fi bands and capabilities. Tenants add their own models, which take precedence. Matching uses the vendor code in the GPON serial number (`HWTC…` → Huawei) and then the reported equipment ID |
| ONU records (FR-INV-010/012/013) | Lists filter by OLT, port, site, state (several at once), admin and provisioning status, model, serial, MAC, LOID, `external_ref`, tag and free text. Description, address, position, tags, model and `external_ref` can be edited; `external_ref` is unique per tenant. Operational state uses the FR-INV-012 model with cause, previous state, history and `onu.state_changed` events |
| Permissions by site and OLT | A user can be limited to sites or single OLTs. Anything outside that scope is invisible (404), as if it did not exist (§4) |

**Deliberately left for module 5**, because these need the driver runtime that talks to devices:
- `POST /olts/test-connection`;
- `POST /olts/{id}/sync`;
- automatic detection;
- the 6-hourly scheduled sync.

`applyInventorySnapshot()`, `openCredential()`, `setOnuOperState()` and `matchModel()` are the entry points module 5 will call.
ONUs are created and removed by provisioning (module 6); `GET /olts/{id}/metrics` comes with telemetry (module 7).

### 1.1 What was built and checked

- 10 new tests; the suite is now 103/103 against PostgreSQL with RLS. They cover:
  - the device-address guard and glob patterns;
  - regions (loop refused) and sites (duplicates, If-Match, field-level audit);
  - credential validation and encryption: the stored data never contains the secret; a sealed secret copied to another row does not decrypt; rotation; nothing secret in responses or the audit log;
  - OLT validation (wrong credential kind, metadata address), events and in-transaction audit;
  - scopes: a site-limited engineer sees only that site, cannot create in or move OLTs to another site, and cannot manage credential sets;
  - reconciliation across two snapshots with six different changes;
  - ONU filters, `external_ref` uniqueness, state changes including a late observation, history and events;
  - the model catalogue (built-ins read-only, tenant model wins, regex syntax refused);
  - tenant isolation.
- `verify.sh` passes in full: 103/103 tests, 12/12 end-to-end checks and the container image (253 MB) with the Compose stack. The end-to-end check creates a site, credential set and OLT on the built `server.js` and confirms the secret is never returned.
- **A start-up race fixed:** two instances starting at once could both seed the built-in catalogue, and one failed. The end-to-end check caught it. Seeding of built-in models and roles is now serialised with an advisory lock (§6).

## 2. Endpoints

| Method & path | Permission | Notes |
|---|---|---|
| `GET/POST /regions`, `PATCH/DELETE /regions/{id}` | `site:read` / `site:write` (tenant-wide) | Additive to P4 §12 |
| `GET/POST /sites`, `GET/PATCH/DELETE /sites/{id}` | `site:read` / `site:write` | Filters `region_id`, `kind`, `tag`, `q`; delete refused while live OLTs remain |
| `GET/POST /credential-sets`, `GET/PATCH/DELETE /credential-sets/{id}` | `olt:read` / `olt:write` (tenant-wide) | `secret` write-only; `PATCH` with `secret` replaces it and sets `rotated_at`; delete refused while used |
| `GET/POST /olts`, `GET/PATCH/DELETE /olts/{id}` | `olt:read` / `olt:write` / `olt:delete` | Filters `site_id`, `lifecycle`, `reachability`, `vendor`, `tag`, `q`; delete is a soft delete, refused while ONUs remain |
| `GET /olts/{id}/boards`, `GET /olts/{id}/ports` | `olt:read` | Ports include SFP, ONU count and ONUs online; `include_removed` shows history |
| `GET /olts/{id}/capabilities` | `olt:read` | The driver's capability snapshot (`detected: false` until module 5 detects it) |
| `GET /olts/{id}/asset-history` | `olt:read` | Boards and SFPs discovered, installed, replaced and removed. Additive |
| `GET /onu-models`, `GET /onu-models/{id}` | `onu:read` | `equipment_id=` shows which models match an ID |
| `POST /onu-models`, `PATCH/DELETE /onu-models/{id}` | `template:write` (tenant-wide) | Tenant models only |
| `GET /onus`, `GET/PATCH /onus/{id}`, `GET /onus/{id}/state-history` | `onu:read` / `onu:update` | `oper_state=offline,los` takes a list |

## 3. Physical inventory reconciliation (D73)

A driver reads the OLT and passes a **snapshot**: OLT facts, boards by rack/shelf/slot, and ports by kind and rack/shelf/slot/port, each with its SFP. `applyInventorySnapshot()` compares the snapshot with the database in one transaction, while holding a lock on the OLT:

- **Boards:**
  - same position and same board → updated;
  - a different serial number or board type → the old row is marked removed and a new one inserted (`replaced`);
  - a board missing from the snapshot → marked removed.
- **Ports:** updated, added or marked removed in the same way.
- **SFPs:** identified by serial number, or by part number when the serial can't be read. An SFP is `installed`, `replaced` or `removed`.
- **Nothing is deleted.** Removed parts keep `removed_at`, so ONU links, history and reports stay intact. Positions are unique only among parts present now.
- **Asset history** (`inv.asset_event`, immutable): the first sync records parts as `discovered`; later syncs record `installed`, `replaced` and `removed`. This delivers part of FR-INV-024 (planned for R2) early, for OLT parts.
- **Events:** `olt.inventory_synced` after every sync, plus `olt.inventory_changed` with the list of differences when there are any. Webhooks and alarms can react to a board swap.

## 4. Scopes (D74)

- A **site** grant covers the site, its OLTs and their ONUs; an **OLT** grant covers that OLT and its ONUs.
- Lists are filtered in SQL. A single object outside the scope answers **404**, so names and existence don't leak.
- Creating an OLT needs `olt:write` for its site; moving an OLT needs it for both sites.
- **Tenant-wide only:** credential sets, regions, creating or deleting sites, and tenant ONU models. These are shared across sites.
- **Wholesale delegation:** ONUs delegated to another tenant are visible there to holders of the permission tenant-wide. Their OLT details are not visible, because RLS hides the owner's OLT.

## 5. Security notes

- **Device addresses (D71).** The server opens connections to `mgmt_host`, so the API refuses the following, which could turn the server against itself or its cloud:
  - loopback and unspecified addresses (`127.0.0.0/8`, `0.0.0.0`, `::1`);
  - link-local addresses, including cloud instance metadata (`169.254.0.0/16`, `fe80::/10`);
  - multicast addresses;
  - the names `localhost` and `metadata.google.internal`.

  Private ranges are normal for OLTs and allowed. `FC_DEVICE_HOST_ALLOW` admits exact exceptions, such as a simulator on 127.0.0.1. Module 5 repeats the check after DNS resolution, so a host name that later resolves to a forbidden address is caught too.
- **Credentials (D70).** Each secret is sealed with AES-256-GCM under a fresh data key wrapped by the master key, with the row ID as additional authenticated data. Someone who can write to the database cannot move one OLT's secret to another row and have it work. `openCredential()` is the only way to the plaintext, and only drivers call it. Audit entries show `secret: [redacted]`.
- **Model patterns (D72).** Equipment-ID patterns are case-insensitive globs (`*`, `?`), not regular expressions. A tenant-supplied pattern can never make matching slow (ReDoS). The schema accepts only glob characters.

## 6. Other changes

- `auditInTx(req, tx, …)` (D76): domain changes write their audit entry inside their own transaction, so the entry commits or rolls back with the change. The HTTP hook then skips that request unless it ends in an error. This implements D64 (3); the inventory module uses it for every change.
- Built-in ONU models and roles are seeded under advisory locks, so several processes can start at the same time.
- Migration 230: `inv.credential_set.secret_fields`, plus listing indexes and an asset-history index by OLT.

## 7. Decisions requested

| # | Decision |
|---|---|
| D70 | Credential secrets are write-only, sealed per row (row ID as AAD), validated per kind; the API shows only which secret fields are set; credential sets are managed tenant-wide; `openCredential()` is the only plaintext path (drivers). |
| D71 | Management addresses that are loopback, link-local (incl. cloud metadata), unspecified or multicast are refused; `FC_DEVICE_HOST_ALLOW` lists exceptions; the driver runtime re-checks after DNS. |
| D72 | ONU model equipment-ID patterns are case-insensitive globs, not regular expressions (amends the P3 column comment); built-in models are synced from code and read-only; tenant models win. |
| D73 | Physical inventory is reconciled from driver snapshots without deleting rows (`removed_at`), with asset history (discovered / installed / replaced / removed) and `olt.inventory_synced` / `olt.inventory_changed` events. |
| D74 | Scope semantics: site grants cover their OLTs and ONUs; out of scope is 404; creating and moving need the target site in scope; credential sets, regions, site creation/deletion and tenant ONU models need tenant-wide permission; delegated ONUs need tenant-wide permission in the delegate tenant. |
| D75 | OLT removal is a soft delete (name reusable), refused while ONUs remain; site deletion refused while live OLTs remain; `setOnuOperState()` is the only writer of ONU operational state and ignores observations older than the current state. |
| D76 | `auditInTx()` records domain changes inside their transaction; the HTTP hook records such requests only when they fail. Additive endpoints: `/regions`, `/olts/{id}/boards`, `/olts/{id}/asset-history`. |
