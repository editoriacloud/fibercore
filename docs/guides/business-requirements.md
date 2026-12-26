# FiberCore OSS — Business Requirements Document (BRD)

| Field | Value |
|---|---|
| Document | FC-BRD-001 |
| Applies to | FiberCore OSS 0.9.0-dev |
| Derived from | The project brief, [FC-P1-001 Market research](../phase-1/01-market-research-and-architecture.md), [FC-P2-001 SRS](../phase-2/01-software-requirements-specification.md) §1.2 (business goals G1–G7) |
| Detailed requirements | The SRS holds the functional (FR-*) and non-functional (NFR-*) requirements. This document states the business case and maps it to them |

---

## 1. Purpose

Internet service providers that run fibre (GPON/EPON) networks manage their OLTs with vendor tools, spreadsheets and cloud services that each cover part of the job. This document states what the business needs from FiberCore, who it serves, how success is measured, and where the current release stands.

## 2. Problem statement

| # | Problem today | Business effect |
|---|---|---|
| P1 | Each OLT vendor has its own management system; mixed fleets need several tools | Staff trained on several tools; vendor lock-in when buying hardware |
| P2 | Authorizing an ONU means typing vendor CLI commands or using a cloud tool that needs the OLT reachable from the internet | Slow installs, configuration mistakes, OLT management planes exposed |
| P3 | A fibre cut raises dozens of "ONU offline" alarms and no root cause | Slow fault finding, wasted truck rolls, longer outages |
| P4 | Billing and CRM cannot control the network directly | Manual suspend/resume, errors, delays in service activation |
| P5 | The passive plant (splitters, fibres, panels, splices) lives in spreadsheets, if anywhere | Technicians cannot find paths; loss budgets unknown; outages take longer |
| P6 | Equipment stock is not tied to what is installed | Lost ONUs and SFPs, no warranty (RMA) trail |
| P7 | Small ISPs only have shared hosting; large ones need high availability | No single product fits both |

## 3. Business objectives and measures

| ID | Objective | Measure of success | Status in 0.9.0-dev |
|---|---|---|---|
| G1 | One platform for a mixed-vendor PON fleet | OLTs of several vendors managed with the same screens and API | Huawei MA5600/MA5800 and ZTE ZXA10 C300/C320/C600 drivers delivered (ZTE `experimental` until run on a real device), plus a generic SNMP driver for any OLT; VSOL and others through the same SDK |
| G2 | ONU activation under 30 s of operator effort | Authorize from the Unconfigured list in one dialog, or automatically by rule | Delivered: one-dialog authorize with preview, auto-authorization rules, rollback on failure |
| G3 | Automatic fault localisation, one incident per root cause | A splitter or PON failure raises one incident naming the probable cause | Delivered: incident correlation on the documented ODN tree (PON, splitter) |
| G4 | Business systems control and observe the network through the API | Every UI action available in the API; events pushed by webhooks | Delivered: OpenAPI 3.1 contract, typed SDK, 50+ signed webhook events, realtime stream |
| G5 | Runs anywhere from one codebase | Same release on cPanel, Linux, Docker, Kubernetes | Delivered and verified on cPanel-style (Passenger) start, systemd and Docker Compose; Kubernetes by Helm charts for the core and collectors (rendered commands run against the release; a real-cluster install is pending) |
| G6 | 500+ OLTs and 100,000+ ONUs per installation | Polling and API keep up at that size | Measured with simulated OLTs at 500 OLTs and 100,005 ONUs ([FC-P10-006](../phase-10/06-load-test.md)): all polled within the detection target, reads at a p95 of 60 ms, ingestion 77,000 rows/s. Mixed reads 1,248 req/s per instance with `FC_API_PROCESSES=4` on the same 4 vCPU host as PostgreSQL ([FC-P10-008](../phase-10/08-multi-process-api.md)); not yet run on real OLTs at that size |
| G7 | Enterprise security, audit and multi-tenancy | Tenant isolation, roles, two-step sign-in, tamper-evident audit | Delivered: forced row-level security, 11 built-in roles plus custom roles with scopes, TOTP, hash-chained audit, encrypted secrets |

## 4. Stakeholders and users

| Stakeholder | Interest |
|---|---|
| ISP owner / management | Lower operating cost, faster activation, fewer outages, no vendor lock-in |
| NOC operators | One view of the network; alarms that point at the cause |
| Provisioning and support staff | Fast, safe ONU activation and customer troubleshooting |
| Network engineers | Templates, configuration backups and history, safe changes |
| Field technicians | Signal readings and fibre paths on a phone; stock they carry |
| Storekeepers | Stock from receipt to installation, RMA and scrap |
| Planners | Documented passive network and maps |
| Auditors | A complete, tamper-evident record |
| Billing/CRM vendors and integrators | A stable API and events |
| Resellers / wholesale customers | Manage only their own customers on shared infrastructure |
| Hosting providers / IT | Simple installation, low resource use, standard operations |

## 5. Scope

**In scope:** OLT and ONU inventory and lifecycle; discovery and provisioning; service templates; telemetry (optical, status) and alarms; incident correlation; OLT configuration backups; passive network documentation (splitters, fibres, cables, ODF/patch panels, splices, trace); maps; field view; stock and warehouses; users, roles, API keys, webhooks, audit; multi-tenancy; the public API and SDK; deployment on cPanel, Linux, Docker and Kubernetes.

**Out of scope (by the brief):** billing, invoicing, payments, CRM, ERP and ticketing. FiberCore integrates with them through the API and webhooks; it does not replace them.

## 6. Business requirements

| ID | Requirement | Objective | SRS reference |
|---|---|---|---|
| BR-01 | Manage OLTs of different vendors through one interface | G1 | FR-DRV-*, FR-INV-* |
| BR-02 | Import ONUs already configured on an OLT without re-provisioning | G1, G2 | FR-PRV-012, FR-INV-* |
| BR-03 | Authorize an ONU in one step, with a preview of the commands and automatic rollback on failure | G2 | FR-DSC-*, FR-PRV-* |
| BR-04 | Authorize ONUs automatically by rules | G2 | FR-DSC-* |
| BR-05 | Show signal levels and status per ONU, with history | G3 | FR-TEL-* |
| BR-06 | Raise one incident per physical cause, not one alarm per ONU | G3 | FR-FLT-* |
| BR-07 | Document the passive network and compute loss budgets and fibre paths | G3 | FR-ODN-* |
| BR-08 | Back up OLT configurations and show what changed | G7 | FR-CFG-* |
| BR-09 | Offer every function through a documented, versioned API, with SDK | G4 | FR-API-* |
| BR-10 | Push network events to other systems reliably and securely | G4 | FR-WHK-* |
| BR-11 | Track equipment stock from receipt to installation, linked to devices | G1 | FR-INV-* (passive and physical assets) |
| BR-12 | Isolate tenants and resellers; limit users to their role and area | G7 | FR-IAM-*, FR-TEN-* |
| BR-13 | Keep a tamper-evident record of every change and device command | G7 | FR-AUD-* |
| BR-14 | Install on shared hosting without root, and scale out on servers | G5, G6 | FR-SYS-*, NFR-PORT-*, NFR-SCAL-* |
| BR-15 | Work in the field on a phone, in English, French, Swahili and Arabic | G2, G3 | FR-ODN-*, UI design FC-P6-001 |

## 7. Constraints

- PostgreSQL 15+ is the only required service (MySQL/MariaDB not supported; decision D2). Redis is optional.
- Node.js 22+; one release file with no native modules, so it installs where npm cannot run.
- OLT management interfaces must not need to be exposed to the internet (remote collector).
- No customer billing data is stored.

## 8. Assumptions

- Operators can reach their OLTs over SSH (or Telnet) and SNMP from the FiberCore host or a collector.
- OLT vendors keep CLI output stable within a firmware family; drivers declare the families they support.
- ONU-side settings (Wi-Fi, LAN) are handled by a TR-069/TR-369 ACS, integrated later (FC-P1-001 §7.5).

## 9. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Vendor CLI differences between firmware versions | Provisioning failures | Plans with verify and rollback; capability declarations per family; simulator-based tests; certification levels |
| Two vendor drivers complete; ZTE not yet run on a real device | Limits G1 for other vendors; ZTE formats may differ by firmware | ZTE parsers are pure functions, so a capture from a device is a one-file fix and test; the generic SNMP driver lets any OLT be watched meanwhile |
| Scale measured on simulators only | Real OLTs answer slower, so more jobs run at once | `FC_WORKER_CONCURRENCY` and more worker processes; the load harness can be rerun on any hardware |
| Shared hosting limits (idle shutdown, no UDP) | Missed polls or traps | Keep-alive cron, database leases, remote collector |
| Loss of the master key | Stored device credentials unreadable | Documented offline key backup; setup reminds the operator; an external key store keeps the key with the service's own backups (FC-P10-014) |

## 10. Delivery status and roadmap

Phases 1–9 (research, requirements, database, API, drivers, UI design, deployment, backend modules, web UI) and Phase 10 steps 1–2 (API contract and Swagger UI; physical plant and stock) are delivered and approved. Phase 10 step 3 is this documentation set. The decisions are in [decisions.md](../decisions.md). Phase 10 step 5 added the ZTE driver (G1), step 6 measured G6 at full size, steps 7–8 met the read-throughput target (NFR-PERF-002), and step 9 lets a remote collector poll and configure OLTs that the server cannot reach, so management interfaces stay off the internet. Step 10 ships Helm charts for Kubernetes (G5), step 11 single sign-on through OpenID Connect with group-to-role mapping (FR-IAM-009), step 12 pinned keys for remote collectors, step 13 master-key rotation while running (FR-SYS-007), step 14 external key stores for the master key (NFR-SEC-002), and step 15 field recordings: a read-only, anonymised recording of any OLT, replayed as fixtures, and the rule that certifies a family from two real devices. The next candidates, in the order the business case suggests: the first real-device recordings (an operator with a ZTE or Huawei OLT runs `driver-record`), runtime driver install and declarative profiles, and ACS integration.
