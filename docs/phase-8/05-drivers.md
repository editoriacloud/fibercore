# FiberCore OSS — Phase 8, Module 5: Driver Runtime and the First Driver Family

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-005 |
| Phase     | 8 — Backend modules (module 5 of 8, FC-P7-001 §15) |
| Status    | **Approved 2026-12-16** (D77–D84) |
| Date      | 2026-12-16 |
| Inputs    | Driver design FC-P5-001 (D30–D36); SRS FR-DRV-001…014, FR-INV-004/005, FR-AUD-002; API design FC-P4-001 (`/olts/test-connection`, `/olts/{id}/sync`, `/jobs`); D51–D76 |
| Code      | [`server/src/modules/drivers/`](../../server/src/modules/drivers/), [`server/src/modules/jobs/`](../../server/src/modules/jobs/), [`packages/drivers/`](../../packages/drivers/), SDK 1.1 in [`packages/driver-sdk/`](../../packages/driver-sdk/); migration [`240_drivers.sql`](../../server/migrations/240_drivers.sql); tests [`server/test/drivers.test.ts`](../../server/test/drivers.test.ts), [`packages/drivers/test/`](../../packages/drivers/test/) |
| Next      | Module 6 — Provisioning and discovery (authorize flow, service templates, PlanExecutor on `ops.job_step`, Huawei ONU lifecycle) |

---

## 1. Summary

FiberCore now talks to OLTs. An operator can test a connection before saving an OLT. Synchronising an OLT detects its driver, records its identity and capabilities, and reconciles its chassis (boards, PON and uplink ports, optical modules) into the inventory from module 4. All device work runs as jobs that can be watched through `/jobs`.

| Capability | How |
|---|---|
| Driver registry (FR-DRV-001/002) | Bundled drivers are checked against the SDK version. Detection runs every driver's pure `detect()` on SNMP `sysObjectID`/`sysDescr` and the CLI login banner. The highest confidence wins; ties go to the more certified family. `driver_mode = pinned` skips detection |
| Transports (FC-P5-001 §8) | **SSH** (`ssh2`: password, key and keyboard-interactive; host-key pinning; legacy algorithms only per OLT). **Telnet** (built-in IAC negotiator and login dialog; only when the OLT lists `telnet`). **SNMP** v2c/v3 (`net-snmp`: GET, GETBULK walk, SET with the write community) |
| Host safety (D71) | The management host is checked again **after DNS resolution**, and the session connects to the checked address. A name cannot resolve to loopback or cloud metadata |
| Managed sessions | Credentials are opened only in the runtime. The CLI engine is built from the driver's dialect. Every CLI command and SNMP SET is recorded in `audit.device_command` with its output excerpt and duration (FR-AUD-002) |
| Connection test | `POST /olts/test-connection` reports reachability, credentials, detected driver, family, model, firmware, capabilities and the SSH host key, with a separate check per channel |
| OLT sync | `POST /olts/{id}/sync` runs a job. It identifies the device and stores the driver, version, vendor, model, firmware and capability snapshot. It reconciles the chassis through `applyInventorySnapshot` and sets reachability, emitting `olt.reachability_changed` |
| Scheduled sync | The leader queues a sync for every staging or active OLT whose last sync is older than 6 h (configurable per OLT). Unreachable OLTs are retried at most every 15 min |
| Jobs API | `GET /jobs` (filters: status, kind, OLT, target, parent), `GET /jobs/{id}?wait=…&include=steps` (long-poll), `POST /jobs/{id}/cancel` |
| First driver family | **Huawei SmartAX** MA5600T/MA5608T/MA5683T and MA5800-X2/X7/X15/X17 (GPON, XG-PON, XGS-PON): detection, identity, chassis, ONU list and status, autofind discovery and uptime. **Generic SNMP** for any other SNMP device: identity and uptime |
| Simulator | `node server.js simulate-olt` serves an in-memory MA5800 over SSH and Telnet. You can try FiberCore without hardware; the tests and the end-to-end check use the same simulator over real sockets |

**Left for module 6** (they belong with the provisioning flow): ONU lifecycle plans (provision, delete, enable, disable, reboot), the `PlanExecutor` store on `ops.job_step`, ONU import (`import_onus`), and profile and VLAN reads into the service catalogue. Telemetry polling and storage are module 7; the driver facets they need (`readOnuStatus`, `readOltHealth`) already exist and are tested.

## 2. Endpoints

| Method and path | Permission | Notes |
|---|---|---|
| `GET /drivers` | `olt:read` | Installed drivers, families, certification, capabilities, and any refused drivers |
| `POST /olts/test-connection?wait=0..60` | `olt:write` | Body: connection parameters, plus inline `cli_credentials`/`snmp_credentials` or existing credential set ids. `200` with the finished job, or `202` with `Location` |
| `POST /olts/{id}/sync?wait=0..60` | `olt:sync` on the OLT | Body `{scope: [inventory, onus]}`. Returns the queued or running sync if there is one. `409` for planned or decommissioned OLTs. `import_onus` answers `422` until module 6 |
| `DELETE /olts/{id}/ssh-host-key` | `olt:write` on the OLT | Clears a pinned key after an expected key change; audited with the old fingerprint |
| `GET /jobs`, `GET /jobs/{id}`, `POST /jobs/{id}/cancel` | `job:read` / `job:cancel` | OLT jobs are visible within the caller's OLT scope. Other jobs are visible to tenant-wide readers and their requester |

`GET /olts/{id}` now includes `ssh_host_key`. Device errors map to the problem catalogue:
- unreachable → `olt_unreachable` (409);
- timeout → `device_timeout` (504);
- authentication failure, rejected command or parse error → `device_error` (502), with `driver_code` and, for host keys, `reason: host_key_mismatch`;
- unsupported → `capability_not_supported` (422).

## 3. Session flow

```mermaid
sequenceDiagram
  participant J as Job (worker)
  participant R as Runtime
  participant O as OLT
  participant D as Driver
  J->>R: connect(target)
  R->>R: resolve DNS, re-check host (D71)
  R->>O: SNMP GET sysDescr, sysObjectID, sysName (if SNMP credentials)
  R->>O: SSH or Telnet login, read banner until quiet
  R->>R: pinned driver or registry.detect(facts)
  R->>O: CLI engine (driver dialect): first prompt
  R->>D: open({cli, snmp}) with audited channels
  D-->>J: session: identity, capabilities, facets
  J->>D: inventory.readChassis()
  J->>J: applyInventorySnapshot, capabilities, reachability (one transaction)
```

The runtime never throws for device problems. It returns per-channel checks, so a connection test can show everything that went wrong, and a sync turns the first failure into a problem.

## 4. Huawei driver notes (D83)

- Detection: `sysObjectID` under `1.3.6.1.4.1.2011.`, `Huawei Integrated Access Software` or `SmartAX` in sysDescr or the banner, and `MA56xx`/`MA58xx` model names. A matching OID plus model gives 0.9 or more.
- Commands (read-only):
  - `display version`
  - `display board 0`
  - `display board 0/S` for PON and uplink boards in a normal state
  - `display ont info 0 all`
  - `display ont autofind all`
- Board roles come from board names (GP*/XG*/XS* PON, MP* control, NX*/X2C*/GIC* uplink, PIL* power). Empty slots are skipped. A failed board is kept but its ports are not queried.
- "No ONT" and "no autofind" answers are empty lists, not errors.
- The column formats follow vendor documentation and are **not yet certified against real devices**. The families ship as `experimental`, and the parsers are pinned by fixtures before certification (FC-P5-001 §11). A recorded session from a real MA5608T/MA5683T/MA5800 is the fastest way to certify them.

## 5. Security notes

| Concern | Control |
|---|---|
| Credentials | Opened only in the runtime, never passed to drivers. Inline test credentials are sealed into the job (context `ops.job:olt.test_connection`) and removed when the job ends, whether it succeeds or fails. The request audit redacts `secret` |
| SSH man-in-the-middle | TOFU host-key pin. A mismatch blocks all sessions, marks the OLT unreachable and needs an audited administrator action |
| Old crypto | Legacy KEX, ciphers and host-key types are off unless enabled for that OLT |
| Server-side request forgery | Host guard before and after DNS. The session connects to the address that was checked |
| Command injection | Drivers can only send SDK `SafeCommand`s (validated tokens, one line each) |
| Traceability | Every CLI command and SNMP SET is in `audit.device_command`, linked to the job |

## 6. Other changes

- Migration `240_drivers.sql`: `inv.olt.ssh_host_key`, `ssh_host_key_at`; due-sync index.
- SDK 1.1.0 (additive): `Driver.cli_dialect`; `InventoryFacet.readChassis()` with `ChassisInventory`, `BoardInfo`, `PortInfo` and `OpticalModuleInfo`; `packages/driver-sdk/src/index.ts` as the single entry point.
- `FcModule.commands[*].noDatabase` lets a CLI command run without configuration (`simulate-olt`).
- The Dockerfile copies `packages/` into the build stage. `npm test` also runs `packages/drivers`.

## 7. Decisions requested

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D77 | Bundled drivers are source packages compiled into `server.js`, behind a registry with an SDK-major check and certification tie-break | Load drivers from `node_modules` at runtime | One artefact for cPanel/Docker; no runtime download (D36) |
| D78 | SDK 1.1: `cli_dialect` on the driver; `readChassis()` facet | Drivers open their own sockets; separate per-role reads | The core owns sockets, credentials and audit; one call gives a consistent chassis view |
| D79 | Audit every CLI command and SNMP SET (not SNMP reads) | Audit only writes | Operators need to see exactly what touched the device; polling reads would flood the log |
| D80 | SSH TOFU then strict; administrator clears the pin; legacy algorithms and Telnet per OLT | Accept any key; global legacy switch | Detects man-in-the-middle and replaced devices without blocking old OLTs |
| D81 | Connection test as a job with sealed, self-erasing inline secrets; failed tests succeed with `ok: false` | Synchronous test in the API process | The API stays responsive, results use the same job/realtime path, and secrets never sit in plain text |
| D82 | One device job per OLT; single-attempt syncs, deduplicated; 6 h schedule, 15 min back-off for unreachable OLTs | Retries with back-off per job | Avoids hammering an unreachable OLT and piling up jobs; the schedule is the retry |
| D83 | Huawei driver ships read-only and `experimental` until real-device fixtures certify it; generic SNMP fallback | Claim certified support now | Honest support status; any SNMP OLT can still be added and watched |
| D84 | `/jobs` API with OLT-scoped visibility; `simulate-olt` CLI | Jobs visible tenant-wide only | Site-scoped technicians see their own OLTs' work; anyone can try the product without hardware |

## 8. Verification

- `packages/drivers`: 5 tests. Detection, the manifest, and the full read path through the CLI engine against the simulator (paged and chunked output). Empty-answer handling. Parser tolerance.
- `server/test/drivers.test.ts`: 11 tests on real sockets:
  - registry tie-break and SDK check;
  - the host guard after DNS;
  - SSH login, wrong password, pinned-key mismatch and closed port;
  - Telnet negotiation and login;
  - connection test with secret erasure;
  - sync: identity, capabilities, 7 boards, 36 ports, device-command audit, idempotent re-sync, and change detection;
  - host-key change and reset;
  - unreachable OLT;
  - jobs API and scopes;
  - the schedule.
- End to end on the built artefact: the bundled `simulate-olt` over SSH, then a connection test and a full sync through the API.
