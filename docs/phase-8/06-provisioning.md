# FiberCore OSS — Phase 8, Module 6: Provisioning and Discovery

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-006 |
| Phase     | 8 — Backend modules (module 6 of 8, FC-P7-001 §15) |
| Status    | **Proposed** (D85–D92), for approval |
| Date      | 2026-12-16 |
| Inputs    | SRS FR-PRV-001…012, FR-DSC-001…006, FR-SVC-001…005; DB design (`prov.*`, `svc.*`); API design FC-P4-001 (`/onus`, `/discovery`, `/expected-onus`, catalogue); driver design FC-P5-001 §7 (plans, executor); D51–D84 |
| Code      | [`server/src/modules/provisioning/`](../../server/src/modules/provisioning/) (`catalog.ts`, `engine.ts`, `routes.ts`); Huawei lifecycle in [`packages/drivers/src/huawei/`](../../packages/drivers/src/huawei/); SDK 1.2 in [`packages/driver-sdk/`](../../packages/driver-sdk/); migration [`250_provisioning.sql`](../../server/migrations/250_provisioning.sql); tests [`server/test/provisioning.test.ts`](../../server/test/provisioning.test.ts) |
| Next      | Module 7 — Telemetry and faults (SNMP polling, traps, optical levels, alarms and incidents) |

---

## 1. Summary

FiberCore now provisions ONUs. A new ONU that appears on an OLT is listed as unconfigured. An operator authorizes it with a service template, or FiberCore provisions it by itself when the serial was pre-registered or an auto-authorization rule matches. Every provisioning is a job: planned by the driver, executed step by step with each step persisted, verified by reading the configuration back, and rolled back on the device when a step fails.

| Capability | How |
|---|---|
| Service catalogue (FR-SVC) | VLANs, bandwidth profiles (DBA and downstream rate), **versioned service templates** with typed parameters (`string`, `integer`, `boolean`, `vlan`, `secret`) that can fill a service's VLAN or user VLAN (`{{cvlan}}`). Old versions stay; ONUs record the version they were provisioned with |
| Provision (FR-PRV-001…005) | `POST /onus` (or authorize from discovery). Checks: OLT lifecycle and capability, PON port of that OLT, template technology against the port, OLT profiles against the last profile sync, serial unique. The ONU index is reserved in the same transaction; the ONU is created as `provisioning` and the job is queued |
| Transactional execution (FR-PRV-006/007) | The driver's plan runs in the SDK `PlanExecutor`; each step's record is stored in `ops.job_step.record`, so a restarted worker resumes or compensates. After the last step the ONU configuration is **read back** and compared with the intent |
| Rollback | A failed step compensates the steps before it in reverse order. A clean rollback removes the ONU record and releases its index and service ports; the unconfigured ONU returns to the list. The job ends `rolled_back` |
| Drift | When a compensation fails, the ONU stays as `failed` with `drift_status = drift`, and the job ends `failed` saying the device may differ. Deleting the ONU cleans the device |
| Dry run (FR-PRV-008) | `?dry_run=true` returns the exact command plan and the ONU index it would use, without writing to the device or reserving anything |
| ONU actions | `enable`, `disable`, `suspend`, `resume`, `reboot` as jobs; admin state follows. Factory reset needs TR-069 and is refused with 422 until the ACS integration exists |
| Delete | `DELETE /onus/{id}` removes the ONU from the device (only if the device still holds that serial at that position), then forgets it. `?force=true` forgets it when the OLT cannot be reached and says so in a warning |
| Discovery (FR-DSC) | `POST /olts/{id}/discover` and a scheduled discovery (every 2 min per OLT by default, `driver_settings.discovery_interval_s`). New ONUs become `prov.unauthorized_onu` rows and emit `onu.discovered`; ONUs no longer seen become `gone`; `ignore` hides one (until a date, if given) |
| Zero-touch | A pre-registered serial (`/expected-onus`, scoped to the tenant, a site, an OLT or a PON port) is provisioned with its template and parameters as soon as it is discovered. Otherwise auto-authorization rules are tried in priority order (OLTs, PON ports, serial prefixes, equipment-ID globs). Each is a normal provisioning job requested by `system` or by the rule |
| Import | `POST /olts/{id}/sync` with `import_onus: true` adopts the ONUs already configured on the OLT (`management_mode = imported_custom`) and reserves their indexes |
| OLT profiles | Profile sync reads line and service profiles; `GET /olts/{id}/profiles` lists them for template authors |

## 2. The provisioning job

```
request ─► validate ─► reserve ONU index ─► inv.onu (provisioning) + intent ─► job onu.provision
job: connect ─► driver.planProvision(intent) ─► store plan (ops.job.plan)
     ─► PlanExecutor: step 1 … n, each persisted ─► verify (read back)
        ├─ ok ─────────► provisioned / enabled, intent applied, onu.provisioned, oper state
        ├─ rolled back ─► ONU forgotten, allocations released, discovery row back to pending
        └─ drift ───────► ONU failed + drift, job failed
```

Allocation: values come from the driver manifest's `resource_pools` (Huawei: ONU ID 0–127 per PON, service port 0–65535 per OLT), narrowed by `driver_settings.resource_pools`. The lowest free value is taken with `INSERT … ON CONFLICT DO NOTHING`, so two concurrent requests never get the same value. Values the device already uses outside FiberCore are excluded (SDK 1.2 `readUsedResources`).

Connection failures before any step ran are retried once (`max_attempts = 2`); a final failure removes the request as a clean rollback would.

## 3. Huawei SmartAX ONU lifecycle

| Operation | Commands (in `interface gpon F/S` or config mode) | Compensation |
|---|---|---|
| Add ONU | `ont add P ID sn-auth SN omci ont-lineprofile-name … ont-srvprofile-name … desc "…"` | `ont delete P ID` |
| Each service | `service-port IDX vlan SVLAN gpon F/S/P ont ID gemport G multi-service user-vlan CVLAN tag-transform translate` | `undo service-port IDX` |
| Enable / disable | `ont activate` / `ont deactivate` | the opposite |
| Reboot | `ont reset P ID` (confirmed) | — |
| Delete | `undo service-port port F/S/P ont ID`, `ont delete P ID` | — |
| Verify | `display ont info F S P ID`, `display service-port port F/S/P ont ID` | — |

The simulator implements all of these with the OLT's own failure messages (unknown VLAN, index in use, unknown profile), so rollback is tested against realistic rejections. The driver stays `experimental` until real-device fixtures certify it (D83).

## 4. API added

| Method and path | Permission |
|---|---|
| `GET/POST /vlans`, `DELETE /vlans/{id}` | `template:read` / `template:write` |
| `GET/POST /bandwidth-profiles`, `PATCH /bandwidth-profiles/{id}` | `template:read` / `template:write` |
| `GET/POST /service-templates`, `GET/PATCH /service-templates/{id}`, `POST /service-templates/{id}/versions` | `template:read` / `template:write` |
| `POST /onus` (`?dry_run`, `?wait`) | `onu:provision` on the OLT |
| `DELETE /onus/{id}` (`?force`, `?dry_run`, `?wait`) | `onu:delete` |
| `POST /onus/{id}/enable · disable · suspend · resume` | `onu:suspend` |
| `POST /onus/{id}/reboot` | `onu:reboot` |
| `POST /onus/{id}/factory-reset` | `onu:factory_reset` (422 for now) |
| `GET /discovery/unauthorized-onus` | `discovery:read` |
| `POST /discovery/unauthorized-onus/{id}/authorize · ignore` | `discovery:authorize` |
| `POST /olts/{id}/discover` | `discovery:authorize` |
| `GET /olts/{id}/profiles` | `olt:read` |
| `GET/POST /expected-onus`, `GET/DELETE /expected-onus/{id}` | `discovery:read` / `onu:provision` (tenant-wide) |
| `GET/POST /auto-authorization-rules`, `PATCH/DELETE …/{id}` | `discovery:read` / `onu:provision` (tenant-wide) |

Job responses gain `requested_by {type, id}`. Events: `onu.provisioning_started`, `onu.provisioned`, `onu.provisioning_failed`, `onu.deleted`, `onu.admin_state_changed`, `onu.rebooted`, `onu.discovered`, `onu.imported`.

## 5. Verification

| Check | Result |
|---|---|
| Server tests | 124/124, including `provisioning.test.ts` (10) over SSH against the simulator: import, catalogue, discovery → authorize → verify, dry run, validation, rollback on a rejected VLAN, actions, pre-registration and rule zero-touch, delete and ghost delete |
| Driver SDK tests | 37/37 (executor: a rejected single command is not compensated; a timed-out step still is) |
| Driver tests | 8/8 (Huawei lifecycle, rollback, profiles, serial forms) |
| `verify.sh` | type check, build, migrations (19), end-to-end on the built `server.js`, Docker image and Compose |

## 6. Limits of this release

- Serial-number authentication only (password and LOID come with the next driver families).
- WAN settings other than bridge (PPPoE, DHCP, static) need TR-069; templates accept them and warn.
- Changing an ONU's template (re-provision with a diff plan) is not yet exposed; delete and provision again.

## 7. Decisions

| ID | Decision |
|---|---|
| D85 | The executor does not compensate a step whose single command the device **rejected** (nothing was applied); a step that failed any other way (timeout, lost session) is still compensated. Compensation failures mark drift. |
| D86 | Jobs can end `succeeded_with_warnings`, `rolled_back` or `failed` from a handler result (`JobOutcome`), so a clean rollback is not reported as a crash and is not retried. |
| D87 | A provisioning that rolls back cleanly removes the ONU record and releases its reservations; the unconfigured ONU returns to the discovery list. Only drift leaves a `failed` ONU behind. |
| D88 | Service template specs gain an optional `olt_profiles {line, service}` (additive to the API design) for OLTs that provision through named profiles; checked against the last profile sync. |
| D89 | Serials are stored in vendor form (`HWTC1A2B3C4D`); the 16-hex and dashed forms are accepted and converted everywhere. |
| D90 | Discovery provisions automatically only from a pre-registration first, then from enabled rules by priority; a rule must have at least one match condition. Auto-provisioning uses the same job and checks as a manual request. |
| D91 | SDK 1.2 (additive): `InventoryFacet.readUsedResources()` so allocation skips values the device already uses outside FiberCore. |
| D92 | Factory reset and non-bridge WAN modes are refused or warned about until the ACS (TR-069) integration exists, rather than half-done over OMCI. |
