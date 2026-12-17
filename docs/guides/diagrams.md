# FiberCore OSS — Architecture Diagrams

| Field | Value |
|---|---|
| Document | FC-GUIDE-DIA |
| Applies to | 0.9.0-dev |
| Purpose | The component, entity-relationship and sequence diagrams in one place. They render on GitHub (Mermaid) |
| Detailed sources | System context and modules: [FC-P1-001 §8](../phase-1/01-market-research-and-architecture.md); full schema: [FC-P3-001](../phase-3/01-database-design.md) and [`server/migrations/`](../../server/migrations/); driver flow: [FC-P5-001 §3, §7](../phase-5/01-driver-design.md); deployment topology: [FC-P7-001 §3](../phase-7/01-deployment-design.md) |

---

## 1. Component diagram

```mermaid
flowchart LR
  subgraph Clients
    UI[Web UI<br/>React SPA, PWA]
    EXT[Billing / CRM / NOC tools<br/>API keys, SDK]
  end
  subgraph Core["server.js (FC_ROLE)"]
    API[api<br/>Fastify /api/v1, Swagger UI,<br/>Socket.IO realtime]
    WRK[worker<br/>jobs, PlanExecutor,<br/>webhook delivery]
    POL[poller<br/>SNMP/CLI telemetry,<br/>trap receiver]
    SCH[scheduler<br/>leader: retention, backups,<br/>scheduled syncs]
    subgraph Modules
      IAM[iam] --- AUD[audit] --- INV[inventory + stock] --- JOB[jobs]
      DRV[drivers] --- PRV[provisioning] --- FLT[faults] --- TEL[telemetry]
      CFG[config] --- WHK[webhooks] --- ODN[odn + plant] --- RPT[reports/search] --- COLm[collector]
    end
  end
  DB[(PostgreSQL 15+<br/>RLS, partitions,<br/>outbox, leases)]
  COL[Remote collector<br/>FC_ROLE=collector]
  OLT[[OLTs<br/>SSH / Telnet / SNMP]]
  RCV[Webhook receivers]

  UI -- HTTPS / WebSocket --> API
  EXT -- HTTPS --> API
  API --> DB
  WRK --> DB
  POL --> DB
  SCH --> DB
  WRK -- driver plans --> OLT
  POL -- polls --> OLT
  OLT -- traps --> POL
  OLT -- traps --> COL
  COL -- HTTPS outbound --> API
  WRK -- signed CloudEvents --> RCV
```

Every box inside *Core* is the same `server.js`; `FC_ROLE=all` runs them in one process. Processes coordinate only through PostgreSQL: job and poll **leases**, an **advisory-lock leader** for the scheduler, and the **outbox** for events.

## 2. Module dependencies

```mermaid
flowchart BT
  audit --> iam
  inventory --> audit
  jobs --> inventory
  drivers --> jobs
  provisioning --> drivers
  faults --> inventory
  telemetry --> drivers
  telemetry --> faults
  config --> drivers
  webhooks --> inventory
  odn --> inventory
  reports --> inventory
  collector --> faults
```

Arrows point from a module to the modules it imports (the direct ones; all also use `iam`, and most use `audit`). `apidocs` imports none. All modules use `platform/` (config, db, crypto, jobs, leases, leader, outbox, realtime).

Modules are registered in dependency order (`server/src/modules/index.ts`); a module uses another only through its `index.ts` exports.

## 3. Entity-relationship diagram (core entities)

The schema has 100+ tables in schemas `iam`, `audit`, `inv`, `odn`, `svc`, `prov`, `tel`, `flt`, `cfg`, `intg`, `ntf`, `rpt` and `ops`. Every tenant-owned table carries `tenant_id` with forced row-level security. This diagram shows the entities the business revolves around.

```mermaid
erDiagram
  TENANT ||--o{ USER : has
  TENANT ||--o{ SITE : has
  USER ||--o{ ROLE_ASSIGNMENT : holds
  ROLE ||--o{ ROLE_ASSIGNMENT : "granted by"
  TENANT ||--o{ API_KEY : issues

  SITE ||--o{ OLT : hosts
  OLT ||--o{ OLT_BOARD : contains
  OLT ||--o{ OLT_PORT : "PON / uplink"
  OLT_PORT ||--o| SFP_MODULE : "fitted with"
  OLT_PORT ||--o{ ONU : serves
  ONU_MODEL ||--o{ ONU : types
  SERVICE_TEMPLATE ||--o{ SERVICE_TEMPLATE_VERSION : versions
  SERVICE_TEMPLATE_VERSION ||--o{ ONU : "provisioned with"
  ONU ||--o{ ONU_STATE_HISTORY : records

  ODN_NODE ||--o{ ODN_TREE_NODE : "places splitters/ONUs"
  OLT_PORT ||--o{ ODN_TREE_NODE : "tree root"
  ODN_NODE ||--o{ CABLE : "a / b end"
  CABLE ||--o{ FIBER : contains
  ODN_NODE ||--o{ ODF_PORT : "panel ports"
  FIBER ||--o| ODF_PORT : "patched to"
  FIBER ||--o{ SPLICE : "a / b side"
  ODN_NODE ||--o{ SPLICE : "closure"

  WAREHOUSE ||--o{ STOCK_ITEM : stores
  TECHNICIAN ||--o{ STOCK_ITEM : carries
  STOCK_ITEM ||--o{ STOCK_MOVEMENT : "history (immutable)"
  STOCK_ITEM |o--o| ONU : "installed as"

  OLT ||--o{ JOB : "device work"
  JOB ||--o{ JOB_STEP : steps
  OLT ||--o{ ALARM : raises
  INCIDENT ||--o{ ALARM : groups
  OLT ||--o{ CONFIG_SNAPSHOT : "config backups"
  TENANT ||--o{ AUDIT_ENTRY : "hash chain"
  TENANT ||--o{ WEBHOOK_ENDPOINT : configures
  OUTBOX_EVENT ||--o{ WEBHOOK_DELIVERY : "fans out"
  WEBHOOK_ENDPOINT ||--o{ WEBHOOK_DELIVERY : receives
```

Table names: `iam.tenant`, `iam.user`, `iam.role`, `iam.role_assignment`, `iam.api_key`, `inv.site`, `inv.olt`, `inv.olt_board`, `inv.olt_port`, `inv.sfp_module`, `inv.onu`, `inv.onu_model`, `inv.onu_state_history`, `svc.service_template(_version)`, `odn.node`, `odn.tree_node`, `odn.cable`, `odn.fiber`, `odn.odf_port`, `odn.splice`, `inv.warehouse`, `inv.technician`, `inv.stock_item`, `inv.stock_movement`, `ops.job`, `ops.job_step`, `flt.alarm`, `flt.incident`, `cfg.config_snapshot`, `audit.entry`, `intg.outbox_event`, `intg.webhook_endpoint`, `intg.webhook_delivery`. Telemetry (`tel.*`) is partitioned by time and keyed by ONU, PON port or OLT.

## 4. Sequence: authorize an ONU

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operator / API client
  participant API as api
  participant DB as PostgreSQL
  participant W as worker
  participant D as Driver (planner)
  participant OLT as OLT
  Op->>API: POST /onus (template, serial, PON) [dry_run=true: plan only]
  API->>DB: check permission + scope, resolve template, insert job (queued), audit
  API-->>Op: 202 job id (or the plan text for a preview)
  W->>DB: lease job (FOR UPDATE SKIP LOCKED)
  W->>D: planProvision(intent, ctx)
  D->>DB: ctx.allocate(onu_id, service ports)
  D-->>W: Plan (steps + compensations, expect)
  loop each step (one writer per OLT)
    W->>OLT: SafeCommand(s) over SSH
    OLT-->>W: output
    W->>DB: persist step result, device_command audit
  end
  W->>D: readOnuConfig(target)
  D->>OLT: read back
  alt matches expect
    W->>DB: ONU provisioned, link stock by serial, outbox onu.provisioned
  else a step failed or verify failed
    W->>OLT: compensations in reverse order
    W->>DB: job rolled_back, outbox onu.provisioning_failed
  end
  DB-->>Op: realtime job event / webhook
```

## 5. Sequence: event to webhook

```mermaid
sequenceDiagram
  autonumber
  participant M as Any module (same transaction as the change)
  participant DB as PostgreSQL
  participant W as worker (webhooks)
  participant R as Receiver
  M->>DB: INSERT intg.outbox_event (CloudEvent, per-subject sequence)
  W->>DB: fan out to matching endpoints (event type, OLT filter)
  loop until 2xx or 24 h
    W->>W: resolve host, SSRF check, sign t=…,v1=HMAC(secret, t.body)
    W->>R: POST application/cloudevents+json
    R-->>W: status
    W->>DB: record attempt, next try after 10 s, 30 s, 2 min, 10 min, 30 min, 1 h…
  end
  Note over W,DB: after 24 h of failures the endpoint is disabled and webhook.disabled is emitted
```

## 6. Sequence: sign-in with two-step verification

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant UI as Web UI
  participant API as api (iam)
  participant DB as PostgreSQL
  U->>UI: email + password
  UI->>API: POST /auth/login
  API->>DB: rate limit, scrypt verify, lockout counter
  API-->>UI: mfa_required + challenge
  U->>UI: 6-digit TOTP code
  UI->>API: POST /auth/mfa/verify (challenge, code)
  API->>DB: verify TOTP (sealed seed), create session, audit
  API-->>UI: access token (EdDSA JWT, 15 min) + HttpOnly refresh cookie (rotating)
  UI->>API: API calls with Bearer token, silent refresh before expiry
```

## 7. Deployment topologies

```mermaid
flowchart LR
  subgraph small["small: cPanel or 1 VPS"]
    P1[Passenger / systemd<br/>server.js FC_ROLE=all] --> PG1[(PostgreSQL)]
  end
  subgraph standard["standard: one VM / Compose"]
    PX[Caddy / nginx TLS] --> A2[server.js all ×1–2] --> PG2[(PostgreSQL)]
  end
  subgraph large["large: several VMs / Kubernetes"]
    ING[Ingress] --> AP[api ×n]
    AP --> PG3[(PostgreSQL primary + replica)]
    WK[worker ×n] --> PG3
    PO[poller ×n] --> PG3
    SC[scheduler ×2, one leader] --> PG3
  end
  COLL[collector at the ISP edge] -. HTTPS outbound .-> P1
  COLL -. HTTPS outbound .-> AP
```
