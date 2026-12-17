# FiberCore OSS — Phase 10 step 7: read throughput

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-007 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed 2026-12-17** (D167–D170) |
| Date      | 2026-12-17 |
| Inputs    | NFR-PERF-002 (not met in [FC-P10-006](06-load-test.md)); the load database from step 6 (500 OLTs, 100,005 ONUs, 4.3 million optical rows) |
| Artifacts | [`server/src/platform/prepared.ts`](../../server/src/platform/prepared.ts), [`server/src/platform/shared.ts`](../../server/src/platform/shared.ts), migration [`310_olt_counts.sql`](../../server/migrations/310_olt_counts.sql), [`server/test/readpath.test.ts`](../../server/test/readpath.test.ts) |

---

## 1. Why this step

Step 6 measured **543 mixed reads a second** on one API process, against the NFR-PERF-002 target of 1,000. This step finds where a read's time goes and removes what can be removed without changing what a caller sees.

## 2. How it was measured

- **Setup.** The same host as step 6 (4 vCPU, 16 GB, PostgreSQL 16 with default settings), the step-6 database, and one process with `FC_ROLE=api` and nothing else running. Clients run on the same host, so the server, PostgreSQL and the load generator share the 4 cores.
- **Mixed burst.** 64 clients for 20 s, rotating through the seven reads of step 6: one ONU, the ONUs of one OLT (100), ONUs in LOS (50), the first 50 ONUs, one OLT, the OLT list (100) and the alarm list (50).
- **Per endpoint.** The same 64 clients on one read for 10 s.
- **Cost per component.** CPU time per process from `/proc` while a case runs; PostgreSQL's plans with `EXPLAIN (ANALYZE, BUFFERS)` as the tenant; a CPU profile of the API process.

## 3. Findings

1. **Planning.** A short read spent more time being planned than run: about 0.6 ms planning against 0.05 ms execution for one ONU, and 2 ms against 1.4 ms for a page of ONUs. Every request planned its query again.
2. **Counting per OLT.** The OLT list showed each OLT's ONU and PON-port counts by counting rows. Row-level security has to read the tenant columns of every counted row, so a page of 100 OLTs read about 20,000 ONU rows (9 to 14 ms). With 64 clients, PostgreSQL used about 2.8 of the 4 cores for 240 requests a second.
3. **Dashboard storms.** The web UI refetches the dashboard reports within a second of every ONU, OLT and alarm event. Each report scans the tenant's ONUs (about 110 ms at 100,000 ONUs). With 64 clients, the three dashboard reports served **34 requests a second at a p95 of 3.3 s**, and an outage, when every NOC screen is open, produces the most events.
4. **The API process itself.** With these removed, the mixed burst used 2.6 of the 4 cores: 0.9 in the API process, 1.3 in PostgreSQL and 0.4 in the load generator. A Node.js process runs JavaScript on one core, so **one API process is now limited by its own core**. The profile shows where that core goes: writing responses to sockets 17%, JSON serialisation 11%, garbage collection 7%, and turning PostgreSQL rows and dates into objects 9%. None of it is avoidable work.

## 4. Changes

### 4.1 Prepared statements (D167)

The pool hands Kysely connections that send a repeated parameterised query as a **named prepared statement**, so PostgreSQL parses and plans it once per connection. After five runs it settles on a generic plan, and planning drops to almost nothing ([`prepared.ts`](../../server/src/platform/prepared.ts)).

- A query text is prepared from its **second** run, so one-off texts never use a slot. Each process prepares at most 500 texts; anything beyond that runs as before. A query without parameters (`BEGIN`, `COMMIT`) runs as plain text.
- Names are a hash of the text, so every connection uses the same name for the same text.
- **`DATABASE_PREPARE`**: on by default with a direct connection. When `DATABASE_SESSION_URL` is set, FiberCore assumes `DATABASE_URL` goes through a transaction pooler and turns it off, because PgBouncer before 1.21 sends each transaction to any server connection and a named statement would be missing there. PgBouncer 1.21 and later carry prepared statements when `max_prepared_statements` is set; then set `DATABASE_PREPARE=true`.
- `/metrics` adds `fc_db_prepared_statements` and `fc_db_parameterised_queries_total{prepared}`.

### 4.2 Per-OLT counts kept by triggers (D168)

Migration 310 adds `inv.olt_count`: one row per OLT with its live ONU and PON-port counts. Triggers on `inv.onu` and `inv.olt_port` keep it in step on insert, delete, soft delete, removal and a move to another OLT. A trigger on `inv.olt` adds the row, and the migration fills it for existing OLTs. The OLT list, `GET /olts/{id}` and the OLT-inventory report read it instead of counting.

- **Same answer as before.** An ONU and a port always belong to their OLT's tenant (composite foreign keys), so whoever may see an OLT saw all of its ONUs and ports before, and sees the same numbers now. A test changes ONUs and ports every way the product does and compares every counter with a recount.
- **No `tenant_id` and no row-level security on this table, on purpose.** A tenant that was delegated an ONU can change it without being able to see its OLT. Under a tenant policy, the trigger's update would then find no row, and the count would drift. The table holds two numbers keyed by an OLT id, it is read only through `inv.olt` (whose policy decides who sees the OLT), and nothing but the triggers writes it.
- **Writes.** A state change from the pollers does not touch the counts: the update triggers fire only when the OLT, the deleted flag or the port's kind or removal changes. Inserting ONUs costs about 27 µs more each (5,000 ONUs in 0.50 s instead of 0.37 s). That is about 3% of an import, which in step 6 took about 820 µs per ONU. Concurrent changes to ONUs of the same OLT wait for each other on its counter row until they commit. Imports and polls already run one job per OLT at a time.

### 4.3 Shared dashboard reports (D169)

The three reports the dashboard refetches (`onu-status`, `signal-levels`, `signal-histogram`) are **shared for `FC_REPORT_CACHE_SECONDS`** (default 5, 0 turns it off) between callers who would get the same rows ([`shared.ts`](../../server/src/platform/shared.ts)).

- **The key** is the report, the tenant, the caller's scope for the report's permission, and the parameters. That scope is everything about the caller that the report's conditions read. Two users with the same scope share; a user limited to other sites or OLTs, or to none, gets their own result. The output format is not in the key: JSON and CSV come from the same rows.
- **A request that arrives while the report is running waits for that run** instead of starting another, so a burst of identical requests costs one query. A failed run is not kept. The store is per process and holds at most 500 results.
- **Not shared:** lists, single resources, the alarm summary and the other reports. Those must show a change as soon as it is committed, and a stale alarm badge would be wrong. The dashboard's numbers can be up to 5 s old; the dashboard refreshes them on events and every 60 s anyway.

### 4.4 Scaling the API beyond one core (D170)

One API process uses one core for JavaScript, so read throughput on one host grows with **more API processes**, not with a bigger pool. This already works:

- Every API process listens for committed events on its own database connection, so each delivers every event to its own Socket.IO clients.
- Run several `FC_ROLE=api` processes on their own ports behind the reverse proxy, or more replicas on Docker and Kubernetes. Use sticky sessions (`ip_hash` in nginx, session affinity on an ingress), so a client that fell back to long-polling stays on one process.
- Rate limits are counted per process (P4 §9), so with N processes a client can make up to N times the configured rate.

A built-in multi-process mode (`node:cluster`, one port for several processes) would make this one setting, including on cPanel. It needs sticky routing inside the process and shared rate limits, so it is proposed as its own step, not built here.

## 5. Results

The same host, database and load as §2. The per-endpoint figures vary by about ±10% between runs; both runs are shown where there were two.

| Read (64 clients) | Step 6 | Step 7 |
|---|---|---|
| Mixed burst (the seven reads) | 543 req/s | **705–713 req/s** (+31%) |
| One ONU | 1,498 req/s | 2,264–2,852 req/s |
| OLT list, 100 per page | 233 req/s | 450–516 req/s |
| ONUs of one OLT, 100 per page | — | 351–395 req/s |
| ONUs in LOS, 50 per page | — | 627–673 req/s |
| First 50 ONUs | — | 652–694 req/s |
| One OLT | — | 2,557–2,876 req/s |
| Alarm list, 50 per page | — | 904–931 req/s |
| Dashboard reports (the three in turn) | 34 req/s, p95 3.3 s | **3,114 req/s, p95 32 ms** |

- **Prepared statements alone**, before the counts: mixed burst 583 and 599 req/s on, against 535 and 555 off (+9%).
- **With polling, at 50 OLTs.** A short harness run on a fresh database (50 OLTs, 10,005 ONUs, `--chaos`, all roles in one process) onboarded every OLT (977 ONUs/s) and polled all 50 with no failures. The soak gave a p95 of 16 ms at 8 readers, and the burst 902 req/s at 64 readers. Afterwards every OLT's counters matched a recount.

**NFR-PERF-002 per process.** One API process now serves about 710 mixed reads a second while sharing its 4-core host with PostgreSQL and the load generator, and it is limited by its own core. The SRS target is per API instance with PostgreSQL on its own node. Two API processes on such a node, as in §4.4, meet it. Measuring that needs a second machine; this host cannot.

## 6. Verification

- Server tests **171/171**: the 5 new tests are the prepared-statement rule, shared results, the shared-report key, prepared statements on a live connection, and the counters. The other packages pass too: driver SDK 37/37, drivers 21/21, SDK 6/6, web 35/35. The whole server suite runs with prepared statements on and report sharing at its default.
- Typecheck clean, 25 migrations; `verify.sh` and the browser end-to-end run are in [PROGRESS](../../PROGRESS.md).

## 7. Decisions

| # | Decision |
|---|---|
| D167 | A repeated parameterised query runs as a named prepared statement: from its second run, at most 500 per process. `DATABASE_PREPARE` defaults to on, and to off when `DATABASE_SESSION_URL` is set; with PgBouncer 1.21+ and `max_prepared_statements`, set it on. |
| D168 | Per-OLT ONU and PON-port counts live in `inv.olt_count`, kept by triggers. The table has no tenant column and no row-level security; it is read only through `inv.olt`. |
| D169 | The dashboard reports (`onu-status`, `signal-levels`, `signal-histogram`) are shared for `FC_REPORT_CACHE_SECONDS` (default 5) between callers with the same tenant, scope and parameters, with one run at a time per key. Lists, single resources and the alarm summary are never cached. |
| D170 | One API process is bound by one core. Read throughput scales with more API processes behind a load balancer with sticky sessions. A built-in multi-process mode is proposed as a separate step. |
