# FiberCore OSS — Phase 8, Module 1: Platform Core

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-001 |
| Phase     | 8 — Backend modules (module 1 of 8, FC-P7-001 §15) |
| Status    | **Approved 2026-12-16** (D51–D55) |
| Date      | 2026-12-16 |
| Inputs    | Database design FC-P3-001 (`ops`, `intg` schemas, RLS), API design FC-P4-001 (§2 request ids, §6 errors, §7 jobs, §10 events), driver design FC-P5-001 (D31 one writer per OLT), deployment design FC-P7-001 (D43–D50), decisions D1–D50 |
| Code      | [`server/`](../../server/): the FiberCore server package. Platform code is in [`server/src/platform/`](../../server/src/platform/); this module's migration is [`server/migrations/200_platform_core.sql`](../../server/migrations/200_platform_core.sql) |
| Next      | Module 2 — IAM (users, roles, tokens, API keys, first-run setup) |

---

## 1. Summary

The platform core is what every later module builds on. It has no screens or business features of its own. Instead it provides the shared services, so that each module (IAM, inventory, provisioning and the rest) gets them already working and tested instead of re-inventing them:

| Service | What it gives every module | File |
|---|---|---|
| **Database access with tenant isolation** | `db.tenant(id, fn)` and `db.system(fn)`. There is no way to run a query without a tenant or an explicit platform context, so a forgotten tenant filter returns nothing instead of leaking another customer's data | `db.ts` |
| **Errors** | One error format for the whole API (RFC 9457), stable error codes, and no stack traces, SQL or secrets in responses | `errors.ts` |
| **Events (outbox)** | An event is saved in the same transaction as the change it describes, so a change can never be saved without its event, or the other way round. Events then reach webhooks and live screens | `outbox.ts` |
| **Jobs** | Durable background work with retries, cancellation, crash recovery and **one job at a time per OLT** enforced by the database | `jobs.ts` |
| **Leases and fencing** | Safe "only one process does this" coordination, including protection against a stalled old leader writing late | `lease.ts` |
| **Realtime** | Live events to the browser over WebSocket or long-polling, only for the signed-in tenant and only the topics a screen asked for | `realtime.ts` |
| **Cluster membership** | Each process records its roles, version and heartbeat (for the platform status page, FR-SYS-006) | `nodes.ts` |
| **Module contract** | The single way a module plugs in: routes, job handlers, event sinks, metrics | `modules.ts` |

### 1.1 What was built and checked

| Check | Result |
|---|---|
| Type-check (strict, plus `erasableSyntaxOnly` so the code also runs with Node's built-in TypeScript support) | Clean |
| Unit and integration tests against PostgreSQL 16 as a non-superuser | **64 / 64 pass**, and the concurrency-heavy files passed 5 runs in a row |
| — tenant isolation (8 tests) | Each tenant sees only its own rows. No context means no rows, even on a reused pooled connection. Writes, updates and deletes across tenants are refused by PostgreSQL. Invalid tenant ids are rejected before SQL |
| — errors (9 tests) | Unknown routes, schema validation with JSON Pointer paths for every field, malformed JSON, wrong media type, oversized bodies, a database outage (503) and unexpected errors (500, nothing leaked). Request id round-trip and security headers |
| — outbox (8 tests) | Rollback leaves no event; sequence per subject; batches; a failing sink publishes nothing; **two dispatchers never publish an event twice** (200 events); cross-process delivery through NOTIFY; retention purge |
| — jobs (12 tests) | Result and `job.succeeded`; handlers run in the job's tenant context; priority order; **3 workers × 4 slots on 20 jobs for 2 OLTs never ran two jobs at once on one OLT, while the 2 OLTs ran in parallel**; retry with back-off; immediate failure for permanent errors; attempt limit; **crash recovery** (the job finished on another worker and the dead worker's late result was discarded); cancellation of queued and running jobs; graceful stop; tenant isolation of jobs |
| — leases (2 tests) | Acquire, renew, refuse, take over after expiry with a new token; stale tokens rejected |
| End-to-end checks on the **built single-file artefact** (3.9 MB, 82 packages, 0 native addons) | **11 / 11 pass**: the 9 Phase 7 checks (now 14 migrations), plus split api/worker processes delivering a job event to a WebSocket client in ≈ 1.2 s (mostly the 1 s worker poll, §6) and fail-closed realtime. Idle RSS 76 MiB |
| Container image and Compose stack | 252 MB; healthy; 14 migrations applied; app connected as a non-superuser; graceful stop exit 0 |

Testing found **two real problems**, both fixed:

1. **Realtime race.** A browser that subscribed straight after connecting could lose its subscription, because the server only started listening for it after a database lookup. Authorization now runs during the connection handshake, before any client message is accepted.
2. **Purge on every restart.** The outbox cleanup would run on every process start. When many processes restart at once (a cPanel restart, a rolling upgrade), they would all run it together. It now first runs 10 minutes after start.

---

## 2. Code layout

```
server/
├── migrations/             000–190: the approved Phase 3 schema (moved here, unchanged)
│                           200_platform_core.sql: this module (expand-only, D48)
├── src/
│   ├── main.ts             composition root: CLI, roles, lifecycle (from Phase 7)
│   ├── app.ts              HTTP app factory: request ids, security headers, errors, health, metrics
│   ├── platform/           this module (plus config, crypto, migrate, leader from Phase 7)
│   └── modules/
│       ├── index.ts        installed modules, in dependency order (empty until module 2)
│       └── testing.ts      test-only module, loaded only with FC_TEST_ROUTES (refused in production)
├── test/                   node:test suites; helpers/ creates and migrates the test database
├── verify/e2e.mjs          end-to-end checks on the built artefact
├── deploy/                 Dockerfile, Compose, systemd, Caddy, nginx (from Phase 7)
├── build.mjs, verify.sh
```

From now on `server/migrations/` is the source of truth. `docs/phase-3/ddl/` remains as the frozen, approved design reference. The files are byte-identical, so their checksums match (D54).

---

## 3. Database access and tenant isolation (D52)

```ts
await db.tenant(tenantId, async (tx) => {
  const onus = await tx.selectFrom('inv.onu').selectAll().execute();   // only this tenant's ONUs
  await emit(tx, { tenantId, type: 'onu.updated', ... });              // same transaction
});
```

- Each call is **one transaction** that first runs `set_config('fc.tenant_id', id, true)`, which is `SET LOCAL`. The row-level security policies from Phase 3 then filter every table. The setting ends with the transaction, so a pooled connection never carries a tenant over to the next request. This works through PgBouncer in transaction mode as well.
- `db.system(fn)` sets `fc.system = on` for platform work that spans tenants: claiming jobs, dispatching the outbox, retention. Only platform code and background roles use it. API routes always use `db.tenant`.
- **There is no third way.** A query outside both functions sees no tenant rows, because PostgreSQL fails closed. This is tested on the same pooled connection straight after a tenant transaction.
- Tenant ids are validated as UUIDs before reaching SQL. Big integers come back as strings, never as rounded JavaScript numbers.
- Every connection has a 30 s statement timeout and a 60 s idle-in-transaction timeout, so one stuck request cannot hold locks indefinitely.

---

## 4. Errors (D26, D55)

All errors are RFC 9457 problems with `type`, `title`, `status`, `code`, `detail`, `instance` and `request_id`. Validation errors list every failing field as a JSON Pointer:

```json
{ "type": "urn:fibercore:problem:validation_failed", "status": 400, "code": "validation_failed",
  "detail": "3 fields failed validation (body).", "instance": "/api/v1/things", "request_id": "req_…",
  "errors": [ { "path": "/vlan", "code": "maximum", "message": "must be <= 4094" },
              { "path": "/name", "code": "required", "message": "must have required property 'name'" },
              { "path": "/extra", "code": "additionalProperties", "message": "must NOT have additional properties" } ] }
```

- Handlers throw `new Problem('onu_busy', 'Job … is running for this ONU.', { job_id })`.
- Anything else is mapped to a problem: framework errors, database outages (503 `unavailable`), and unknown errors (500 `internal_error`, logged with the request id, with no message returned).
- The Phase 4 catalogue gains five platform codes, which are additive: `malformed_request` (400), `method_not_allowed` (405), `payload_too_large` (413), `unsupported_media_type` (415) and `internal_error` (500).

Every response carries `X-Request-Id`. A client's own id (up to 128 safe characters) is kept; otherwise one is generated as `req_…`. Every response also gets `nosniff`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`; HTTPS responses get HSTS; and API responses get `Cache-Control: no-store` (NFR-SEC-004).

---

## 5. Events: the transactional outbox (D27)

```
change + emit()  ──same transaction──▶  intg.outbox_event
                                              │ dispatcher (worker role): FOR UPDATE SKIP LOCKED, batches of 200
                                              ├─▶ sinks (webhooks, notifications: later modules), inside the same transaction
                                              ├─▶ published_at = now()
                                              └─▶ pg_notify('fc_events', ids) on commit
                                                        │
                        every api process: LISTEN ──────┘──▶ realtime gateway ──▶ browsers of that tenant
```

- `emit(tx, …)` assigns a per-subject `sequence` (`intg.next_subject_seq`) and becomes a **CloudEvent** with `source = /fibercore/<installation>/tenants/<tenant>` and `subject = onus/<id>`. The installation id comes from the new `ops.installation` row, so it survives master-key rotation.
- Sinks run inside the dispatch transaction. If a sink fails, nothing in the batch is marked published, and the batch is retried.
- Several dispatchers can run at once (one per worker process) without publishing an event twice; this is tested with 200 events and two dispatchers. Batches may complete out of global order, so receivers order by `sequence`, as Phase 4 specifies.
- Realtime delivery is best effort. A browser that reconnects re-reads through the REST API and uses `sequence` to detect gaps. Webhooks (module 8) get guaranteed, retried delivery through their own sink.
- Published events are kept for 24 h, then purged in batches. The first purge runs 10 minutes after start.

---

## 6. Jobs (D51)

`ops.job` is both the record behind `/api/v1/jobs` and **the queue itself**. Phase 3 had assumed a separate queue library; D51 replaces that, so the small tier needs nothing but PostgreSQL (D44).

| Behaviour | How |
|---|---|
| Enqueue | `enqueue(tx, …)` inside the caller's tenant transaction, together with its outbox events and the domain change. Nothing runs unless that transaction commits |
| Claim | A worker claims the next due job by priority (0 = most urgent, default 5), due time and age with `FOR UPDATE SKIP LOCKED`, and takes a **lease** (default 60 s) |
| One writer per OLT (D31) | The claim skips OLTs that already have a running job. A **unique index** (`job_one_running_per_olt`) makes the database itself refuse a second running job for the same OLT when two workers race; the loser just tries again. Tested with 3 workers and 12 slots |
| Lease renewal | Renewed every lease/3 while the handler runs. A worker that loses ownership is told to stop through the job's abort signal |
| Crash recovery | Any worker re-queues jobs whose lease expired, or fails them with a clear message once `max_attempts` (default 3) is used up |
| Fenced completion | The final write only succeeds if this worker still owns the job (`worker_node` and status `running`). A worker that comes back after its lease expired cannot overwrite the new owner's result (tested) |
| Retries | Throw `RetryableError` (or a `Problem` with `retryable: true`) for transient faults. The delay is 5 s × 2^(attempt−1), capped at 5 min. Any other error fails the job at once with the Problem in `error` |
| Cancel | `requestCancel(tx, id)`: a queued job is cancelled at once, and a running job's handler sees `ctx.signal` abort. Finished jobs return 409 `job_not_cancellable` |
| Events | `job.succeeded` / `job.failed` (cancelled jobs count as failed, with `status` in the data), written in the same transaction as the final status |
| Shutdown | Stop claiming, give running jobs the drain budget, then abandon them; their leases expire and they are retried elsewhere |
| Handler API | `ctx.job`, `ctx.tx(fn)` (tenant-scoped), `ctx.progress(pct)` (throttled to one write per second), `ctx.signal`, `ctx.log` |

Device jobs from the provisioning module will use the Phase 5 PlanExecutor inside a handler. Its per-step persistence (D31) is what makes a retried attempt resume instead of starting again.

**Known limit:** a worker in another process notices a new job on its next poll, which is 1 s by default. The end-to-end delivery measured in §9 includes this delay. A NOTIFY wake-up for jobs is a small optimisation, planned with the provisioning module, where it matters most.

---

## 7. Leases and scheduler fencing (D44)

`200_platform_core.sql` adds three SQL functions on the Phase 3 `ops.lease` table:

- `acquire_lease(resource, holder, ttl)`: acquire or renew. A new holder takes over only once the lease has expired, and **each takeover increments the fencing token**.
- `take_lease`: an unconditional takeover, used when leadership is already proven by the advisory lock.
- `fencing_valid`: checks a token inside the writer's transaction, taking a share lock so that a concurrent takeover waits.

When a process becomes scheduler leader through the advisory lock (Phase 7), it calls `take_lease('scheduler')` and keeps the new token. Scheduler writes in later modules check it, so a leader that stalled and lost its lock cannot act late. Poller shard ownership (telemetry module) uses `acquire_lease` with expiry.

---

## 8. Realtime (D53) and the module contract

**Realtime.** Clients connect to `/api/v1/realtime`, over WebSocket or long-polling.

- **Authorization happens in the handshake.** The IAM module will supply it, validating the access token. Until then, and for any client that fails authorization, the socket stays connected but receives only `fibercore.ping` with `authorized: false`, and `subscribe` answers `{ ok: false, code: 'unauthenticated' }`.
- **Subscriptions.** An authorized client subscribes with up to 50 topics: event types (`onu.*`, `job.succeeded`) or subjects (`jobs/<id>`, the Phase 4 `job.<id>` topic).
- **Delivery filter.** Events go only to sockets of the event's tenant, only if a topic matches, and only if the principal's optional `canSee` filter allows it. The IAM module uses `canSee` for per-site/OLT scoping.

**Module contract.** A module is an object with a `name` and a `register(ctx)` function. Through `ctx` it can:
- add routes under `/api/v1` (only in api processes);
- register job handlers (only in worker processes);
- add outbox sinks, a realtime authorizer and metrics.

Modules talk to each other through their exported services, events and jobs, never through each other's tables. `src/modules/index.ts` lists the installed modules in dependency order. Module 2 (IAM) is the first entry.

**Metrics added:**

| Metric | What it measures |
|---|---|
| `fc_db_pool_connections{state}` | Database pool connections by state |
| `fc_jobs_running` | Jobs running in this process |
| `fc_jobs_total{outcome}` | Jobs by outcome: claimed, succeeded, failed, retried, cancelled, recovered, claimConflicts |
| `fc_outbox_published_total` | Events published by the outbox |
| `fc_realtime_clients` | Connected realtime clients |
| `fc_realtime_events_delivered_total` | Events delivered to realtime clients |

---

## 9. Verification

```bash
cd server
npm ci --ignore-scripts --omit=optional
./verify.sh            # Node 22+, local PostgreSQL 15+; Docker optional
```

`verify.sh` runs the type-check and build, then the 64 tests as a non-superuser, then the end-to-end suite on the built single-file artefact from an empty folder, and finally the container image and Compose stack. The Phase 7 checks are kept, and two are new:

- **Split roles across processes:**
  1. one process runs only `FC_ROLE=api` and another only `FC_ROLE=worker`;
  2. a job enqueued through the api process ran in the worker process (the job result carries the worker's pid);
  3. its `job.succeeded` event came back through the outbox, NOTIFY and the api process's realtime gateway to a WebSocket client;
  4. both processes then stopped with exit 0.
- **Realtime is fail-closed:**
  - the tenant's own client received `job.succeeded`;
  - an anonymous client and a client of another tenant received only the ping;
  - the anonymous client's `subscribe` was refused.

Results are in §1.1; the full run output is included with the delivery.

---

## 10. Decisions requested

| ID | Decision | Section |
|---|---|---|
| D51 | `ops.job` is the job queue (claimed with `SKIP LOCKED`, leased, fenced completion; per-OLT exclusivity by unique index). This replaces the separate queue library assumed in P3 §8. A Redis-backed claim path may be added later behind the same `JobRunner` API if load tests require it | §6 |
| D52 | All database access goes through `db.tenant()` or `db.system()`, which set the RLS context with `SET LOCAL` per transaction. There is no context-free query API | §3 |
| D53 | Realtime authorizes in the handshake and is fail-closed; clients choose topics (event types or subjects); delivery is per tenant plus an optional per-principal `canSee` filter; delivery is best-effort with REST reconciliation by `sequence` | §8 |
| D54 | The server lives in `server/`, with `server/migrations/` as the source of truth for the schema. `docs/phase-3/ddl/` stays as the frozen, approved design reference | §2 |
| D55 | The error catalogue gains the platform codes `malformed_request`, `method_not_allowed`, `payload_too_large`, `unsupported_media_type` and `internal_error` (additive to P4 §6.1) | §4 |
