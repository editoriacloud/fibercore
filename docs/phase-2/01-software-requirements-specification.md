# FiberCore OSS — Software Requirements Specification (SRS)

| Field    | Value                                                             |
|----------|-------------------------------------------------------------------|
| Document | FC-P2-001                                                         |
| Phase    | 2 — Software Requirements Specification                           |
| Version  | 1.2 (amended by D18–D20, D42)                                     |
| Status   | **Approved 2026-12-12**                                           |
| Date     | 2026-12-12                                                        |
| Inputs   | Master brief; FC-P1-001 (Phase 1); `docs/decisions.md` (D1–D17)   |
| Next     | Phase 3 — Database design                                         |

This document follows the structure of ISO/IEC/IEEE 29148:2018.

---

## Table of contents

1. [Introduction](#1-introduction)
2. [Overall description](#2-overall-description)
3. [Functional requirements](#3-functional-requirements)
4. [External interface requirements](#4-external-interface-requirements)
5. [Non-functional requirements](#5-non-functional-requirements)
6. [Data requirements](#6-data-requirements)
7. [Key use cases](#7-key-use-cases)
8. [Verification and acceptance](#8-verification-and-acceptance)
9. [Out of scope](#9-out-of-scope)
10. [Appendices](#10-appendices)

---

## 1. Introduction

### 1.1 Purpose

This SRS states **what** FiberCore OSS must do and the qualities it must have. It is the contract that Phases 3–8 (database, API, drivers, UI, deployment, implementation) are designed and tested against. It is written for the product owner, architects, engineers, QA, technical writers and integration partners.

### 1.2 Product scope

FiberCore OSS is a **universal, API-first, vendor-neutral management platform for PON (passive optical) networks**. It manages OLTs, ONUs, the optical distribution network (ODN), services, telemetry, faults, configuration and topology. It exposes everything through a versioned public REST API, real-time streams and signed webhooks.

FiberCore is **only** a network management layer. Billing, CRM, ERP, ticketing and payments are external systems that integrate through the API.

**Business goals**

| ID | Goal |
|---|---|
| G1 | Manage a mixed-vendor PON fleet from one platform, without vendor tools. |
| G2 | Cut the time to authorize and provision an ONU to under 30 seconds of operator effort. |
| G3 | Detect and localize physical faults (fibre cut, splitter, power) automatically, with one incident per root cause. |
| G4 | Let external business systems control and observe the network fully through the API and webhooks. |
| G5 | Run on any infrastructure, from shared cPanel hosting to Kubernetes, from one codebase. |
| G6 | Scale to 500+ OLTs and 100,000+ ONUs per installation. |
| G7 | Meet enterprise security, audit and multi-tenancy expectations. |

### 1.3 Definitions and acronyms

| Term | Definition |
|---|---|
| **OLT** | Optical Line Terminal: the head-end device at the central office. |
| **ONU / ONT** | Optical Network Unit / Terminal: the customer-premises device. This document uses "ONU" for both. |
| **PON** | Passive Optical Network. Also refers to one OLT PON port and the tree behind it. |
| **GPON / XG-PON / XGS-PON** | ITU-T G.984 / G.987 / G.9807 PON technologies. |
| **EPON / 10G-EPON** | IEEE 802.3ah / 802.3av PON technologies. |
| **ODN** | Optical Distribution Network: the passive plant (fibre, splitters, ODFs, closures). |
| **Splitter** | Passive optical device that divides one fibre into N (1:2 … 1:128). PLC or FBT type. |
| **ODF** | Optical Distribution Frame. |
| **SN** | GPON ONU serial number: a 4-character vendor ID plus 8 hex digits (for example `HWTC1A2B3C4D`). |
| **LOID** | Logical ONU ID, used for authorization on some operators and vendors. |
| **OMCI** | ONU Management and Control Interface (G.988), the OLT-to-ONU management channel. |
| **T-CONT / GEM port** | GPON upstream bandwidth container / GPON encapsulation port. |
| **DBA** | Dynamic Bandwidth Allocation profile. |
| **Service port** | OLT-side binding of ONU GEM/VLAN traffic to an uplink VLAN. The name varies by vendor. |
| **LOS / LOSi** | Loss of Signal (at the OLT or per ONU). |
| **LOFi** | Loss of Frame for an ONU. |
| **DGi (Dying Gasp)** | Message an ONU sends when it loses power. |
| **Rx / Tx power** | Received / transmitted optical power, in dBm. |
| **TR-069 (CWMP) / TR-369 (USP)** | Broadband Forum CPE management protocols. |
| **ACS** | Auto Configuration Server (TR-069). |
| **Driver** | Plugin package that implements vendor-specific device operations behind FiberCore's interfaces. |
| **Collector** | Remote FiberCore agent deployed inside an operator network, which runs device jobs and connects outbound only. |
| **Intent** | Vendor-neutral description of the target state (for example "ONU X has service profile Y on VLAN 100"). |
| **Plan** | Ordered, reversible list of device steps a driver produces from an intent. |
| **Tenant** | Isolated organizational space (an operator, reseller or wholesale customer). |
| **Site** | A grouping of network elements (central office, POP, region), used for scoping. |
| **Incident** | A correlated fault that groups related alarms under one probable root cause. |
| **Outbox** | Transactional table of domain events waiting to be dispatched. |

### 1.4 Requirement conventions

- **ID format:** `<TYPE>-<AREA>-<NNN>`, for example `FR-PRV-004` or `NFR-PERF-002`.
- **Priority (MoSCoW):** **M** = Must, **S** = Should, **C** = Could.
- **Release:** **MVP** (v0.1), **R2** (v0.2), **R3** (v0.3), **R4** (v0.4+), matching the Phase 1 roadmap.
- **Keywords:** "shall" marks a binding requirement, "should" a recommended one, and "may" an optional one.
- **Verification method:** T = test (automated), D = demonstration, I = inspection, A = analysis.
- Every requirement is testable, and acceptance criteria are given where they aren't obvious.

### 1.5 References

- ITU-T G.984.x (GPON), G.987.x (XG-PON), G.9807.1 (XGS-PON), G.988 (OMCI)
- IEEE 802.3ah / 802.3av (EPON / 10G-EPON)
- Broadband Forum TR-069, TR-181, TR-369, TR-383, TR-385
- RFC 9457 (Problem Details), RFC 6749 (OAuth 2.0), RFC 7519 (JWT), RFC 6238 (TOTP)
- RFC 3411–3418 (SNMPv3), RFC 6241 (NETCONF), RFC 5424 (Syslog)
- CloudEvents 1.0, OpenAPI 3.1
- OWASP ASVS 4.0 (Level 2 target), OWASP API Security Top 10
- FC-P1-001 Phase 1 Market Research & Architecture

---

## 2. Overall description

### 2.1 Product perspective

FiberCore sits between the physical PON network and the business layer:

```mermaid
flowchart TB
    subgraph Business["Business layer (external)"]
      BIL[Billing]; CRM[CRM]; ERP[ERP]; TKT[Ticketing]; BI[BI / Data warehouse]
    end
    subgraph FC["FiberCore OSS"]
      API["Public API /api/v1 · WebSocket · Webhooks"]
      CORE["Inventory · ODN · Provisioning · Telemetry · Faults · Config · Reports"]
      DRV["Driver plugins (Huawei, ZTE, VSOL, …)"]
    end
    subgraph Net["Physical network"]
      OLT[OLTs] --- ODN[Splitters / Fibre] --- ONU[ONUs]
    end
    ACS[TR-069 ACS]
    Business <--> API
    API --- CORE --- DRV
    DRV <--> OLT
    CORE <--> ACS <--> ONU
```

### 2.2 Product functions (summary)

1. Identity, access control, tenancy and audit.
2. Inventory of active and passive equipment and its lifecycle.
3. ODN, topology and GIS modelling.
4. Device communication through vendor driver plugins (SSH, SNMP, NETCONF, vendor API, legacy Telnet).
5. ONU discovery, authorization, provisioning and lifecycle operations.
6. Service catalogue: profiles, VLANs, bandwidth and service templates.
7. ONU-side configuration through TR-069/TR-369.
8. Telemetry collection, storage, rollups and graphs.
9. Event ingestion, alarm management and topology-aware correlation.
10. Configuration backup, diff, drift detection and restore.
11. Public API, real-time streaming and webhooks.
12. Notifications, reports and dashboards.
13. Remote collectors.
14. Platform administration, deployment and operations.

### 2.3 User classes and personas

| User class | Description | Typical permissions | Frequency |
|---|---|---|---|
| **Platform administrator** | Installs, configures and upgrades FiberCore. Manages tenants and system settings. | All (system scope) | Low |
| **Tenant administrator** | Manages the operator's users, roles, API keys, webhooks and settings. | All within the tenant | Medium |
| **NOC operator** | Watches dashboards, acknowledges alarms, investigates incidents, runs diagnostics. | Read all, alarm actions, ONU diagnostics | High |
| **Provisioning agent / support staff** | Authorizes ONUs, changes services, resets customer devices. | ONU lifecycle, read inventory | High |
| **Network engineer** | Designs profiles, VLANs and templates. Manages OLT configuration and backups. | Profiles, OLT configuration, config management | Medium |
| **Field technician** | Installs ONUs, checks signal levels, records splices and splitter ports. | Limited ONU read/authorize, ODN edit, mobile view | Medium |
| **Planner / GIS editor** | Maintains ODN topology, maps and optical budgets. | ODN and GIS edit, reports | Low/medium |
| **Auditor / read-only manager** | Reviews reports, SLAs and audit logs. | Read-only, audit read | Low |
| **Reseller / wholesale customer** | Manages only their own ONUs on shared infrastructure. | ONU lifecycle scoped to their sub-tenant | Medium |
| **Integration (machine client)** | Billing, CRM or ERP calling the API, receiving webhooks. | Scoped API key or OAuth2 client | Continuous |
| **Driver developer (third party)** | Builds vendor drivers using the SDK. | Developer tooling, no production access | Low |

### 2.4 Operating environment

| Item | Supported |
|---|---|
| Runtime | Node.js 22 LTS (minimum) and later active LTS versions |
| OS | Ubuntu 22.04/24.04, Debian 12/13, Rocky Linux 9, AlmaLinux 9; any Linux that can run containers |
| Database | PostgreSQL 15+ (required); TimescaleDB 2.x (optional); PostGIS 3.x (optional) |
| Cache / queue | Redis 7+ or Valkey 7+ (optional, recommended above the cPanel tier) |
| Containers | Docker 24+, Docker Compose v2; Kubernetes 1.28+ (R4, Helm) |
| Reverse proxy | Nginx, Apache (mod_proxy, mod_proxy_wstunnel), cPanel/Passenger, Traefik, HAProxy |
| Hosting | cPanel Node.js Application Manager (small tier), VPS, bare metal, private cloud, public cloud |
| Browsers | The last 2 versions of Chrome, Edge, Firefox and Safari; mobile Safari and Chrome |
| Devices managed | Any OLT that has a driver. MVP: Huawei, ZTE and VSOL (see §3.4.6) |

### 2.5 Design and implementation constraints

| ID | Constraint |
|---|---|
| CON-01 | Backend in **TypeScript (strict mode) on Node.js**, using **Fastify**. |
| CON-02 | Frontend in **React + TypeScript + TailwindCSS**, consuming only the public API. |
| CON-03 | **PostgreSQL** is the system of record (D1). SQL-first versioned migrations; Kysely is the single data-access layer (D18, amends D3). |
| CON-04 | The core shall **not contain vendor-specific commands, OIDs or parsing**. Vendor logic lives only in driver packages. |
| CON-05 | One codebase and one build artifact for all deployment targets. Behaviour differs only by configuration. |
| CON-06 | Startup file `server.js`. Listens on `PORT`. No PM2 dependency. No hardcoded paths. |
| CON-07 | Redis is optional (D2). Every feature works without it in single-process mode. |
| CON-08 | Runtime dependencies use permissive licences only. Copyleft software runs only as a separate process or service (D12). |
| CON-09 | Clean Architecture / DDD module boundaries, enforced by automated dependency rules in CI. |
| CON-10 | All API contracts are defined as TypeBox schemas and published as OpenAPI 3.1 (D8). |

### 2.6 Assumptions and dependencies

| ID | Assumption / dependency |
|---|---|
| ASM-01 | OLTs can be reached over SSH and/or SNMP from FiberCore or from a collector. |
| ASM-02 | The operator supplies device credentials with enough privilege (CLI configuration mode, SNMP read and optionally write). |
| ASM-03 | OLT system time is roughly correct (NTP recommended). FiberCore timestamps events on arrival as well as using device time. |
| ASM-04 | TR-069 features need a reachable ACS (GenieACS or compatible) and ONUs configured to point to it. FiberCore can push that ACS configuration where the driver supports it. |
| ASM-05 | ODN-based correlation needs ONUs to be linked to splitter ports. Accuracy depends on how complete the ODN data is. |
| ASM-06 | Vendor CLI output can differ between firmware versions. Drivers declare the firmware versions they support. |

---

## 3. Functional requirements

Areas: IAM (identity & access), TEN (tenancy), AUD (audit), INV (inventory), ODN (topology & GIS), DRV (drivers & device communication), DSC (discovery), PRV (provisioning & ONU lifecycle), SVC (service catalogue), ACS (TR-069/369), TEL (telemetry), FLT (events, alarms, correlation), CFG (configuration management), API, WHK (webhooks), RT (real-time), NTF (notifications), RPT (reports & dashboards), JOB (jobs), COL (collectors), SYS (platform admin), IMP (import/export), SRC (search), UI.

### 3.1 Identity and access management (IAM)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-IAM-001 | The system shall authenticate users with email/username and password, hashed with argon2id (parameters configurable, OWASP minimum). | M | MVP | T |
| FR-IAM-002 | The system shall issue short-lived JWT access tokens (default 15 min) and rotating refresh tokens (default 14 days). It shall detect refresh-token reuse and revoke the token family when that happens. | M | MVP | T |
| FR-IAM-003 | The system shall support TOTP multi-factor authentication (RFC 6238) with recovery codes. Tenant administrators can make MFA mandatory per role. | M | MVP | T |
| FR-IAM-004 | The system should support WebAuthn/passkeys as a second factor. | S | R3 | T |
| FR-IAM-005 | The system shall support role-based access control. A permission is `resource:action` (for example `onu:provision`). Roles are named sets of permissions. Built-in roles cover the user classes in §2.3. Custom roles can be created per tenant. | M | MVP | T |
| FR-IAM-006 | Role assignments shall be scopable to the whole tenant, one or more **sites**, or one or more **OLTs**. Permission checks evaluate the scope of the target resource. | M | MVP | T |
| FR-IAM-007 | The system shall support API keys. They are shown once at creation, stored hashed, carry a name, scopes (a subset of the creator's permissions), an optional expiry, an optional IP allowlist and a last-used timestamp. They can be revoked. | M | MVP | T |
| FR-IAM-008 | The system shall act as an OAuth 2.0 authorization server for the **client credentials** grant (machine-to-machine), with scoped clients. | M | R2 | T |
| FR-IAM-009 | The system should support SSO for users through OIDC (for example Keycloak, Azure AD, Google Workspace), including mapping IdP groups to roles. | S | R3 | T |
| FR-IAM-010 | The system could support LDAP/Active Directory authentication. | C | R4 | T |
| FR-IAM-011 | The system shall provide password policies (minimum length, breached-password check against a local k-anonymity list where configured, lockout after N failed attempts with exponential back-off). | M | MVP | T |
| FR-IAM-012 | Users shall be able to list and revoke their active sessions. Administrators can force logout of any user in their tenant. | M | MVP | T |
| FR-IAM-013 | The system shall support password reset through a time-limited, single-use emailed token. Where email isn't configured, an administrator reset is used instead. | M | MVP | T |
| FR-IAM-014 | The system shall deny by default. Every API endpoint declares the permission it requires, and any endpoint without one fails a CI check. | M | MVP | T/I |

### 3.2 Tenancy (TEN)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-TEN-001 | Every business entity shall belong to exactly one tenant. A single-tenant installation has one default tenant created at setup. | M | MVP | T |
| FR-TEN-002 | Tenant isolation shall be enforced in the application layer **and** by PostgreSQL row-level security on all tenant-owned tables. | M | MVP | T |
| FR-TEN-003 | Platform administrators shall be able to create, suspend and delete tenants, and set per-tenant quotas (OLTs, ONUs, API rate, storage retention). | M | R2 | T |
| FR-TEN-004 | The system shall support **sub-tenants (resellers)**. A parent tenant can delegate a subset of ONUs, PON ports or VLAN ranges to a child tenant, which sees and manages only its delegated resources (open-access/wholesale model). | S | R3 | T |
| FR-TEN-005 | Each tenant shall have its own settings: timezone, locale, units, thresholds, branding (logo, colours, product name) and notification channels. | M | MVP (basic) / R3 (branding) | T |

### 3.3 Audit (AUD)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-AUD-001 | The system shall record an audit entry for every state-changing action. Each entry has the actor (user, API key or OAuth client, collector, or system), tenant, action, target, before/after values for changed fields (secrets redacted), source IP, user agent, request ID and timestamp. | M | MVP | T |
| FR-AUD-002 | The system shall record **every command sent to a device**, with the job reference, the rendered command (credentials redacted), the response summary and the result status. | M | MVP | T |
| FR-AUD-003 | The audit log shall be append-only and hash-chained per tenant, and an integrity check shall be available through the API and CLI. | M | MVP | T |
| FR-AUD-004 | Audit entries shall be searchable and filterable (actor, action, target, time range) and exportable (CSV, JSON). | M | MVP | T |
| FR-AUD-005 | Audit retention shall be configurable (default 400 days), and audit entries may be archived to external storage (S3-compatible or syslog) before purge. | S | R2 | T |
| FR-AUD-006 | Authentication events (login success or failure, MFA, token reuse, lockout) shall be logged as security events. | M | MVP | T |

### 3.4 Inventory (INV)

#### 3.4.1 OLTs

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-INV-001 | Users shall be able to create, read, update and delete OLTs with: name, site, vendor, model, management address(es), access protocols and ports, credentials reference, SNMP settings (v2c community or v3 user/auth/priv), driver selection (auto or explicit), collector assignment (optional), GPS location, tags and notes. | M | MVP | T |
| FR-INV-002 | When an OLT is added, the system shall offer **Test connection**, which checks reachability, authentication and driver compatibility, and reports model, firmware, serial number and uptime. | M | MVP | T/D |
| FR-INV-003 | The system shall auto-detect the vendor, model and firmware through the driver `detect` capability (SNMP sysObjectID/sysDescr and/or CLI banner/version) and suggest the right driver. | M | MVP | T |
| FR-INV-004 | The system shall discover and keep in sync the OLT **physical inventory**: chassis, shelves/frames, slots, boards (type, status, serial, hardware/software version), PON ports (technology, admin/oper state, SFP), uplink ports and SFP modules (vendor, part number, serial, wavelength, DDM values). | M | MVP | T |
| FR-INV-005 | Inventory sync shall run on a schedule (default every 6 h) and on demand. Detected differences (board inserted/removed, SFP changed) shall produce change events and asset-history entries. | M | MVP | T |
| FR-INV-006 | OLTs shall have lifecycle states: `planned`, `staging`, `active`, `maintenance`, `decommissioned`. In `maintenance`, notifications are suppressed (alarms are still recorded). | M | MVP | T |
| FR-INV-007 | Device credentials shall be stored encrypted (§5.4), shall never be returned by any API, and may be shared as a credential set by several OLTs. | M | MVP | T |

#### 3.4.2 ONUs

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-INV-010 | The system shall keep an ONU record with: identifier (GPON SN, EPON MAC, and/or LOID/password), OLT, frame/slot/port/ONU-ID, ONU model and type (bridge, router/HGU, SFU, MDU), firmware, equipment ID, vendor, admin state, operational state, description, **external reference** (customer/subscription ID from the business system), address, GPS location, splitter port link, tags and custom fields. | M | MVP | T |
| FR-INV-011 | The system shall keep an **ONU model catalogue** (vendor, model, equipment ID patterns, number of Ethernet/POTS/Wi-Fi/CATV ports, capabilities, default ONU-type profile per OLT vendor). It is preloaded and editable by the tenant. | M | MVP | T |
| FR-INV-012 | The system shall keep the ONU **operational state model**: `online`, `offline`, `los`, `dying_gasp`, `power_off`, `disabled`, `unauthorized`, `unknown`, with timestamp, reason and the previous state. | M | MVP | T |
| FR-INV-013 | The `external_ref` field shall be unique per tenant when set, and searchable. It is the main key business systems use. | M | MVP | T |
| FR-INV-014 | Tenants shall be able to define **custom fields** (string, number, boolean, enum, date) on ONUs, OLTs and ODN objects, readable and writable through the API. | S | R2 | T |

#### 3.4.3 Passive and physical assets

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-INV-020 | The system shall manage **sites** (central office, POP, cabinet, building) with address, GPS location and hierarchy (region → site). | M | MVP | T |
| FR-INV-021 | The system shall manage **ODFs and patch panels** (ports, connector type), **closures/joint boxes**, **splitters** (§3.5), **fibre cables** (§3.5), **SFP modules** and **spare ONUs** as assets. | M | R2 | T |
| FR-INV-022 | The system shall manage **warehouses** and stock (ONUs, SFPs, splitters, by serial or by quantity), with movements: receive, transfer, issue to technician, install, return, RMA, scrap. | S | R3 | T |
| FR-INV-023 | The system shall manage **technicians** (linked to users optionally) and assets issued to them. | S | R3 | T |
| FR-INV-024 | Each asset shall have an immutable **asset history**: created, moved, installed (where/on what), replaced, removed, RMA, decommissioned, with actor and time. | M | R2 | T |
| FR-INV-025 | Installing an ONU from stock and provisioning it shall link the stock item to the ONU record automatically, by serial. | S | R3 | T |

### 3.5 ODN, topology and GIS (ODN)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-ODN-001 | The system shall model the ODN as a directed graph: **OLT PON port → (fibre segments, ODF ports, closures) → splitter (level 1) → … → splitter (level n) → drop → ONU**, with any number of cascade levels. | M | R2 | T |
| FR-ODN-002 | Splitters shall have: ratio (1:2…1:128), type (PLC, FBT), level, input port, output ports (each linked to a downstream element or free), insertion loss (default by ratio, overridable), location, enclosure and label. | M | R2 | T |
| FR-ODN-003 | Fibre cables and segments shall have: type (SM G.652D, G.657A1/A2, …), fibre count, length (measured or geometry-derived), attenuation/km, endpoints, route geometry (polyline), installation method (aerial/duct/buried) and a fibre/tube colour scheme. | M | R2 | T |
| FR-ODN-004 | **Splice records** shall capture fibre-to-fibre joins inside closures (cable A fibre n ↔ cable B fibre m), with splice loss, date and technician. | S | R3 | T |
| FR-ODN-005 | The system shall compute the **optical budget** for any path (OLT port → ONU) as the sum of fibre attenuation, connector, splice and splitter losses. It compares the result with the PON optics class budget (for example B+ 28 dB, C+ 32 dB) and the measured Rx. Significant measured-vs-expected deviations are flagged. | S | R3 | T |
| FR-ODN-006 | The system shall show a **topology tree view** (OLT → board → PON → splitter(s) → ONU), with live ONU and alarm state, expandable and filterable. | M | R2 | D |
| FR-ODN-007 | The system shall show an **interactive map** (Leaflet) with sites, OLTs, closures, splitters, ONUs (clustered) and fibre routes, coloured by status, with layer toggles and click-through to details. | M | R2 | D |
| FR-ODN-008 | ODN geometry shall be stored in a GIS-ready way (WGS84). PostGIS is used when available, otherwise numeric coordinates plus GeoJSON. Import and export shall support GeoJSON and KML, and Shapefile where feasible. | M | R2 | T |
| FR-ODN-009 | The system shall report **splitter port availability** (free ports per splitter), and answer "nearest splitters with free ports to a coordinate" for sales and serviceability checks. | S | R2 | T |
| FR-ODN-010 | The system shall support **PON-level inference**: if ONUs are linked to a PON but not to splitters, correlation still works at the PON level. | M | R2 | T |
| FR-ODN-011 | The system should learn suggested ONU-to-splitter assignments from fault co-occurrence, distance (ONU-reported range) and signal clustering, and offer them for operator confirmation. It never changes assignments automatically. | C | R4 | T |
| FR-ODN-012 | Map tiles shall be configurable (OpenStreetMap default, self-hosted tile server, or commercial providers by API key). | M | R2 | I |

### 3.6 Drivers and device communication (DRV)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-DRV-001 | Vendor support shall be delivered through **driver plugins**: separately versioned packages that implement the Driver SDK interfaces. The core shall contain no vendor-specific logic (CON-04). | M | MVP | I |
| FR-DRV-002 | Each driver shall publish a **manifest**: ID, name, vendor, version, SDK compatibility range, supported models and firmware (patterns), supported PON technologies, supported transports, and a **capability set**. | M | MVP | T |
| FR-DRV-003 | The driver interfaces shall cover, grouped by capability: **Session** (`connect`, `disconnect`, `execute`); **Detection** (`detectFirmware`, `capabilities`); **Discovery** (`discoverONU`, inventory read); **ONU lifecycle** (`provisionONU`, `deleteONU`, `enableONU`, `disableONU`, `rebootONU`, `factoryReset`); **Telemetry** (`readSignal`, `readTraffic`, status, OLT health: CPU, memory, temperature); **Config** (`backup`, `restore`); plus optional **Firmware**, **Diagnostics** and **Events** (trap/syslog decoding). | M | MVP | T |
| FR-DRV-004 | Before running an operation, the core shall check the target driver's capabilities and return a clear `capability_not_supported` error (API 422) instead of failing at runtime. | M | MVP | T |
| FR-DRV-005 | Provisioning operations shall follow **intent → plan → apply → verify → rollback**. The driver turns a vendor-neutral intent into an ordered plan of steps, each with a compensating step. The core runs it, verifies by reading the state back, and on failure runs the compensating steps in reverse order. | M | MVP | T |
| FR-DRV-006 | Every provisioning operation shall support **dry-run**: it returns the plan (and, for CLI drivers, the rendered commands) without touching the device. | M | MVP | T |
| FR-DRV-007 | Transports shall include **SSH** (password and key auth, legacy algorithms enabled per device only when needed), **SNMP v1/v2c/v3** (get, getbulk, walk, set), **NETCONF over SSH** (R4), **vendor HTTP APIs** and **Telnet** (legacy; must be enabled explicitly per OLT and is flagged insecure in the UI). | M | MVP (SSH, SNMP, Telnet) / R4 (NETCONF) | T |
| FR-DRV-008 | The system shall keep a **session pool per OLT**, with a configurable maximum of concurrent CLI sessions (default 2), idle timeout, keep-alive and automatic reconnect. | M | MVP | T |
| FR-DRV-009 | **Writes to the same OLT shall be serialized** (one configuration transaction at a time per OLT, cluster-wide). Reads may run in parallel up to the pool limit. | M | MVP | T |
| FR-DRV-010 | Every device operation shall have a timeout, retry policy (reads only, by default) and a circuit breaker per OLT. Repeated connection failures mark the OLT `unreachable` and pause non-essential polling with back-off. | M | MVP | T |
| FR-DRV-011 | The system shall receive **SNMP traps** (v1/v2c/v3) and **syslog** (UDP/TCP/TLS, RFC 5424/3164) and route them to the matching OLT's driver for decoding into canonical events. | M | MVP (traps) / R2 (syslog) | T |
| FR-DRV-012 | The Driver SDK shall include a **device simulator** (record and replay of CLI sessions and SNMP walks), a conformance test suite every driver must pass, and typed helpers for CLI prompt handling, pagination ("---- More ----") and output parsing. | M | MVP | T |
| FR-DRV-013 | Drivers shall be loadable from a configured plugin directory and/or npm packages. Third-party drivers shall be disabled until a platform administrator enables them. Signature verification should be supported. | M | MVP (load/enable) / R3 (signing) | T |
| FR-DRV-014 | Raw device interaction (an interactive CLI or command runner) shall be available to users with the `olt:cli` permission. It is fully audited and can be restricted to an allowlist of read-only commands per role. | S | R2 | T |

**3.6.1 Driver coverage plan**

| Vendor | Families (initial) | PON | Release |
|---|---|---|---|
| Huawei | MA5600T/MA5603T/MA5608T, MA5800-X2/X7/X15/X17, EA5800 | GPON, XG(S)-PON, EPON | MVP |
| ZTE | C300, C320, C600, C620, C650 | GPON, XG(S)-PON, EPON | MVP |
| VSOL | V1600G, V1600D, V1600GT, V2800 series | GPON, EPON | MVP |
| FiberHome | AN5516-01/04/06, AN6000 | GPON, EPON | R3 |
| C-Data | FD1104/1108/1208/1616 series | GPON, EPON | R3 |
| Nokia | ISAM FX/7360, Lightspan (NETCONF) | GPON, XGS-PON | R4 |
| BDCOM | P3310/P3600 series, GP3600 | EPON, GPON | R4 |
| Raisecom | ISCOM5800 series | GPON | R4 |
| TP-Link | DS-P7001 series | GPON | R4 |

The exact model and firmware coverage per driver is fixed in Phase 5 and published in the driver manifests.

### 3.7 ONU discovery (DSC)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-DSC-001 | The system shall detect **unauthorized ONUs** on all managed OLTs. It uses traps or autofind events where the device supports them, plus periodic polling (default every 60 s, configurable per OLT). | M | MVP | T |
| FR-DSC-002 | The unauthorized list shall show OLT, frame/slot/port, SN/MAC/LOID, equipment ID/model (when reported), first-seen and last-seen times, and the Rx power when available. | M | MVP | T |
| FR-DSC-003 | The system shall raise `onu.discovered` events (webhook and real-time) when a new unauthorized ONU appears. | M | MVP | T |
| FR-DSC-004 | The system shall support **auto-authorization rules**: match conditions (OLT/PON, SN prefix/vendor, model, LOID pattern, a pre-registered expected SN from the API) → action (authorize with service template X). Every automatic action is audited. | S | R2 | T |
| FR-DSC-005 | Business systems shall be able to **pre-register expected ONUs** (SN or LOID, plus service template and external reference) through the API. The ONU is provisioned automatically when it appears on any eligible PON (zero-touch provisioning). | S | R2 | T |
| FR-DSC-006 | The system shall detect **ONU moves** (an authorized SN appearing on a different port) and either flag them or re-provision automatically according to tenant policy. | S | R3 | T |
| FR-DSC-007 | The system shall detect **duplicate or rogue** identifiers (the same SN on several OLTs, or an ONU flooding the PON / rogue ONU alarms) and raise alarms. | S | R3 | T |

### 3.8 Provisioning and ONU lifecycle (PRV)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-PRV-001 | Users and API clients shall be able to **authorize/provision an ONU** by specifying: OLT/port (or "where discovered"), identifier (SN/MAC/LOID ± password), ONU model, service template (§3.9) or explicit services, description, external reference, optional ODN link and location. | M | MVP | T |
| FR-PRV-002 | Provisioning shall automatically allocate the ONU-ID (lowest free on the port, or as specified) and any vendor resources (GEM ports, service-port indexes, T-CONTs), and avoid conflicts. | M | MVP | T |
| FR-PRV-003 | Provisioning shall configure, as the template requires: line/bandwidth profiles (T-CONT/DBA, GEM), ONU service/type profile, VLAN mode per UNI port (access/untagged, trunk, translate, transparent, Q-in-Q), service ports to uplink VLANs, multicast/IPTV VLAN, VoIP VLAN, management/TR-069 VLAN and ONU WAN mode (bridge, router PPPoE/DHCP/static via OMCI where supported, or ACS). | M | MVP | T |
| FR-PRV-004 | Provisioning shall be **atomic from the user's point of view**: either the ONU reaches the target state and is verified, or all applied steps are rolled back and a structured error comes back with the failed step and the device response. | M | MVP | T |
| FR-PRV-005 | Provisioning requests shall accept an **Idempotency-Key**. Retrying the same request with the same key returns the original job and result instead of provisioning twice. | M | MVP | T |
| FR-PRV-006 | Long-running operations shall run asynchronously as **jobs** (§3.16). The API returns `202 Accepted` with a job resource, and progress is streamed in real time. | M | MVP | T |
| FR-PRV-007 | The system shall support ONU lifecycle operations: **enable, disable (suspend), reboot, factory reset, delete (deauthorize), change service/template, change VLAN, change description/external reference, move to another port/OLT, replace device (swap SN, keep services)**. | M | MVP (enable, disable, reboot, delete, change service) / R2 (factory reset, move, replace) | T |
| FR-PRV-008 | **Suspend/resume** shall be available as a business-friendly operation, configurable per tenant to mean admin-disable of the ONU, removal of service ports, or moving to a "walled garden" VLAN. This is the operation billing systems use for non-payment. | M | MVP | T |
| FR-PRV-009 | The system shall support **bulk operations** (enable, disable, reboot, change template, delete) on a filtered or explicit set of ONUs. They run as a parent job with child jobs, configurable concurrency per OLT, and partial-failure reporting. | M | R2 | T |
| FR-PRV-010 | Provisioning-type operations shall support **approval workflows** (optional per tenant and per operation type): a request is created, an approver with permission approves or rejects, and approved requests are executed. | C | R3 | T |
| FR-PRV-011 | The system shall detect **configuration drift** per ONU (the device state differs from FiberCore's intended state) during sync. It shows the differences and offers *re-apply intent* or *adopt device state*. | S | R2 | T |
| FR-PRV-012 | The system shall **import existing ONUs** already configured on an OLT (brownfield onboarding) by reading device configuration and creating ONU records. It maps each ONU to the closest matching template, or marks it "custom/unmanaged services". | M | MVP | T |
| FR-PRV-013 | Each ONU shall offer **diagnostics**: live optical Rx/Tx at ONU and OLT, temperature, voltage, bias current, distance/range, uptime, last down cause, UNI port status, MAC addresses learned, and the ONU's alarm and event history. | M | MVP (signal, status, last down cause) / R2 (full) | T |
| FR-PRV-014 | Provisioning templates shall render **per-vendor** through drivers, so one template (for example "Home 100M PPPoE") can be applied to ONUs on Huawei, ZTE and VSOL OLTs without changes. | M | MVP | T |

### 3.9 Service catalogue (SVC)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-SVC-001 | The system shall manage **VLANs** per tenant and per OLT/site scope: ID, name, purpose (internet, IPTV, VoIP, management, TR-069, walled garden, transit), and Q-in-Q outer/inner, with checks against OLT uplink VLAN membership. | M | MVP | T |
| FR-SVC-002 | The system shall manage **bandwidth profiles** (upstream DBA type/assured/max, downstream rate limit, burst) in neutral units. Drivers map them to vendor DBA/traffic profiles and create the device profiles if they are missing. | M | MVP | T |
| FR-SVC-003 | The system shall manage **service templates** combining: technology, applicable ONU types/models, per-UNI configuration, services (internet/IPTV/VoIP/management) with VLAN and bandwidth profile, WAN mode, TR-069 parameters and optional ACS preset. | M | MVP | T |
| FR-SVC-004 | The system shall **synchronize vendor profiles** (line, service, DBA, traffic, ONU-type profiles) from OLTs into the catalogue, show which neutral profile each maps to, and allow vendor-native profiles to be referenced directly as an escape hatch. | M | MVP | T |
| FR-SVC-005 | Templates shall be versioned. Changing a template shall not change existing ONUs until a **template rollout** (bulk job) is started explicitly. | S | R2 | T |
| FR-SVC-006 | The system shall validate templates against device capabilities before applying them (for example "ONU model X has 1 Ethernet port but the template configures 4"). | M | MVP | T |

### 3.10 ONU-side configuration through ACS (ACS)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-ACS-001 | The system shall integrate with a TR-069 ACS through an **ACS adapter interface**, with a GenieACS NBI adapter first (D5). | M | R2 | T |
| FR-ACS-002 | The system shall link ACS devices to ONU records automatically, by serial number / OUI-ProductClass-Serial matching. | M | R2 | T |
| FR-ACS-003 | Users and API clients shall be able to read and set common parameters: **Wi-Fi** (SSID, password, band, channel, enable), **WAN** (PPPoE username/password, connection type), **LAN** (DHCP, IP), **admin password**, and run **reboot, factory reset, ping/traceroute diagnostics, and firmware upgrade**. | M | R2 | T |
| FR-ACS-004 | ACS presets shall be attachable to service templates, so newly provisioned ONUs receive their configuration automatically on first inform. | S | R2 | T |
| FR-ACS-005 | ACS-dependent operations shall degrade gracefully when no ACS is configured (the capability is hidden or returns 422 with a clear reason). | M | R2 | T |
| FR-ACS-006 | The system could provide a native TR-369 (USP) controller. | C | R4+ | T |

### 3.11 Telemetry (TEL)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-TEL-001 | The system shall collect **ONU optical metrics**: ONU Rx, ONU Tx, OLT Rx (upstream, per ONU), temperature, voltage and bias current where available. Default interval 15 min, configurable per tenant/OLT from 1 to 60 min. | M | MVP | T |
| FR-TEL-002 | The system shall track **ONU status changes** in real time (traps/events where supported) and through polling reconciliation (default 5 min). | M | MVP | T |
| FR-TEL-003 | The system shall collect **ONU traffic** counters (in/out octets, and errors where available) per ONU, and per UNI where available, and compute rates. Default interval 5 min. | M | MVP | T |
| FR-TEL-004 | The system shall collect **OLT health** (CPU, memory, temperature, fan/power status per board/chassis), **PON port metrics** (traffic, utilization against capacity, ONU count, optical Tx of the PON SFP) and **uplink port traffic**. | M | MVP | T |
| FR-TEL-005 | The system shall provide **on-demand live reads** (for example "refresh signal now"), bypassing the polling interval and subject to per-OLT rate limits. | M | MVP | T |
| FR-TEL-006 | The system shall store raw samples, **hourly rollups** (min/avg/max/last/p95) and **daily rollups**. Default retention follows the deployment's **retention profile** (D19): `small`, `standard`, `large-native` or `timescale` (for example `timescale`: raw 7 d, hourly 13 months, daily 5 years). Retention is configurable per tenant within platform limits. | M | MVP | T |
| FR-TEL-007 | The system shall serve time series through the API with automatic resolution selection (raw/hourly/daily by range) and a maximum-points parameter. | M | MVP | T |
| FR-TEL-008 | The system shall evaluate **thresholds** on metrics (static, per tenant/OLT/template/ONU model, with hysteresis). Defaults: ONU Rx warning ≤ −25 dBm, critical ≤ −27 dBm, overload ≥ −8 dBm; OLT CPU ≥ 85 %; temperature per vendor. Threshold crossings raise alarms (§3.12). | M | MVP | T |
| FR-TEL-009 | The system should detect **signal degradation trends** (for example Rx dropping by ≥ 3 dB over 7 days) per ONU and per splitter group. | S | R3 | T |
| FR-TEL-010 | The system should provide **PON capacity analytics**: ONUs per PON against maximum, utilization percentiles (p95), and a saturation forecast. | S | R3 | T |
| FR-TEL-011 | The polling engine shall **shard** OLTs across poller instances, rebalance automatically when instances join or leave, and guarantee each OLT is polled by exactly one active poller. | M | MVP (single) / R2 (sharding) | T |
| FR-TEL-012 | The polling engine shall prefer SNMP bulk operations for fleet-wide reads and adapt intervals to load (back off on slow or erroring OLTs). It shall expose per-OLT poll duration and success metrics. | M | MVP | T |
| FR-TEL-013 | Metrics should be exportable to external systems (Prometheus exposition of aggregate metrics, InfluxDB line protocol / OTLP export). | C | R4 | T |

### 3.12 Events, alarms and correlation (FLT)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-FLT-001 | The system shall turn all fault inputs (traps, syslog, poll state changes, threshold crossings, driver errors, collector status) into **canonical events** with a defined type catalogue (Appendix A), severity, source, affected object and timestamps (device time, received time). | M | MVP | T |
| FR-FLT-002 | The system shall keep **alarms** with a lifecycle: `active` → `acknowledged` → `cleared` (automatically when a clearing event arrives, or manually with permission) → `closed`. Every transition records actor and time. | M | MVP | T |
| FR-FLT-003 | The system shall **deduplicate** repeated events for the same object and type into one alarm with an occurrence count and first/last seen times. | M | MVP | T |
| FR-FLT-004 | The system shall apply **flap damping**: an object that toggles state more than N times in M minutes gets one `flapping` alarm, and notifications are throttled. | M | MVP | T |
| FR-FLT-005 | The system shall classify ONU down causes using vendor-reported reasons: **dying gasp → power loss at customer premises** (not counted as a fibre fault), **LOS/LOSi/LOFi → optical path fault**, **admin disabled**, **deactivated/unauthorized**, **unknown**. | M | MVP | T |
| FR-FLT-006 | The system shall perform **topology-aware correlation**. Within a sliding window (default 90 s) it groups optical-path ONU failures by ODN ancestor. When the share of failed descendants of a node is above a threshold (default ≥ 80 % and ≥ 3 ONUs) while siblings elsewhere stay up, it raises one **incident** naming that node (splitter, fibre segment or PON port) as the probable fault location. | M | R2 | T |
| FR-FLT-007 | Without ODN data, the system shall still correlate at the **PON-port level** ("x of y ONUs on PON 0/1/3 lost signal at the same time → probable feeder fibre / PON fault"), and at the **OLT level** (OLT unreachable → suppress all child alarms). | M | MVP | T |
| FR-FLT-008 | Each incident shall carry: probable cause, location (node, map position), confidence score, affected ONU count and list, affected **external references** (so business systems can notify customers), child alarms (suppressed from notifications), start time, and clear time when ≥ 90 % of the affected ONUs recover. | M | R2 (full) / MVP (PON level) | T |
| FR-FLT-009 | Correlation rules shall be configurable per tenant (window, thresholds, enable/disable per rule) without code changes. The rule definitions are versioned. | S | R2 | T |
| FR-FLT-010 | The system shall support **maintenance windows** (one-off or recurring) scoped to OLTs, PONs, sites or ODN nodes. During a window, alarms are recorded but notifications and webhooks are suppressed or tagged according to configuration. | M | R2 | T |
| FR-FLT-011 | Users shall be able to acknowledge, comment on, assign and manually clear alarms and incidents, and link an external ticket ID. | M | MVP | T |
| FR-FLT-012 | Alarm and incident history shall be retained (default 400 days) and searchable. | M | MVP | T |
| FR-FLT-013 | The system shall detect **mass outages** (OLT down, uplink down, power events affecting many ONUs at once) and summarize them as one incident. | M | MVP | T |

### 3.13 Configuration management (CFG)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-CFG-001 | The system shall back up OLT configurations on a schedule (default daily) and on demand, using the driver `backup` capability (CLI dump or file transfer). | M | MVP | T |
| FR-CFG-002 | Backups shall be versioned and deduplicated (no new version if the content hash is unchanged), compressed, and stored in the database or in S3-compatible / filesystem storage (configurable). | M | MVP | T |
| FR-CFG-003 | The system shall show a **diff** between any two backup versions, highlighting changes, and emit `configuration.changed` when a scheduled backup differs from the previous one. | M | MVP | T |
| FR-CFG-004 | The system shall support **restore** of a configuration version where the driver supports it. Restore requires an elevated permission and explicit confirmation, and is audited. | S | R2 | T |
| FR-CFG-005 | Backup retention shall be configurable (count and/or age). | M | MVP | T |
| FR-CFG-006 | The system should check OLT configuration against **compliance rules** (for example "Telnet disabled", "SNMP v3 only", "NTP configured") and report violations. | C | R4 | T |
| FR-CFG-007 | The system should manage **OLT and ONU firmware**: a firmware repository, compatibility matrix, staged rollout (canary → batch), and rollback where supported. | S | R4 | T |

### 3.14 Public API (API)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-API-001 | All functionality shall be available through a versioned REST API under `/api/v1`. **The web UI shall use only this public API** (no private endpoints). | M | MVP | I/T |
| FR-API-002 | The API shall be described by an OpenAPI 3.1 document generated from source schemas, served at `/api/v1/openapi.json`, with **Swagger UI** at `/api/docs` (can be turned off in production). | M | MVP | T |
| FR-API-003 | The API shall use JSON, consistent resource naming, ISO-8601 UTC timestamps, opaque string IDs (UUIDv7), and RFC 9457 Problem Details for errors (with a stable `code` field and a `requestId`). | M | MVP | T |
| FR-API-004 | Collection endpoints shall support cursor pagination, filtering, sorting, sparse fieldsets and includes, using a documented common grammar. | M | MVP | T |
| FR-API-005 | The API shall accept JWT bearer tokens, API keys (`Authorization: Bearer fc_…` or the `X-API-Key` header) and OAuth2 client credentials tokens. | M | MVP (JWT, keys) / R2 (OAuth2) | T |
| FR-API-006 | The API shall enforce **rate limits** per credential and per tenant (configurable), return `429` with `Retry-After`, and include rate-limit headers. | M | MVP | T |
| FR-API-007 | Mutating endpoints with side effects on devices shall support `Idempotency-Key`. Entity updates shall support optimistic concurrency (`If-Match` / ETag). | M | MVP | T |
| FR-API-008 | The API shall provide **bulk** endpoints and **search** endpoints suited to integration (for example look up an ONU by SN, MAC, external reference or customer address). | M | MVP | T |
| FR-API-009 | The project shall publish generated SDKs for **TypeScript** (used by the web app), **PHP** and **Python**, versioned with the API. | M | MVP (TS) / R2 (PHP, Python) | T |
| FR-API-010 | API versioning policy: additive changes only within `v1`. Breaking changes need `v2`, run side by side with `v1` for at least 12 months, and deprecated items are flagged with `Deprecation`/`Sunset` headers. | M | MVP | I |
| FR-API-011 | The API shall expose **capability discovery** per OLT and per ONU (which operations are supported), so clients can adapt their UI and logic. | M | MVP | T |

### 3.15 Webhooks (WHK)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-WHK-001 | Tenant administrators shall be able to register webhook endpoints (URL, description, subscribed event types with wildcard support such as `onu.*`, an optional filter by site/OLT/tag, active flag). | M | MVP | T |
| FR-WHK-002 | Supported event types shall include at least the brief's set: `onu.online`, `onu.offline`, `onu.deleted`, `onu.provisioned`, `onu.rebooted`, `onu.signal.warning`, `onu.signal.critical`, `olt.online`, `olt.offline`, `configuration.changed`, `alarm.created`, `alarm.cleared`. They are extended in Appendix B (for example `onu.discovered`, `onu.suspended`, `incident.created`, `job.completed`). | M | MVP | T |
| FR-WHK-003 | Payloads shall follow **CloudEvents 1.0** (structured JSON) with `id`, `source`, `type`, `time`, `tenantid`, `subject` and `data`. Data schemas are versioned and published in OpenAPI. | M | MVP | T |
| FR-WHK-004 | Every delivery shall be **signed** with HMAC-SHA256 over `"{timestamp}.{body}"`, using a per-endpoint secret, sent in a `FiberCore-Signature` header with a timestamp to protect against replay. Secret rotation shall support two active secrets. | M | MVP | T |
| FR-WHK-005 | Events shall be produced through a **transactional outbox**, so an event is delivered only if its state change committed, and is never lost after commit. | M | MVP | T |
| FR-WHK-006 | Delivery shall be at-least-once, with retries using exponential back-off and jitter for up to 24 h (configurable), a `dead` state after exhaustion, and automatic endpoint disable after sustained failure (with notification). | M | MVP | T |
| FR-WHK-007 | The system shall keep a **delivery log** (request, response status and body excerpt, latency, attempt number), searchable through the UI and API. Manual redelivery and a test-ping action shall be available. | M | MVP | T |
| FR-WHK-008 | Ordering: deliveries for the same subject (for example one ONU) shall be sent in order, best effort. Each event carries a monotonically increasing sequence per subject, so receivers can reorder. | S | R2 | T |
| FR-WHK-009 | Outbound webhook calls shall be protected against SSRF: private, loopback and link-local destinations are blocked by default (an administrator can allow specific ones for on-premises use). Only HTTPS is allowed unless an administrator permits HTTP. | M | MVP | T |

### 3.16 Real-time streaming and jobs (RT, JOB)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-RT-001 | The system shall provide authenticated real-time streams over **WebSocket (Socket.IO)**, falling back to long-polling, with subscription to topics (tenant alarms, OLT X, ONU Y, job Z, discovery feed). Permission checks apply per topic. | M | MVP | T |
| FR-RT-002 | The system should offer a **Server-Sent Events** endpoint for the same event feed (simple integrations, proxies that don't support WebSockets). | S | R2 | T |
| FR-RT-003 | High-frequency streams (live signal/traffic) shall be throttled server-side (default ≤ 1 update/s per subject). | M | MVP | T |
| FR-JOB-001 | All device operations and long tasks shall run as **jobs** with status (`queued`, `running`, `succeeded`, `failed`, `rolled_back`, `cancelled`), progress, step log, result and error. Jobs can be listed and queried through the API. | M | MVP | T |
| FR-JOB-002 | Queued jobs shall be cancellable. Running jobs can be cancelled only between plan steps, followed by rollback. | S | R2 | T |
| FR-JOB-003 | Job history retention shall be configurable (default 90 days). | M | MVP | T |

### 3.17 Notifications (NTF)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-NTF-001 | The system shall send notifications for alarms, incidents and system events through channels: **email (SMTP)**, **Telegram**, **Slack/Microsoft Teams (webhook)**, **SMS gateway (generic HTTP, with adapters for common providers)** and in-app. WhatsApp Business is an optional adapter. | M | MVP (email, Telegram, in-app) / R2 (others) | T |
| FR-NTF-002 | Users and teams shall configure notification rules: event type/severity, scope (site, OLT, tag), schedule (on-call hours), channel, grouping/digest interval and escalation (re-notify if not acknowledged within N minutes). | M | R2 | T |
| FR-NTF-003 | Notification content shall be templated and localized. | S | R2 | T |

### 3.18 Reports and dashboards (RPT)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-RPT-001 | The system shall provide a **main dashboard**: OLT/ONU counts by state, active incidents and alarms, unauthorized ONUs, ONUs with weak signal, top PON utilization, recent provisioning activity and OLT health. | M | MVP | D |
| FR-RPT-002 | The system shall provide standard reports: ONU inventory, signal quality distribution (per OLT/PON/splitter), ONUs below threshold, outage/availability per OLT/PON/ONU, incident MTTR/MTBF, provisioning activity, PON capacity, configuration changes and audit summary. | M | R2 | T |
| FR-RPT-003 | Reports shall be exportable (CSV, XLSX, PDF), and schedulable for delivery by email or storage. | S | R2 | T |
| FR-RPT-004 | The system should support user-configurable dashboards (widget layout, saved filters). | C | R3 | D |
| FR-RPT-005 | The system shall compute **ONU availability (SLA)** from status history, excluding maintenance windows and (configurably) customer-side power loss (dying gasp). | S | R2 | T |

### 3.19 Remote collectors (COL)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-COL-001 | The system shall support **remote collectors**: lightweight agents (same build, `collector` role) deployed inside an operator network. They connect **outbound only** to the core over mutually authenticated TLS (WebSocket/HTTP2). | M | R3 | T |
| FR-COL-002 | A collector is enrolled with a one-time token, receives a client certificate, and can be revoked. | M | R3 | T |
| FR-COL-003 | OLTs assigned to a collector shall have all device jobs, polling, and trap/syslog reception handled by that collector. The core sends jobs and receives results, metrics and events. | M | R3 | T |
| FR-COL-004 | Collectors shall buffer metrics and events locally during disconnection (bounded, disk-backed) and forward them when reconnected. | M | R3 | T |
| FR-COL-005 | Device credentials sent to collectors shall be encrypted per collector and held only in memory on the collector. | M | R3 | T |
| FR-COL-006 | Collector health (connected, version, load, queue depth, buffered items) shall be monitored and alarmed. Collectors can be upgraded from the core (signed package) or by the operator. | S | R3 | T |
| FR-COL-007 | Collectors shall support high availability (two or more collectors per site with automatic failover of OLT assignments). | S | R4 | T |

### 3.20 Platform administration (SYS)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-SYS-001 | The system shall provide a **first-run setup** (web wizard and CLI) that checks prerequisites (DB connectivity, migrations, optional Redis/Timescale/PostGIS detection), creates the first tenant and administrator, and sets the encryption key source. | M | MVP | D |
| FR-SYS-002 | All configuration shall come from environment variables (with an optional `.env` file), validated at startup with clear errors. Secrets can come from files (`*_FILE`) for Docker/Kubernetes secrets. | M | MVP | T |
| FR-SYS-003 | The system shall provide a CLI (`fibercore`) for migrations, seeding, user recovery, key rotation, audit verification, health checks, driver management and backup/restore of the FiberCore database. | M | MVP | T |
| FR-SYS-004 | Database migrations shall run automatically at startup (configurable) or through the CLI. They are safe for rolling upgrades (expand/contract pattern). | M | MVP | T |
| FR-SYS-005 | The system shall expose `/health/live`, `/health/ready` (DB, queue, Redis if configured) and `/metrics` (Prometheus; access-controlled). | M | MVP | T |
| FR-SYS-006 | The system shall show platform status in the UI: version, role of each node, queue depths, poller assignments, driver versions and collector status. | M | R2 | D |
| FR-SYS-007 | Encryption keys shall support rotation: new data is encrypted with the new key, and existing secrets are re-wrapped through the CLI, with no downtime. | M | MVP | T |
| FR-SYS-008 | Licence/feature flags shall be configurable, for enabling or disabling modules per installation or tenant. | S | R2 | T |

### 3.21 Import / export and search (IMP, SRC)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-IMP-001 | The system shall import OLTs, ONUs (pre-registration), ODN objects and sites from CSV/XLSX, with field mapping, validation preview, row-level error report and dry-run. | M | R2 | T |
| FR-IMP-002 | The system shall provide a migration importer for SmartOLT exports/API (ONU list with SN, port, profile, external ID) to ease competitor migration. | S | R2 | T |
| FR-IMP-003 | All list views and API collections shall be exportable to CSV/XLSX/JSON. | M | MVP | T |
| FR-SRC-001 | The system shall provide **global search** across ONUs (SN, MAC, LOID, description, external reference, address), OLTs, splitters, sites and incidents, with type-ahead (p95 ≤ 300 ms at 100k ONUs). Implemented on the search projection (D20). | M | MVP | T |

### 3.22 User interface (UI)

| ID | Requirement | Pri | Rel | Ver |
|---|---|---|---|---|
| FR-UI-001 | The web UI shall be a responsive single-page app (desktop, tablet, mobile), AdminLTE-inspired: collapsible sidebar, top bar with global search, notifications and user menu, and card-based content. | M | MVP | D |
| FR-UI-002 | The UI shall support light and dark themes (respecting the system preference) and tenant branding. | M | MVP (theme) / R3 (branding) | D |
| FR-UI-003 | The UI shall be internationalized (externalized strings, locale-aware formatting, RTL support). English at launch (D15). | M | MVP | I |
| FR-UI-004 | Large tables (100k+ rows) shall use server-side pagination, filtering and sorting, with virtualized rendering, saved views and column selection. | M | MVP | T |
| FR-UI-005 | The UI shall show live updates (status changes, new alarms, job progress) without manual refresh. | M | MVP | D |
| FR-UI-006 | Key workflows shall be fast: authorize an unconfigured ONU in ≤ 3 clicks from the discovery list using a template, and find any ONU by SN/external reference from any page. | M | MVP | D |
| FR-UI-007 | The UI shall hide or disable actions the user lacks permission for, or that the device can't do, with explanatory tooltips. | M | MVP | D |
| FR-UI-008 | The UI shall meet **WCAG 2.2 AA** for all screens, verified automatically in CI (axe and keyboard tests in light, dark and phone layouts); every chart has a table view (amended by D42). | M | MVP | T |
| FR-UI-009 | A mobile-optimized **technician view** shall support: find ONU, live signal check, authorize, record GPS location and splitter port, and take a photo of the installation. | S | R3 | D |

---

## 4. External interface requirements

### 4.1 User interfaces
These are described in §3.22, and the detailed design comes in Phase 6. The UI is delivered as static assets, served by the FiberCore server or by any web server/CDN.

### 4.2 Software interfaces

| Interface | Direction | Protocol / format | Notes |
|---|---|---|---|
| Public REST API | Inbound | HTTPS, JSON, OpenAPI 3.1 | §3.14 |
| Real-time | Inbound | WebSocket (Socket.IO), SSE | §3.16 |
| Webhooks | Outbound | HTTPS POST, CloudEvents JSON, HMAC | §3.15 |
| TR-069 ACS | Outbound | GenieACS NBI (HTTP/JSON) | §3.10 |
| OIDC IdP | Outbound | OpenID Connect | §3.1 |
| SMTP / chat / SMS | Outbound | SMTP, HTTPS | §3.17 |
| Object storage | Outbound | S3 API | backups, archives, exports |
| Prometheus / OTel | Inbound / outbound | HTTP exposition, OTLP | §5.8 |
| Map tiles | Outbound (browser) | XYZ tiles | §3.5 |

### 4.3 Device interfaces

| Interface | Direction | Notes |
|---|---|---|
| SSH v2 (CLI) | Outbound to OLT | Configurable algorithms; jump-host support should be added (R3) |
| SNMP v1/v2c/v3 | Outbound to OLT | get/getbulk/walk/set |
| SNMP traps/informs | Inbound from OLT | UDP 162 (configurable; unprivileged port option with redirect) |
| Syslog | Inbound from OLT | UDP/TCP 514 or TLS 6514 (configurable) |
| NETCONF | Outbound to OLT | Over SSH, port 830 (R4) |
| Telnet | Outbound to OLT | Legacy, opt-in per OLT |
| TFTP/SFTP/FTP | Inbound / outbound | For OLT backup/firmware transfer, where the driver needs it |

### 4.4 Communications interfaces
- All external HTTP traffic is over TLS 1.2+ (TLS 1.3 preferred), terminated at a reverse proxy or the Node.js server.
- Collector ↔ core traffic uses mutual TLS.
- The system shall work behind reverse proxies, honouring `X-Forwarded-*` from configured trusted proxies only, and shall support a sub-path deployment (`BASE_PATH`, for example `/fibercore`).

---

## 5. Non-functional requirements

### 5.1 Performance

| ID | Requirement | Target |
|---|---|---|
| NFR-PERF-001 | API latency for read endpoints (single resource, filtered list ≤ 100 items) at nominal load | p95 ≤ 200 ms, p99 ≤ 500 ms |
| NFR-PERF-002 | API throughput on a reference node (4 vCPU / 8 GB, PostgreSQL on a separate node) | ≥ 1,000 req/s mixed read workload per `api` instance |
| NFR-PERF-003 | Time from an ONU status change (trap received) to WebSocket/webhook dispatch | p95 ≤ 5 s |
| NFR-PERF-004 | Time from an ONU status change (poll-only devices) to detection | ≤ 1 polling interval + 30 s |
| NFR-PERF-005 | ONU provisioning job duration (excluding device-side delay) | Core overhead ≤ 1 s; end-to-end typical ≤ 20 s on Huawei/ZTE/VSOL |
| NFR-PERF-006 | Telemetry ingestion capacity | ≥ 20,000 samples/s sustained per installation (reference hardware) |
| NFR-PERF-007 | Time-series query (one ONU, 30 days) | p95 ≤ 500 ms |
| NFR-PERF-008 | Dashboard initial load (cold, 100k ONUs) | ≤ 2.5 s LCP on broadband; JS bundle initial ≤ 300 KB gzip |
| NFR-PERF-009 | Global search type-ahead | p95 ≤ 300 ms |
| NFR-PERF-010 | WebSocket fan-out | ≥ 5,000 concurrent clients per `api` instance, with the Redis adapter for horizontal scale |

### 5.2 Scalability and capacity

| ID | Requirement |
|---|---|
| NFR-SCAL-001 | One installation shall support **≥ 500 OLTs and ≥ 100,000 ONUs**, scaling horizontally (adding `api`, `worker` and `poller` instances) without architectural change. |
| NFR-SCAL-002 | Storage shall hold **≥ 1 billion** metric rows (raw plus rollups), using partitioning or hypertables with retention and compression. |
| NFR-SCAL-003 | `api`, `worker` and `poller` roles shall be stateless (state lives in PostgreSQL/Redis) and horizontally scalable. `scheduler` uses leader election. |
| NFR-SCAL-004 | Tier envelopes shall be documented and tested: **cPanel/single-process** ≤ 20 OLTs / 5k ONUs; **single VPS (all-in-one with Redis)** ≤ 100 OLTs / 25k ONUs; **multi-node** ≥ 500 OLTs / 100k+ ONUs. |

### 5.3 Availability and reliability

| ID | Requirement |
|---|---|
| NFR-AVL-001 | Multi-node deployments shall support **99.9 %** platform availability, with no single point of failure (replicated DB, ≥ 2 instances per stateless role, Redis Sentinel/cluster or the managed equivalent). |
| NFR-AVL-002 | Rolling upgrades shall be possible without API downtime (backward-compatible migrations, graceful shutdown that drains in-flight requests and jobs within a configurable timeout, default 30 s). |
| NFR-REL-001 | No committed domain event shall be lost (outbox). Webhooks are at-least-once. |
| NFR-REL-002 | Provisioning shall never leave an ONU in an undefined half-configured state without a recorded failure plus a rollback attempt, and a drift flag if the rollback fails. |
| NFR-REL-003 | A device outage or misbehaving driver shall not affect other OLTs (per-OLT isolation, timeouts, circuit breakers, bulkheads per OLT and per driver). |
| NFR-REL-004 | The platform shall recover automatically after DB/Redis restarts (reconnect with back-off; jobs resume or are retried safely). |
| NFR-REL-005 | Backup/restore of FiberCore data shall be documented, with RPO ≤ 15 min (WAL archiving) and RTO ≤ 1 h for the reference HA deployment. |

### 5.4 Security

| ID | Requirement |
|---|---|
| NFR-SEC-001 | Meet **OWASP ASVS 4.0 Level 2** and mitigate the OWASP API Security Top 10. |
| NFR-SEC-002 | Device credentials, webhook secrets and integration tokens shall use **envelope encryption** (AES-256-GCM data keys wrapped by a KEK). The KEK comes from env/file, HashiCorp Vault or a cloud KMS, and is never stored in the database. |
| NFR-SEC-003 | Secrets shall never appear in logs, API responses, error messages, audit diffs or job logs (centralized redaction, tested). |
| NFR-SEC-004 | Security headers shall be set (CSP, HSTS when TLS, X-Content-Type-Options, frame-ancestors, Referrer-Policy). CORS is allowlist-based. Cookies, if used, are `Secure; HttpOnly; SameSite=Strict`. |
| NFR-SEC-005 | All input shall be validated against schemas, rejecting unknown properties, with size limits on bodies, arrays and strings. |
| NFR-SEC-006 | **Device command injection** shall be prevented: drivers build commands only from validated, typed parameters (for example SN regex, integer ranges, VLAN 1–4094, description charset), never by concatenating raw user strings. Raw CLI access (FR-DRV-014) is a separate, audited, permissioned feature. |
| NFR-SEC-007 | Rate limiting and brute-force protection shall cover authentication endpoints. |
| NFR-SEC-008 | Dependencies shall be scanned in CI (known vulnerabilities, licence policy per D12). An SBOM (CycloneDX) is published per release. Container images are minimal and non-root. |
| NFR-SEC-009 | Tenant isolation shall be verified by automated cross-tenant access tests on every API endpoint. |
| NFR-SEC-010 | Webhooks shall be signed (FR-WHK-004) and protected against SSRF (FR-WHK-009). |
| NFR-SEC-011 | Third-party drivers run in-process with full trust once enabled. The documentation shall state this, and enabling one requires a platform administrator plus an audit entry. (Process sandboxing of drivers is a future enhancement.) |
| NFR-SEC-012 | Insecure transports (Telnet, SNMP v1/v2c) shall be visibly flagged per OLT in the UI and in reports. |

### 5.5 Maintainability and code quality

| ID | Requirement |
|---|---|
| NFR-MNT-001 | TypeScript `strict`, no `any` in production code without a justified suppression, ESLint + Prettier enforced in CI. |
| NFR-MNT-002 | Module boundaries enforced automatically (CON-09). Each module exposes a public interface; cross-module imports of internals fail CI. |
| NFR-MNT-003 | Test coverage: domain and application layers ≥ 90 % lines; overall ≥ 80 %. Every driver passes the SDK conformance suite against recorded fixtures. |
| NFR-MNT-004 | Each module ships with: README, API docs (generated), architecture notes and changelog entries. |
| NFR-MNT-005 | Conventional commits and semantic versioning. Releases have generated changelogs. |

### 5.6 Portability and deployment

| ID | Requirement |
|---|---|
| NFR-PORT-001 | The same build shall run on: cPanel Node.js App Manager (Passenger), bare Node.js + systemd, Docker, Docker Compose and Kubernetes (R4). |
| NFR-PORT-002 | No hardcoded paths. All writable paths (data, plugins, temp, backups) are configurable and default relative to the app root or OS-appropriate locations. |
| NFR-PORT-003 | The server shall listen on `PORT` (and optionally `HOST`), run in single-process mode, and need no process manager. Passenger restart (`tmp/restart.txt`) shall be supported. |
| NFR-PORT-004 | Native-compiled dependencies shall be avoided where a pure-JS alternative of adequate quality exists. Prebuilt binaries are required otherwise, so installation works on shared hosting without build tools. |
| NFR-PORT-005 | The installation shall work on x86_64 and arm64. |
| NFR-PORT-006 | Optional infrastructure (Redis, TimescaleDB, PostGIS, S3) shall be **auto-detected** and used when present, without code or build changes. |

### 5.7 Usability and internationalization

| ID | Requirement |
|---|---|
| NFR-USE-001 | An operator familiar with GPON shall complete "add OLT → discover → authorize first ONU" in ≤ 10 minutes without documentation (usability test). |
| NFR-USE-002 | Error messages shall be actionable (what failed, why, what to do). Device errors include the device response excerpt. |
| NFR-I18N-001 | All UI text externalized. Dates, numbers and units localized. Timezone per user/tenant. Storage and API in UTC. |

### 5.8 Observability

| ID | Requirement |
|---|---|
| NFR-OBS-001 | Structured JSON logs (pino) with levels, request/job/correlation IDs, tenant ID, and redaction. Log destination configurable (stdout, file with rotation, syslog). |
| NFR-OBS-002 | OpenTelemetry tracing across API → queue → worker → driver → device call (opt-in exporter). |
| NFR-OBS-003 | Prometheus metrics: HTTP latency/errors, queue depth/lag, job outcomes, poll duration/success per OLT, driver errors, webhook backlog/failures, WebSocket clients, DB pool. |

### 5.9 Data retention and privacy

| ID | Requirement |
|---|---|
| NFR-DATA-001 | Retention per data class shall be configurable, with the defaults in §6.2. Purging is automatic. |
| NFR-DATA-002 | Personal data (subscriber name, address, phone; user accounts) is minimal by design. FiberCore stores an external reference and optional address/location. Data export and erasure for a given external reference shall be supported (GDPR/Kenya DPA/LGPD-style requests). |
| NFR-DATA-003 | Data at rest: secrets encrypted at the application level (NFR-SEC-002). Disk/database encryption at rest is recommended and documented. |

---

## 6. Data requirements

### 6.1 Main entities (logical)

Phase 3 turns this into the physical schema.

| Context | Entities |
|---|---|
| Identity | Tenant, User, Role, Permission, RoleAssignment(scope), ApiKey, OAuthClient, Session, MfaFactor |
| Audit | AuditEntry, SecurityEvent |
| Inventory | Region, Site, Olt, Chassis, Slot, Board, PonPort, UplinkPort, SfpModule, CredentialSet, OnuModel, Onu, OnuStateHistory, Asset, AssetEvent, Warehouse, StockItem, Technician, CustomFieldDefinition |
| ODN | OdnNode (abstract), Splitter, SplitterPort, Odf, OdfPort, Closure, FiberCable, FiberSegment, Fiber, Splice, DropLink, Geometry |
| Service catalogue | Vlan, BandwidthProfile, ServiceTemplate(+versions), VendorProfile, ProfileMapping, AcsPreset |
| Provisioning | OnuService, ServicePort, ProvisioningIntent, Plan, PlanStep, ExpectedOnu (pre-registration), AutoAuthRule, DriftReport |
| Drivers / collectors | DriverInstallation, Collector, CollectorAssignment |
| Telemetry | MetricSample (partitioned, per family: onu_optical, onu_traffic, pon_port, olt_health, uplink), MetricRollupHourly, MetricRollupDaily, Threshold, PollSchedule |
| Faults | Event (partitioned), Alarm, AlarmTransition, Incident, IncidentMember, CorrelationRule, MaintenanceWindow |
| Config | ConfigSnapshot, ConfigDiff |
| Integration | OutboxEvent, WebhookEndpoint, WebhookDelivery (partitioned), AcsDeviceLink |
| Notifications | NotificationChannel, NotificationRule, NotificationLog |
| Jobs | Job, JobStep |
| Reports | ReportDefinition, ReportRun |

### 6.2 Default retention

| Data | Default | Configurable range |
|---|---|---|
| Raw telemetry | per retention profile (D19), 2–7 days | 1–90 days |
| Hourly rollups | per retention profile (D19), 90 days – 13 months | 1–60 months |
| Daily rollups | 5 years | 1 year – unlimited |
| Raw events | 90 days | 7 days – 2 years |
| Alarms / incidents | 400 days | 90 days – unlimited |
| ONU state history | 400 days | 90 days – unlimited |
| Audit log | 400 days | 1 year – unlimited (archive before purge) |
| Jobs | 90 days | 7 days – 2 years |
| Webhook deliveries | 30 days | 7–180 days |
| Config backups | 90 versions per OLT | count and/or age |

### 6.3 Data volume estimates (100k ONUs, defaults)

| Data | Rows/day | Steady-state rows |
|---|---|---|
| ONU optical (15 min) | 9.6 M | ~67 M raw (7 d) |
| ONU traffic (5 min) | 28.8 M | ~200 M raw (7 d) |
| Hourly rollups (optical + traffic) | 4.8 M | ~1.9 B (13 mo), so compression or TimescaleDB is recommended at this tier |
| Events | 0.1–2 M | ≤ 180 M (90 d) |

These volumes justify partitioning (D3). The Phase 3 design will confirm the storage figures.

---

## 7. Key use cases

### UC-01 — Authorize a newly discovered ONU (operator)

**Actors:** Provisioning agent. **Preconditions:** the OLT is managed and the ONU is connected but unauthorized.

1. The system detects the unauthorized ONU (FR-DSC-001) and shows it in the discovery list, emitting `onu.discovered`.
2. The agent selects it, picks a service template, and enters a description and external reference.
3. *(Optional)* The agent previews the plan (dry-run).
4. The agent confirms. The system creates a provisioning job (202) and streams progress.
5. The driver applies the plan steps in order (with per-OLT write lock), then verifies.
6. The ONU comes online. The system records state, emits `onu.provisioned` and `onu.online`, and the audit log captures every command.

**Alternate flows:**
- 5a. A step fails: compensating steps run in reverse, the job ends `rolled_back`, and the error shows the failed step and device output.
- 6a. Verification fails (for example the ONU doesn't come up within timeout): the job ends `succeeded_with_warnings` and an alarm is raised.

**Postconditions:** the ONU is provisioned, or the device is unchanged and a full error trail exists.

### UC-02 — Billing system suspends a non-paying customer (integration)

1. Billing calls `POST /api/v1/onus/{id}/suspend` (or looks up by `external_ref`), with an API key and Idempotency-Key.
2. The system applies the tenant's suspend policy (FR-PRV-008) as a job and returns 202.
3. When finished, the system emits `onu.suspended` to the billing webhook, signed. Billing marks the subscription suspended.
4. A retry with the same Idempotency-Key returns the same job, with no duplicate action.

### UC-03 — Fibre cut on a distribution cable (automatic)

1. 24 ONUs under splitter SP-17 (1:32, 26 active) report LOSi within 40 s. The other ONUs on the same PON stay online.
2. The correlator (FR-FLT-006) finds that 24/26 (92 %) of SP-17's descendants failed with optical-path causes (no dying gasp), above the threshold.
3. The system creates one incident: "Probable fibre fault upstream of SP-17 (between SP-L1-04 port 3 and SP-17)", confidence 0.9, with a map location and 24 affected external references. The 24 ONU alarms are attached and suppressed.
4. The system notifies the NOC and the field team once, and emits `incident.created`. Billing/CRM uses the affected external references to inform customers.
5. After repair, 23 ONUs return. The incident clears (≥ 90 %). One ONU still down stays as an individual alarm.

**Variant:** if the 24 ONUs had sent **dying gasp**, the system creates a "probable power outage in area" incident instead of a fibre fault.

### UC-04 — Brownfield onboarding of an existing OLT

1. The engineer adds the OLT, tests the connection, and the driver is auto-selected.
2. The system syncs inventory and vendor profiles, then imports existing ONUs (FR-PRV-012), mapping them to templates where possible.
3. The engineer reviews the unmapped ONUs and assigns templates or leaves them as "custom". Telemetry starts.

### UC-05 — Scheduled configuration backup detects an unexpected change

1. The nightly backup differs from the previous version.
2. The system stores a new version and emits `configuration.changed` with a diff summary.
3. The engineer opens the diff, sees a change made directly on the CLI outside FiberCore, and either adopts it or restores the previous version (FR-CFG-004).

### UC-06 — Zero-touch provisioning from CRM

1. The CRM pre-registers an expected ONU: `POST /api/v1/expected-onus` {sn, template, external_ref, site}.
2. The technician installs and connects the ONU anywhere within the allowed scope.
3. The system discovers it, matches it, provisions it automatically (FR-DSC-005), and emits `onu.provisioned`. The CRM closes the installation work order.

### UC-07 — Small ISP on cPanel

1. The admin uploads the release, creates a Node.js app in cPanel (startup `server.js`) and a PostgreSQL database, and sets the env vars.
2. On first start, the system runs migrations and opens the setup wizard. It detects no Redis and selects the PostgreSQL queue.
3. The admin adds 3 OLTs. Polling runs in-process. A cron keepalive URL is configured as documented (D4).

---

## 8. Verification and acceptance

### 8.1 Verification approach

| Level | Method | Tooling (indicative) |
|---|---|---|
| Unit | Domain/application logic, parsers, plan builders | Vitest |
| Driver conformance | Every driver against recorded fixtures and the simulator | Driver SDK test harness |
| Integration | Repositories, queue adapters, outbox, RLS with real PostgreSQL/Redis | Vitest + Testcontainers |
| API contract | All endpoints against the OpenAPI schema; permission and tenant-isolation matrices | Schema-driven tests |
| End-to-end | Core UI workflows (UC-01, 03, 04) against simulated OLTs | Playwright |
| Performance | NFR-PERF/SCAL targets with simulated fleets (500 OLTs / 100k ONUs) | k6 + simulator |
| Security | SAST, dependency scan, DAST on staging, secret-redaction tests | CI pipeline |
| Hardware validation | Each driver release against real OLTs (lab or partner) | Manual + recorded fixtures |
| Deployment | Install on each target (cPanel, Ubuntu/Debian/Rocky/Alma systemd, Docker Compose) | Scripted smoke tests |

### 8.2 MVP acceptance criteria

The MVP is accepted when all of the following hold:

1. Every **M**-priority requirement tagged **MVP** passes its verification method.
2. UC-01, UC-02, UC-04, UC-05 and UC-07 can be demonstrated end-to-end against the simulator. UC-01 and UC-02 are also demonstrated against at least one real Huawei, ZTE and VSOL OLT.
3. PON-level correlation (FR-FLT-007) is demonstrated with a simulated PON outage producing exactly one incident.
4. The web UI uses no non-public endpoint (verified by API-gateway logs during an E2E run).
5. A performance test shows NFR-PERF-001/003 met with 100 simulated OLTs / 25k ONUs on the single-VPS tier.
6. Cross-tenant access tests pass for all endpoints. No secret leaks are found in the logs of a full E2E run.
7. Installation documentation has been verified on cPanel, Ubuntu 24.04 (systemd) and Docker Compose.

---

## 9. Out of scope

FiberCore does **not** provide, now or planned:
- Billing, invoicing, payments, customer self-care portals, CRM, ERP or accounting.
- RADIUS/AAA, IP address management (IPAM) or DHCP servers. Integration with external RADIUS/IPAM by reference may be added later.
- Management of non-PON access technologies (DSL, fixed wireless, DOCSIS), other than as generic SNMP devices in the future.
- OTDR hardware control (an import of OTDR trace results may be considered in R4+).
- Router/switch configuration management beyond OLT uplinks (use dedicated tools; integration through API).

---

## 10. Appendices

### Appendix A — Canonical event types (initial)

| Type | Severity (default) | Source |
|---|---|---|
| `onu.status.online` | info | trap/poll |
| `onu.status.offline` | minor | trap/poll |
| `onu.los` | major | trap/poll |
| `onu.lofi` | major | trap/poll |
| `onu.dying_gasp` | warning | trap/poll |
| `onu.signal.low` / `onu.signal.critical` / `onu.signal.overload` | warning / major / minor | threshold |
| `onu.discovered` | info | trap/poll |
| `onu.rogue` | critical | trap |
| `onu.flapping` | minor | engine |
| `pon.los` | critical | trap/poll |
| `pon.utilization.high` | warning | threshold |
| `pon.sfp.fault` | major | trap/poll |
| `olt.unreachable` / `olt.reachable` | critical / info | poller |
| `olt.cpu.high` / `olt.memory.high` / `olt.temperature.high` | warning/major | threshold |
| `olt.board.fault` / `olt.board.removed` / `olt.board.inserted` | major / major / info | trap/sync |
| `olt.power.fault` / `olt.fan.fault` | critical / major | trap/poll |
| `uplink.down` / `uplink.up` | critical / info | trap/poll |
| `olt.config.changed` | info | backup diff / syslog |
| `collector.disconnected` / `collector.connected` | major / info | core |

### Appendix B — Webhook event catalogue (initial)

**Required by the brief:** `onu.online`, `onu.offline`, `onu.deleted`, `onu.provisioned`, `onu.rebooted`, `onu.signal.warning`, `onu.signal.critical`, `olt.online`, `olt.offline`, `configuration.changed`, `alarm.created`, `alarm.cleared`.

**Additional:** `onu.discovered`, `onu.updated`, `onu.suspended`, `onu.resumed`, `onu.service.changed`, `onu.moved`, `onu.factory_reset`, `onu.drift.detected`, `alarm.acknowledged`, `incident.created`, `incident.updated`, `incident.cleared`, `job.succeeded`, `job.failed`, `olt.created`, `olt.deleted`, `collector.offline`, `collector.online`.

### Appendix C — Built-in roles (initial)

| Role | Summary |
|---|---|
| `platform_admin` | Everything, all tenants (system scope) |
| `tenant_admin` | Everything within the tenant |
| `network_engineer` | OLTs, profiles, templates, config, ODN; ONU lifecycle |
| `noc_operator` | Read all; alarms/incidents actions; diagnostics; ONU reboot |
| `provisioning_agent` | ONU discover/authorize/lifecycle; read inventory |
| `field_technician` | ONU read/authorize within scope; ODN edit; technician view |
| `planner` | ODN/GIS edit; reports |
| `auditor` | Read-only + audit log |
| `reseller` | ONU lifecycle within delegated resources |
| `integration` | Template for API keys: ONU lifecycle + read + webhooks |

### Appendix D — Requirements traceability (goals → requirements)

| Goal | Main requirements |
|---|---|
| G1 Multi-vendor | FR-DRV-001…013, FR-PRV-014, FR-SVC-002/004, §3.6.1 |
| G2 Fast provisioning | FR-DSC-001…005, FR-PRV-001…006, FR-UI-006, NFR-PERF-005 |
| G3 Fault localization | FR-FLT-005…008, FR-FLT-013, FR-ODN-001…010 |
| G4 Integration | FR-API-*, FR-WHK-*, FR-RT-*, FR-DSC-005, FR-PRV-008 |
| G5 Deploy anywhere | CON-05…07, NFR-PORT-*, FR-COL-*, FR-SYS-001/002 |
| G6 Scale | NFR-SCAL-*, NFR-PERF-*, FR-TEL-006/011/012 |
| G7 Security / tenancy | FR-IAM-*, FR-TEN-*, FR-AUD-*, NFR-SEC-* |

### Appendix E — Requirement counts

| Area | Count |
|---|---|
| Functional requirements (FR-*) | 197 |
| Non-functional requirements (NFR-*) | 53 |
| Constraints | 10 |

The counts will be maintained in the requirements register as the SRS evolves.

---

*When this SRS is approved, Phase 3 (Database Design) will produce the physical PostgreSQL schema, partitioning/retention design, ER diagrams and the Prisma/SQL migration strategy.*
