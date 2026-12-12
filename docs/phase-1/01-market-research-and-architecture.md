# FiberCore OSS — Phase 1: Market Research & Architecture Recommendation

| Field    | Value                                                     |
|----------|-----------------------------------------------------------|
| Document | FC-P1-001                                                 |
| Phase    | 1 — Market research, competitive analysis, architecture   |
| Status   | **Approved 2026-12-12** (see `docs/decisions.md`)          |
| Date     | 2026-12-12                                                |
| Next     | Phase 2 — Software Requirements Specification (SRS)       |

> **How to read this document.** Sections 1–5 cover the market. Sections 6–9 give the architecture recommendation, including the places where I recommend **changing the original brief** (§7). Section 11 lists the decisions I need you to approve before Phase 2 starts.

---

## 1. Executive summary

1. **The market splits into three groups, and none of them covers the whole need.**
   - **Vendor element management systems (EMS)** such as Huawei iMaster NCE, ZTE ElasticNet UME / NetNumen, FiberHome UNM2000, Nokia Altiplano and Calix: deep, but they only manage one vendor's hardware, cost a lot, are hard to run, and have weak or closed northbound APIs.
   - **Multi-vendor SaaS tools** such as SmartOLT and AdminOLT: cheap and quick to start with, but cloud-only. They need the OLT management plane reachable from the vendor's cloud, have no model of the passive network (splitters, fibre), only correlate alarms in a basic way, and treat the API as an add-on.
   - **Open-source building blocks** such as VOLTHA/SEBA, GenieACS, LibreNMS/Zabbix and NetBox: each is strong at one job (disaggregated OLTs, TR-069, SNMP monitoring, inventory). None of them is a complete GPON management layer for the Huawei, ZTE and VSOL equipment that most ISPs run.

2. **The opening for FiberCore** is a product that is all of these at once:
   - **API-first**, with webhooks: an event-push integration layer for billing, CRM and ERP systems.
   - **Aware of the passive network.** It models the whole OLT → PON → splitter → ONU tree, so it can find the probable fault instead of raising 64 separate "ONU offline" alarms.
   - **Deployable anywhere from one codebase**: cPanel, VPS, Docker, Kubernetes, on-premise or cloud. A **remote collector** removes the need to expose OLTs to the internet.
   - **Safe to change things with**: provisioning plans are previewed (dry-run), then applied, can be rolled back, and are audited.

3. **Recommended architecture.** A modular monolith in TypeScript on Fastify, built as a pnpm/Turborepo monorepo:
   - One artifact runs in different **process roles** (`all`, `api`, `worker`, `poller`, `scheduler`, `collector`).
   - **Vendor drivers are versioned plugin packages** behind interfaces split by capability.
   - **PostgreSQL** for transactional data, with native partitioning or optional TimescaleDB for metrics.
   - A **queue abstraction**: BullMQ on Redis, or a PostgreSQL-backed queue where Redis isn't available (cPanel).
   - A **transactional outbox** that feeds both webhooks and WebSockets.

4. **Changes to the brief that need your approval** (details in §7):
   - Drop MySQL/MariaDB from v1.
   - Make Redis optional, not required.
   - Store metrics outside Prisma.
   - Accept that cPanel mode is for small deployments.
   - Use a TR-069/TR-369 ACS for ONU-side (Wi-Fi/LAN) configuration instead of OMCI alone.
   - Treat the remote collector as a core part of the architecture.

---

## 2. Research scope and method

- **Product categories studied:** vendor EMS/NMS, multi-vendor SaaS OLT managers, ISP business platforms that include OLT modules, open-source network management, and fibre GIS/ODN documentation tools.
- **Comparison criteria:** vendor coverage, provisioning model, monitoring depth, alarm intelligence, ODN/topology modelling, API and integration, deployment model, security, multi-tenancy, scalability, and the commercial model.
- **Where the information comes from:** public product documentation, published API references, vendor CLI/MIB references, and common operator practice in GPON networks. Feature details marked *(reported)* come from public material or operator reports that should be checked against a live trial before we quote them in sales material. Prices are left out on purpose, because they change often and depend on the region.

---

## 3. Market landscape

### 3.1 Vendor EMS / NMS (single-vendor, carrier grade)

| Product | Vendor | Strengths | Weaknesses (as an ISP sees them) |
|---|---|---|---|
| iMaster NCE (Access), formerly U2000/N2000 | Huawei | Very deep MA5600T/MA5800/EA5800 support. Templates, service provisioning, performance data, carrier-grade fault management. | Huawei-only. Heavy (needs dedicated servers or virtual machines, plus licences). Steep learning curve. Northbound interfaces (CORBA/XML/SNMP/REST) are complex and licensed. |
| ElasticNet UME / NetNumen U31 | ZTE | Full C300/C320/C600/C650 lifecycle. Strong performance and alarm handling. | ZTE-only, heavy, licensed northbound access, the UX feels like a desktop program. |
| UNM2000 / ANM2000 | FiberHome | Native AN5516/AN6000 support. | FiberHome-only. Little documentation in English. Integration is weak. |
| Altiplano + 5520 AMS | Nokia | Modern: SDN, NETCONF/YANG, BBF-aligned, intent-based. | Aimed at large operators. Expensive. Nokia-centric. |
| Calix Cloud / SMx, Adtran Mosaic | Calix, Adtran | Polished cloud platforms with subscriber analytics. | Locked to their own hardware ecosystem. North-America focused. |
| Web UIs and small EMS tools from VSOL, C-Data, BDCOM | Various | Free and bundled with the hardware. | One OLT at a time, no fleet view, almost no API. |

**Takeaway.** These tools set the **depth** standard: templates, performance history, fault management. They also show the **gap**: no ISP running a mixed fleet can use them as one pane of glass, and none of them is designed for integration.

### 3.2 Multi-vendor SaaS OLT managers

| Product | Model | Strengths | Weaknesses |
|---|---|---|---|
| **SmartOLT** | Cloud SaaS, priced per ONU | Wide vendor support (Huawei, ZTE, VSOL, FiberHome, C-Data, BDCOM and others). Lists unconfigured ONUs and authorizes them in one click. Simple UX. Built-in TR-069 for ONU Wi-Fi settings. Signal graphs. REST API. Quick onboarding. | See the deep dive in §4. |
| **AdminOLT** and similar regional SaaS tools | Cloud SaaS | Low cost, Spanish and Portuguese markets, similar authorization flow. | The same architectural limits as SmartOLT. Fewer vendors. Thinner API. |
| **UISP** (Ubiquiti) | Free, self-hosted or cloud | Excellent UX. Built-in CRM and billing. | Only manages Ubiquiti UFiber OLTs. |

### 3.3 ISP business platforms with OLT modules

Splynx, Powercode, Sonar, Visp and many regional billing systems have **OLT integrations**. Usually this means calling the SmartOLT API, or a thin set of SNMP checks for Huawei or ZTE. That shows **demand for a network layer with a solid API**: billing vendors would rather integrate with one good network API than write their own drivers. This is FiberCore's main channel strategy: become the network API that billing platforms build on.

### 3.4 Open source

| Project | What it does well | Why it isn't the answer on its own |
|---|---|---|
| **VOLTHA / SEBA** (ONF / LF Broadband) | Disaggregated OLT abstraction, OpenOLT, vOMCI, BBF-aligned. | Runs only on whitebox or OpenOLT-capable hardware. Doesn't manage installed Huawei, ZTE or VSOL OLTs through their CLI or SNMP. Needs Kubernetes and Kafka, which is too heavy for small and medium ISPs. |
| **GenieACS** | Mature, fast TR-069 ACS. | Only covers ONU/CPE-side configuration, nothing on the OLT side. **AGPL-3.0**: it can only be used as a separate service called through its NBI API, never embedded in our code. |
| **LibreNMS / Zabbix / Observium / OpenNMS** | SNMP monitoring, graphs, alerts, templates for some OLT models. | Read-only, with no provisioning. They see devices, not services, and have no model of ONUs as subscribers. Correlation is generic, not ODN-aware. |
| **NetBox** | Excellent DCIM/IPAM source of truth with a good API. | No knowledge of GPON or passive fibre plant, no device control. A useful *integration target*. |
| **QGIS** with fibre plugins | GIS editing. | Documentation only, not live network state. |

### 3.5 Fibre GIS / ODN documentation (commercial)

Tools such as VETRO FiberMap, 3-GIS, OSPInsight and IQGeo model fibre, splices and splitters in detail, but they **don't know whether an ONU is online right now**. Joining live network state to ODN topology is what makes alarm correlation possible (§5.2), and nobody in the SMB/mid-market does it today.

---

## 4. SmartOLT deep dive (the main competitor)

### 4.1 Why operators choose it

- **Fast time to value.** Add the OLT's IP address and credentials, and you see unconfigured ONUs within minutes.
- **One UI for a mixed fleet.** Huawei and ZTE side by side, with VSOL and C-Data for budget deployments.
- **Authorization abstracted into profiles.** Operators don't need to know vendor CLI.
- **Built-in TR-069** for Wi-Fi SSID and password changes, which reduces support calls.
- **Low entry price**, billed per ONU.
- **A REST API** that billing systems can call to authorize, enable, disable and read signal.

### 4.2 Structural weaknesses (where we beat it)

| # | Weakness | Impact on the operator | FiberCore answer |
|---|---|---|---|
| W1 | **Cloud-only.** OLT management (SSH/Telnet/SNMP) has to be reachable from the SaaS, usually through a public IP or VPN. | Real security exposure: OLT CLI open to the internet, credentials held by a third party. Many governments and enterprises can't accept it. | Self-hosted or cloud from one codebase, plus a **remote collector** that connects outbound only (§8.6). |
| W2 | **No ODN model.** No splitters, fibre, ODFs or splice records. | Can't tell a fibre cut from 32 separate faults. Technicians are sent out blind. | A first-class ODN graph and topology-aware correlation. |
| W3 | **Alarm flood.** One alarm per ONU *(reported)*. | NOC fatigue. Real incidents get buried. | Correlation engine: dying-gasp vs LOS classification, parent-fault inference, deduplication and suppression. |
| W4 | **Pull-only, rate-limited API.** Limited or no event push *(reported)*. | Billing systems have to poll, which is slow and expensive. | Every UI feature is in the public API. Signed webhooks and WebSocket streams, CloudEvents format. |
| W5 | **Provisioning isn't transactional.** A partly applied configuration can be left behind if a command fails part-way *(reported)*. | Orphaned service-ports and VLAN leftovers, configuration drift. | Plan → dry-run → apply → verify → rollback. Per-OLT write serialization. Drift detection. |
| W6 | **Limited multi-tenancy and RBAC.** | Wholesale and open-access operators can't give resellers scoped access. | Tenant isolation with PostgreSQL row-level security, scoped roles, per-reseller API keys. |
| W7 | **Data lock-in.** History lives in the vendor's cloud. | Leaving means losing metrics and audit history. | Self-hosted data, full export, standard SQL. |
| W8 | **Little planning tooling.** | No optical budget checks, no PON capacity forecasting. | Optical budget calculator, PON utilization and saturation forecasting (Phase 2+). |
| W9 | **Polling latency.** Status refreshes every few minutes. | Slow detection of outages. | SNMP traps plus syslog plus adaptive polling. Event-driven where the device supports it. |

### 4.3 What we must match on day one (table stakes)

Unconfigured-ONU discovery, one-click authorization, profile-based provisioning, signal graphs, enable/disable/reboot, multi-vendor support (at least Huawei, ZTE and VSOL), ONU Wi-Fi/LAN configuration through TR-069, and a REST API. Without these, buyers won't take a second look.

---

## 5. Gap analysis and product opportunities

### 5.1 Feature comparison matrix

Legend: ● strong  ◐ partial  ○ none or weak

| Capability | Vendor EMS | SmartOLT-class SaaS | LibreNMS/Zabbix | VOLTHA | **FiberCore target** |
|---|---|---|---|---|---|
| Multi-vendor (legacy CLI/SNMP OLTs) | ○ | ● | ◐ (monitoring only) | ○ | ● |
| ONU discovery and authorization | ● | ● | ○ | ● | ● |
| Transactional provisioning with rollback | ◐ | ○ | ○ | ◐ | ● |
| Optical / performance history | ● | ◐ | ● | ◐ | ● |
| ODN / splitter / fibre model | ○ | ○ | ○ | ○ | ● |
| Topology-aware alarm correlation | ◐ | ○ | ◐ | ○ | ● |
| Public API, used by the UI itself | ○ | ◐ | ◐ | ◐ | ● |
| Signed webhooks / event streaming | ○ | ○ | ◐ | ◐ (Kafka) | ● |
| Self-hosted | ● | ○ | ● | ● | ● |
| Cloud / SaaS | ◐ | ● | ○ | ○ | ● |
| Runs on cPanel / shared hosting | ○ | n/a | ○ | ○ | ● (small scale) |
| No inbound access to OLTs (remote collector) | n/a | ○ | ◐ (Zabbix proxy) | n/a | ● |
| Multi-tenant / wholesale | ◐ | ◐ | ○ | ○ | ● |
| TR-069 / TR-369 ONU configuration | ◐ | ● | ○ | ○ | ● (via an ACS adapter) |
| GIS maps | ◐ | ◐ | ◐ | ○ | ● |
| Configuration backup, diff, drift | ● | ◐ | ○ (Oxidized, separately) | ○ | ● |
| Driver SDK for third parties | ○ | ○ | ◐ (templates) | ● | ● |

### 5.2 Differentiators, ranked by value against effort

1. **Topology-aware fault correlation.** This is FiberCore's headline feature. The GPON domain logic:
   - **Dying Gasp (DGi)** from an ONU means it lost power at the customer premises. It is **not** a fibre fault, and those ONUs shouldn't count toward a fibre-cut inference.
   - **LOS/LOSi or LOFi** on several ONUs that share a splitter within a short window (for example 30–90 seconds), while their siblings on other splitters on the same PON stay up, means a **probable fault on the drop or distribution fibre at or above that splitter**.
   - **All ONUs on a PON port lost**, plus a PON port LOS on the OLT, means a **feeder fibre cut, or an SFP/PON card fault** (check the OLT-side optics and board alarms to tell which).
   - **Gradual Rx degradation** (for example a drop of more than 3 dB over 7 days) across ONUs under one splitter means **a dirty or damaged connector or splice**, so open a preventive ticket.
   - **One ONU with Rx below −27/−28 dBm** (the threshold depends on the profile) is a drop-cable or connector fault for that customer only.
2. **Remote collector**, for security and for reaching networks behind NAT or CGNAT.
3. **Webhooks and event streaming** as an integration product for billing and CRM vendors.
4. **Safe change management**: dry-run, rollback, approvals, drift detection.
5. **Multi-tenancy and open access** for wholesale and municipal networks.
6. **Planning analytics**: optical budget, PON saturation forecasting, splitter port availability ("can I sell service at this address?").
7. **Future-proofing**: a NETCONF/YANG path following BBF TR-383/TR-385 for newer OLTs (Nokia, the ZTE C600 family, Huawei on newer software), so we aren't limited to CLI scraping.

---

## 6. Architectural principles (confirmed from the brief)

- **API-first, no private APIs.** The web UI is just another client of `/api/v1`.
- **Vendor neutrality.** The core never contains vendor commands. Drivers render vendor-neutral intents into device operations.
- **Modular monolith first**, with strict module boundaries (each module owns its tables and talks to others through application services or events), so modules can be split into services later.
- **Clean Architecture + DDD.** Domain → application → infrastructure → interface layers, with dependencies pointing inwards.
- **Event-driven.** Domain events go through a transactional outbox to queues, webhooks and WebSockets.
- **One codebase, many topologies.** A deployment differs by configuration (process role, queue backend, metrics backend), never by fork.

---

## 7. Recommended changes to the brief

These are the places where I believe a different approach is better. Each one needs a decision (§11).

### 7.1 Drop MySQL/MariaDB support for v1 (PostgreSQL only)

**Why:**
- The design depends on PostgreSQL features that MySQL lacks or implements very differently:
  - **Declarative partitioning with partition pruning**, plus the TimescaleDB option, for metrics.
  - **Row-level security** for multi-tenancy.
  - **JSONB with GIN indexes** for driver capability documents and raw device payloads.
  - **Recursive CTEs over the ODN graph**, with the `ltree` path option.
  - **`LISTEN/NOTIFY` and `SKIP LOCKED`** for the queue fallback (§7.2).
  - **Advisory locks** for per-OLT write serialization.
  - **PostGIS**, optional, for GIS.
- Supporting two databases doubles the migration and testing work and reduces both to the lowest common denominator.
- cPanel offers PostgreSQL as well as MySQL, so the cPanel requirement doesn't force MySQL.

**Mitigation:** keep all SQL behind repositories. If enterprise demand appears, a MySQL adapter can come later for the transactional data only.

### 7.2 Redis is recommended, not required

- Shared and cPanel hosting usually has **no Redis**, so a hard BullMQ dependency would break the cPanel requirement.
- **Recommendation:** a `QueuePort` abstraction with two adapters:
  - **BullMQ (Redis)**, the default for VPS, Docker and clusters.
  - **A PostgreSQL-backed queue** (using `SKIP LOCKED`, for example pg-boss or graphile-worker) for cPanel and small single-server installs.
- The same applies to caching, rate-limit stores and Socket.IO scale-out: Redis when present, in-memory or PostgreSQL when not, and that fallback is only valid with a single process.

### 7.3 Keep metrics out of Prisma

- Prisma works well for transactional data (OLTs, ONUs, profiles, users). It **can't manage partitioned tables or hypertables**, and it is inefficient for bulk time-series inserts and range aggregations.
- **Recommendation:**
  - Prisma for transactional data.
  - **Kysely** (type-safe SQL) or plain `pg` with `COPY`/multi-row inserts for metrics.
  - Raw SQL migrations for partitions and rollups.
- Metrics backend options:
  - **Native PostgreSQL partitioning** (works everywhere, including cPanel).
  - **TimescaleDB**, auto-detected, adds compression and continuous aggregates. Recommended for 100k+ ONUs.

**Sizing (100k ONUs):**

| Item | Volume |
|---|---|
| Optical/status poll every 5 minutes, one wide row per sample | 28.8M rows/day |
| 7 days of raw data | ~200M rows (fine with daily partitions) |
| Hourly rollups, 13 months | ~950M rows |
| Daily rollups | kept indefinitely |

Optical power changes slowly, so the **default optical poll will be 15 minutes**. Status changes arrive through traps and events, and on-demand reads give live values.

### 7.4 cPanel mode is a "small deployment" tier, and we should say so

cPanel's Node.js manager runs on **Phusion Passenger**, which:
- **spins down idle apps**, which kills pollers,
- may restart the app at any time,
- often doesn't proxy WebSockets.

**Recommendation:**
- Support it fully as **single-process `all` role** mode, using the PostgreSQL queue and native partitions.
- Keep the poller alive with a cron "keepalive/tick" endpoint and Passenger `PassengerMinInstances` where the host allows it.
- Let **Socket.IO fall back to long-polling**, with Server-Sent Events as an alternative.
- Document a **supported envelope of up to about 20 OLTs / 5,000 ONUs**. Above that, use a VPS or Docker.
- Optionally run a **remote collector** on any small Linux box in the ISP's network, so a cPanel host doesn't need to reach the OLTs or keep pollers running.

### 7.5 ONU-side configuration through TR-069/TR-369, not only OMCI

- OLT CLI/OMCI handles authorization, VLANs and service ports well. Wi-Fi SSIDs, LAN, PPPoE credentials on routing ONUs and firmware are best managed through **TR-069 (CWMP)**, and through **TR-369 (USP)** as it becomes available.
- **Recommendation:** an `AcsPort` with a **GenieACS adapter** first (a separate service called over its NBI API, which keeps us clear of AGPL obligations). A native USP controller could follow on the roadmap.

### 7.6 Split the driver interface by capability

The brief's single interface (`connect()` … `capabilities()`) would force every driver to implement everything, with lots of `throw NotSupported`.

**Recommendation:**
- Split it into **capability interfaces**: `Session`, `Discovery`, `OnuLifecycle`, `Telemetry`, `ConfigBackup`, `Firmware`, `Diagnostics`.
- Each driver declares a **capability manifest**, and the core checks it before routing a request.
- Provisioning uses an **intent-and-plan model**:
  1. The core sends a vendor-neutral `ProvisionIntent`.
  2. The driver returns a **plan**: ordered steps, each with its own rollback step.
  3. The core runs the plan through the queue, with per-OLT serialization.
  4. The driver **verifies** the result by reading back the device state.
- All 16 methods in the brief still exist; they are grouped differently. The full design comes in Phase 5.

### 7.7 Change README positioning

The current README describes the project as a "Fiber Billing System", which contradicts the brief ("It is NOT a billing platform"). I've updated it.

---

## 8. Recommended architecture

### 8.1 System context

```mermaid
flowchart LR
    subgraph Clients
      UI[FiberCore Web UI<br/>React]
      EXT[Billing / CRM / ERP<br/>3rd-party apps]
      MOB[Technician mobile<br/>future]
    end
    subgraph FiberCore
      API[REST API /api/v1<br/>+ WebSocket]
      CORE[Domain modules]
      Q[(Queue<br/>BullMQ or PG)]
      W[Workers / Pollers]
      DB[(PostgreSQL<br/>+ partitions/Timescale)]
      R[(Redis optional)]
    end
    COL[Remote Collector<br/>inside ISP network]
    OLT[OLTs<br/>Huawei/ZTE/VSOL/...]
    ACS[TR-069 ACS<br/>GenieACS]
    ONU[ONUs]

    UI --> API
    EXT --> API
    MOB --> API
    API --> CORE --> DB
    CORE --> Q --> W
    W --> DB
    W -- SSH/SNMP/NETCONF --> OLT
    COL -- outbound mTLS --> API
    COL -- SSH/SNMP --> OLT
    OLT -. traps/syslog .-> W
    OLT -. traps/syslog .-> COL
    CORE --> ACS --> ONU
    OLT --- ONU
    CORE -- signed webhooks --> EXT
```

### 8.2 Bounded contexts (modules)

| Module | Responsibility | Key aggregates |
|---|---|---|
| `identity` | Users, tenants, roles, permissions, API keys, OAuth2 clients, MFA | Tenant, User, Role, ApiKey, OAuthClient |
| `audit` | Append-only audit trail of every change and device command | AuditEntry |
| `inventory` | OLT chassis, boards, slots, ports, SFPs, ONU hardware models, warehouses, asset history | Olt, Board, PonPort, Sfp, OnuModel, Asset |
| `odn` (topology) | Splitters, fibre segments, ODFs, patch panels, closures, splice records, GIS geometry | Splitter, FiberSegment, Odf, Closure, Splice |
| `provisioning` | ONU authorization, service profiles, VLANs, service ports, plan/apply/rollback | Onu, ServiceProfile, LineProfile, Vlan, ServicePort, ProvisioningJob |
| `drivers` | Driver registry, capability resolution, device session pool | DriverManifest, DeviceSession |
| `telemetry` | Polling schedules, metrics ingestion, rollups, thresholds | MetricSeries, Threshold, PollSchedule |
| `faults` (event engine) | Raw events, alarms, correlation, incidents, suppression and maintenance windows | Event, Alarm, Incident, CorrelationRule |
| `config` | Backups, diffs, drift detection, restore | ConfigSnapshot, DriftReport |
| `integration` | Webhooks, outbox, CloudEvents, ACS adapter, export | WebhookEndpoint, Delivery, OutboxEvent |
| `notifications` | Email, SMS, Telegram/WhatsApp/Slack channels and subscription rules | Channel, NotificationRule |
| `reporting` | Scheduled reports, SLA, capacity | ReportDefinition, ReportRun |
| `collectors` | Remote collector registration, health, job dispatch | Collector |

### 8.3 Layering inside each module

```
modules/<name>/
  domain/          entities, value objects, domain events, repository interfaces (no I/O)
  application/     use cases (commands/queries), DTOs, ports
  infrastructure/  Prisma/Kysely repos, queue adapters, driver adapters
  http/            Fastify routes, TypeBox schemas (→ OpenAPI), mappers
  index.ts         module public surface (the only import point for other modules)
```

The boundaries are enforced by `eslint-plugin-boundaries` or `dependency-cruiser` in CI, so the monolith stays splittable.

### 8.4 Repository layout (monorepo)

```
fibercore/
  apps/
    server/        Fastify app; server.js entry (cPanel-compatible); role switch
    web/           React + Vite + Tailwind dashboard
    collector/     Lightweight remote collector (same driver packages)
  packages/
    core/          shared kernel: Result types, errors, IDs, clock, logger, DI container
    modules/*      bounded contexts (§8.2)
    driver-sdk/    driver interfaces, test harness, CLI/SNMP helpers, simulator
    drivers/
      huawei/  zte/  vsol/  fiberhome/  cdata/  nokia/  bdcom/  raisecom/  tplink/
    sdk-ts/        generated TypeScript client (consumed by apps/web)
    config/        shared tsconfig, eslint, prettier
  docs/
  deploy/          docker, compose, nginx/apache, cpanel, systemd, helm (future)
```

Tooling: **pnpm workspaces + Turborepo**, **TypeScript strict**, **Vitest**, **Testcontainers** (real PostgreSQL and Redis in integration tests), **Playwright** (end-to-end UI tests).

### 8.5 Process roles (one build, many topologies)

`FIBERCORE_ROLE` selects which subsystems start:

| Role | Runs | Typical deployment |
|---|---|---|
| `all` | API + workers + pollers + scheduler in one process | cPanel, small VPS |
| `api` | HTTP + WebSocket only | Behind a load balancer, N replicas |
| `worker` | Provisioning, backup, webhook delivery jobs | N replicas |
| `poller` | SNMP/CLI telemetry collection, trap/syslog listener | Sharded by OLT group |
| `scheduler` | Cron-like job scheduling (leader-elected through an advisory lock) | 1 active, others on standby |
| `collector` | Remote agent inside the ISP network, connecting outbound over mTLS/WebSocket | 1+ per site |

`server.js` at the repository root boots the compiled app, reads `PORT` and `FIBERCORE_ROLE`, and doesn't depend on PM2. It shuts down cleanly on SIGTERM/SIGINT, which works with Passenger, systemd, Docker and Kubernetes.

### 8.6 Device communication

- **Session pool per OLT.** OLTs allow only a few concurrent CLI/VTY sessions, often fewer than 5–10. The pool sets a **per-OLT concurrency limit**, and **writes are serialized per OLT** (queue group plus a PostgreSQL advisory lock). This prevents the classic problem of two operators provisioning at once and corrupting the CLI context.
- **What to use for what:**

  | Purpose | Protocol |
  |---|---|
  | Bulk reads: ONU status, optical power, traffic counters, through vendor MIBs | **SNMP v2c/v3** (cheapest at scale) |
  | Writes and anything without a MIB | **SSH CLI** |
  | Newer platforms that support it | **NETCONF/YANG** |
  | Legacy hardware only, flagged as insecure in the UI | **Telnet** |

- **Event input:** an **SNMP trap receiver** and a **syslog receiver** turn device events into normalized raw events, which reduces how much we have to poll.
- **CLI parsing:** each driver has typed parsers tested against **captured real device output (fixtures)**. The driver SDK includes a **record/replay device simulator**, so CI never needs real OLTs.
- **Remote collector:** a small Node.js agent using the same driver packages. It opens one **outbound** mTLS WebSocket to the core, receives jobs, and returns results and events. With it, OLTs never need to be reachable from the internet.

### 8.7 Event engine (fault correlation)

```mermaid
flowchart LR
    T[Traps / Syslog / Poll diffs] --> N[Normalizer<br/>vendor → canonical event]
    N --> D[Dedup + flap damping]
    D --> C[Correlator<br/>topology-aware rules,<br/>sliding windows]
    C --> A[Alarms / Incidents]
    A --> O[(Outbox)]
    O --> WH[Webhooks]
    O --> WS[WebSocket]
    O --> NT[Notifications]
```

- **Canonical event types:** `onu.los`, `onu.dying_gasp`, `onu.lofi`, `onu.signal.low`, `pon.los`, `olt.unreachable`, `board.fault`, and so on.
- **Correlator:**
  - Keeps short time windows per ODN node (in Redis, or in memory for single-process mode).
  - Runs rules over the ODN graph: given failed leaves, find the **lowest common ancestor** that explains them better than chance.
  - Raises one **incident** with a probable cause and a confidence score. Child alarms are attached and suppressed.
- **Maintenance windows** suppress notifications, not recording.
- The rules are data (versioned, per tenant), so operators can tune thresholds without code changes.

### 8.8 API design

- **Fastify + TypeBox.** Schemas validate requests and responses at runtime, generate OpenAPI 3.1, and give static TypeScript types: one source of truth.
- **Versioning:** `/api/v1` in the URL, with additive-only changes inside a major version and a published deprecation policy.
- **Errors:** **RFC 9457 Problem Details**.
- **Pagination:** cursor-based. Filtering and sorting use one consistent grammar.
- **Long device operations** (provision, reboot, backup) return **`202 Accepted` + a Job resource** (`/api/v1/jobs/{id}`), streamed over WebSocket and delivered as webhooks. Provisioning requires an **`Idempotency-Key`** header.
- **Auth:**
  - Short-lived JWT access tokens with refresh-token rotation, for the UI.
  - **OAuth2 client credentials**, for machine-to-machine access.
  - **Hashed, scoped API keys**, for simple integrations.
  - RBAC permissions as `resource:action`, with an optional tenant/site scope.
- **SDKs:** a TypeScript SDK generated from OpenAPI, which the web app itself uses. PHP and Python SDKs come next, since PHP matters most to billing integrators.

### 8.9 Webhooks and events

- **Transactional outbox:** each event is written in the same database transaction as the state change, then dispatched. No events are lost and no phantom events are sent.
- **Payload:** **CloudEvents 1.0 JSON**, with the event types from the brief (`onu.online`, `alarm.created`, …) plus `incident.*`.
- **Signing:** HMAC-SHA256 over `timestamp.body`, with a timestamp header to prevent replay. Secret rotation keeps two secrets active at once.
- **Delivery:** retries with exponential backoff and jitter for up to 24 hours, a dead-letter state, a delivery log, and manual redelivery through the API and UI.

### 8.10 Security

- **Device credentials:**
  - **Envelope encryption.** Each secret is encrypted with AES-256-GCM using a data key, and the data key is wrapped by a KEK from an environment variable, file, HashiCorp Vault or a cloud KMS.
  - Never logged, never returned by the API.
- **Tenancy:** PostgreSQL **row-level security** on every tenant-owned table, as defence in depth behind application checks.
- **HTTP hardening:** `@fastify/helmet` security headers, CORS allowlist, `@fastify/rate-limit` (Redis or in-memory store), request size limits, strict schema validation that rejects unknown fields.
- **Accounts:** TOTP MFA (WebAuthn later), and argon2id password hashing.
- **Audit log:** append-only and hash-chained, so tampering is detectable. It covers user actions and **every command sent to a device**.
- **Supply chain:** OWASP ASVS L2 as the target. CI runs dependency scanning, SAST and SBOM generation (CycloneDX).
- **Driver plugins:** signed or allowlisted. Third-party drivers load only when an admin explicitly enables them.

### 8.11 Frontend

- React 18+, TypeScript, Vite and TailwindCSS, with an AdminLTE-inspired layout (sidebar, cards, dark mode).
- **TanStack Query** with the generated SDK, so the UI has no private endpoints. **TanStack Table** for large virtualized grids (100k ONUs).
- **Apache ECharts** rather than Chart.js. ECharts handles large time series (sampling, zoom, brush) and topology/graph views much better; Chart.js struggles beyond tens of thousands of points.
- **Leaflet** with marker clustering for maps. GeoJSON from the ODN module, and a PostGIS-ready schema.
- Internationalization from day one (en, es, pt, fr, sw, ar for RTL). Many target markets need it.

### 8.12 Observability and operations

- **pino** structured JSON logs with correlation and request IDs.
- **OpenTelemetry** traces (API → queue → driver → device command).
- A **Prometheus `/metrics`** endpoint covering queue depth, poll latency per OLT, driver error rates and webhook backlog.
- `/health/live` and `/health/ready` endpoints for load balancers and Kubernetes.

---

## 9. Scalability against the targets

| Target | Approach |
|---|---|
| 500+ OLTs, 100k+ ONUs | Pollers sharded by OLT group (consistent hashing over poller instances). SNMP bulk walks per PON port. Adaptive intervals. |
| Millions of metrics | Partitioned or hypertable storage, batch `COPY` ingestion, rollups, retention policies, compression with TimescaleDB. |
| Thousands of concurrent API requests | Stateless `api` replicas, PgBouncer, Redis cache for hot reads, cursor pagination. |
| Thousands of WebSocket clients | Socket.IO with the Redis adapter, room-per-resource subscriptions, server-side throttling of telemetry streams. |
| High availability | 2+ `api` and `worker` replicas, a leader-elected scheduler, PostgreSQL primary/replica (Patroni or managed), Redis Sentinel or managed Redis. |
| Microservice migration | Module boundaries and the outbox already behave like service contracts. `telemetry`, `faults` and `integration` are the first candidates to extract. |

---

## 10. Suggested delivery roadmap (after the design phases)

| Release | Scope |
|---|---|
| **MVP (v0.1)** | identity and audit; inventory (OLT/board/PON); drivers: **Huawei MA5600T/MA5800, ZTE C300/C320/C600, VSOL V16xx**; ONU discovery and authorization with plan/apply/rollback; optical and status telemetry; basic alarms; REST API, OpenAPI and Swagger; webhooks; web UI for these; Docker and cPanel deployment. |
| v0.2 | ODN model and maps; topology-aware correlation; configuration backup and diff; notifications; GenieACS adapter. |
| v0.3 | Remote collector; multi-tenancy and reseller scopes; FiberHome and C-Data drivers; reports. |
| v0.4+ | Nokia (NETCONF), BDCOM, Raisecom, TP-Link; planning analytics; firmware management; technician mobile app; Kubernetes Helm chart. |

**Why these three vendors first:** Huawei and ZTE are most of the installed GPON base worldwide. VSOL (with C-Data close behind) dominates budget deployments among small and medium ISPs in Africa, South and Southeast Asia, and Latin America, which is our core early market.

---

## 11. Decisions requiring your approval

| # | Decision | Recommendation |
|---|---|---|
| D1 | Database support | **PostgreSQL only for v1.** MySQL deferred (§7.1). |
| D2 | Redis | **Optional**, with a queue abstraction (BullMQ or PostgreSQL queue) (§7.2). |
| D3 | Metrics storage | **Native partitioning by default, TimescaleDB when detected.** Kysely/raw SQL for metrics, Prisma for transactional data (§7.3). |
| D4 | cPanel scope | **Fully supported "small tier"** (about 20 OLTs / 5k ONUs), single-process, with documented limits (§7.4). |
| D5 | ONU-side config | **TR-069 through a GenieACS adapter** (separate service), with native TR-369 on the roadmap (§7.5). |
| D6 | Driver model | **Capability interfaces + manifest + intent/plan/verify/rollback** (§7.6). |
| D7 | Remote collector | **Part of the core architecture.** Designed now, delivered in v0.3 (§8.6). |
| D8 | API schema tooling | **TypeBox** (Fastify-native) rather than Zod (§8.8). |
| D9 | Charts | **Apache ECharts** (§8.11). |
| D10 | Monorepo | **pnpm + Turborepo** (§8.4). |
| D11 | MVP vendors | **Huawei, ZTE, VSOL** (§10). |

## 12. Open questions

1. **Licensing and business model.** "OSS" can mean *Operations Support System* or *Open Source Software*. Which do you mean? If open source, which licence? I'd suggest **AGPL-3.0 for the core with a commercial licence option (open core)**, or **Apache-2.0** for faster adoption with paid enterprise modules. This affects which dependencies we can use and how drivers are distributed.
2. **SaaS.** Will you run FiberCore as a hosted multi-tenant SaaS, as well as selling self-hosted? That decides how strict tenancy needs to be in v1.
3. **Lab hardware.** Which OLT models and firmware versions can you get access to for capturing CLI and SNMP fixtures? Driver quality depends on real device output.
4. **Languages.** Which UI languages are needed at launch?
5. **Existing systems.** Which billing or CRM platforms should be the first integration targets for webhook and SDK testing?

---

*Once you approve (or amend) the decisions in §11, I'll start Phase 2: the Software Requirements Specification.*
