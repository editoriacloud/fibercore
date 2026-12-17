# FiberCore OSS — Phase 10 step 6: load test at the goal G6 size

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-006 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Approved 2026-12-17** (D160–D166) |
| Date      | 2026-12-17 |
| Inputs    | SRS goal G6, NFR-SCAL-001/004, NFR-PERF-001/002/004/006; the code at FC-P10-005 |
| Artifacts | [`server/load/run.mjs`](../../server/load/run.mjs), [`server/load/ingest.mjs`](../../server/load/ingest.mjs), `simulate-olt --olts`, migration `300_load_tuning.sql`, the run reports in [`load-test/`](load-test/) |

---

## 1. Why this step

Goal G6 says one installation manages **500 OLTs and 100,000 ONUs**. Until now that was a design claim. This step measures it with simulated OLTs and the product's own scheduler, finds what breaks first, fixes it, and measures again.

## 2. How it was measured

- **Fleet.** `simulate-olt --olts N` runs N simulated OLTs on consecutive ports in one process, with serial numbers unique across the fleet (D160). The fleet had 400 Huawei and 100 ZTE OLTs with 200 ONUs each: **500 OLTs, 100,005 ONUs**. `--chaos` changes one ONU's state on every OLT every 15 s, which is far more churn than a real network.
- **Harness.** [`server/load/run.mjs`](../../server/load/run.mjs) works against any running server. It:
  1. starts the fleets;
  2. onboards every OLT through the API (create, sync, import ONUs);
  3. waits until every OLT has had its first status poll (the warm-up);
  4. soaks for 15 minutes while the server's own scheduler polls with the product defaults (status every 120 s, optical every 900 s, discovery every 120 s) and 8 readers call the API in a loop;
  5. runs a 30 s burst with 64 readers;
  6. reports job, latency, detection, ingestion, CPU and size figures against the SRS targets.
- **Ingestion.** [`server/load/ingest.mjs`](../../server/load/ingest.mjs) writes optical readings with the poller's own statements, to measure storage capacity apart from the devices.
- **Host.** One VM with 4 vCPU and 16 GB, running PostgreSQL 16 (default settings), the server and all 500 simulated OLTs. The SRS reference for NFR-PERF-002 has PostgreSQL on a separate node, so the throughput figures here are a lower bound.

## 3. What the first runs found, and the fixes

| # | Finding | Cause | Fix |
|---|---|---|---|
| 1 | 2 of 10 syncs failed with `duplicate_identifier`; those OLTs were then never polled | Two OLTs importing the same serial at the same moment: both checked, both inserted, and the second insert aborted its whole sync | The insert decides (`ON CONFLICT DO NOTHING`); the loser skips the ONU like any known serial (D164). Test: four OLTs syncing the same ONUs at once. It fails in 2 of 3 runs without the fix; a race cannot be forced every time. It passes in every run with the fix. |
| 2 | Each CLI command took about 330 ms over SSH, against 57 ms in memory | FiberCore's SSH and Telnet sockets batched small writes (Nagle's algorithm), and the simulator sent its output in 64-character pieces, so every command waited on delayed acknowledgements | Device connections send at once (`noDelay`), as interactive protocols should. Real OLTs gain from this too. The network simulator sends whole segments (D162). |
| 3 | At 100 OLTs, polls waited 178 s in the queue | The server ran the `small` tier: 2 jobs at once, 5 connections. A tier problem, not a defect, but the number was hard-coded | `FC_WORKER_CONCURRENCY`, with tier defaults of 2 / 8 / 32 (D161) |
| 4 | Gaps between status polls of one OLT of up to 330 s (target 150 s) | The scheduler checked for due polls every 30 s, which alone used the whole 30 s allowance. On top of that, a backlog: each newly imported OLT's first poll changes all 200 ONUs at about 6 statements each | The scheduler checks every 5 s. Optical and PON-port telemetry are written set-based: 2 statements per poll instead of about 400 for optical and about 64 for PON ports (D163). The first-poll catch-up for 100,000 ONUs dropped from about 6 minutes to **110 s**. |
| 5 | The alarm list had a p95 of 671 ms with 28,000 active alarms | Row-level security reads `fc.is_system() OR tenant_id = fc.current_tenant()`. The `OR` stops the planner from using an index that starts with `tenant_id`, so the list sorted every active alarm on each request | An index in the list's own order (migration 300). The query went from 20 ms to 0.1 ms idle, and from a 671 ms p95 to 46 ms under load. Rule for future indexes: lead with the filtered or sorted columns, not `tenant_id` (D165). |
| 6 | The API had a p99 of 631 ms and 82 req/s in the burst when everything ran in one process | API requests and 32 jobs shared one pool of 40 database connections; up to 49 requests waited for a connection | At this size the API and the workers run as separate processes (`FC_ROLE=api` and `FC_ROLE=worker,scheduler`), as NFR-SCAL-004 plans for multi-node. The deployment and operations guides now say so. |

Also corrected: the operations manual said to add an `FC_ROLE=poller` process when polling falls behind. Polls are jobs: the `poller` role only receives SNMP traps. The guide now says to raise `FC_WORKER_CONCURRENCY` or add worker processes.

## 4. Results at the G6 size, after the fixes

Split roles, one host. The full reports are [g6-split-roles.md](load-test/g6-split-roles.md), [g6-polling-only.md](load-test/g6-polling-only.md) and, for comparison, [g6-before-tuning.md](load-test/g6-before-tuning.md).

| Requirement | Target | Measured | Verdict |
|---|---|---|---|
| G6, NFR-SCAL-001 | ≥ 500 OLTs, ≥ 100,000 ONUs | 500 OLTs and 100,005 ONUs onboarded in **82 s** (500 of 500 syncs succeeded, 1,220 ONUs/s). All 500 polled; 0 failed polls in 15 minutes | **Met** |
| NFR-PERF-004 | Poll-only change detected within 1 interval + 30 s (150 s) | Longest gap between two status polls of one OLT: **129 s** (p95 125 s); polling alone: 122 s | **Met** |
| NFR-PERF-001 | Reads p95 ≤ 200 ms, p99 ≤ 500 ms | **p95 60 ms, p99 83 ms** with polling running and 8 readers | **Met** |
| NFR-PERF-006 | ≥ 20,000 samples/s ingestion capacity | **77,000 optical rows/s** (time series + latest value) with 4 connections; the G6 fleet itself offers about 900 samples/s | **Met** |
| NFR-PERF-002 | ≥ 1,000 req/s mixed reads per API instance (4 vCPU, PostgreSQL on its own node) | 1,498 req/s for single-ONU reads; **543 req/s** for the mixed list and single-resource reads, API alone; 464 req/s with polling, all on one 4 vCPU host with PostgreSQL | **Not met** (single reads met) |
| NFR-PERF-009 | Search p95 ≤ 300 ms | p95 168 ms, p99 471 ms | **Met** |

What polling costs, measured with the readers off: the whole G6 fleet takes **about half a CPU core** on this host. That is 0.10 cores for FiberCore's processes, 0.34 for PostgreSQL and 0.03 for the simulators. Jobs ran with a p95 wait of 6 s; a status poll took 2.5 s (p50) and an optical poll 3.9 s. The two FiberCore processes used 248 and 261 MiB of memory. The database held 651 MB.

Where the remaining database time goes, from `pg_stat_statements` during the soak:

- Nearly 90% went to four read queries the harness called in a tight loop: the dashboard ONU status report (109 ms), search (89 ms), the alarm summary (40 ms) and the OLT list (28 ms).
- Polling statements cost fractions of a millisecond each.
- For a simple read, **planning takes about 11 times longer than execution** (0.58 ms against 0.05 ms).

## 5. Decisions for approval

| ID | Decision | Alternative | Why |
|---|---|---|---|
| D160 | The load test is part of the product: `simulate-olt --olts N` (fleet, unique serials, ports below 32768) and `server/load/run.mjs` and `ingest.mjs`, documented in the testing guide; each run writes a report against the SRS targets | A one-off script; or k6 as the SRS testing table suggested | Scale claims have to be repeatable by anyone, on their own hardware. The harness needs the product's own scheduler and the database's job and telemetry tables, which a pure HTTP tool such as k6 cannot see. k6 remains fine for HTTP-only checks. |
| D161 | `FC_WORKER_CONCURRENCY` sets how many jobs a worker runs at once; tier defaults 2 / 8 / 32 | Concurrency tied to the pool size | Device jobs wait on OLTs most of the time; a job holds a database connection only inside its transactions. |
| D162 | Device connections (SSH, Telnet) send without write batching (`noDelay`); the network simulator sends whole segments | Keep the defaults | A CLI session is many small request/answer exchanges. With batching, each can wait for a delayed acknowledgement, and the measured effect was several times slower commands. |
| D163 | Polls write telemetry set-based (one statement per table per poll, rows passed as JSON), and the poll scheduler runs every 5 s | A statement per ONU; a 30 s scheduler | A statement per ONU or port means hundreds of round trips per poll, which become the cost under load. The 5 s scheduler keeps detection inside one interval + 30 s; its query is one indexed pass over the OLTs. |
| D164 | ONU import is race-safe: the unique index decides between concurrent imports, and the loser counts the ONU as skipped | Lock the tenant's ONU table during import | Imports of different OLTs stay parallel, which onboarding 500 OLTs needs (82 s). |
| D165 | Under the row-level security policy (`is_system() OR tenant_id = …`), list indexes lead with the filtered or sorted columns, not `tenant_id`. Migration 300 adds the active-alarm list index | Change the policy to a role with BYPASSRLS for system work | The `OR` costs nothing where a query narrows by its own columns, and the index rule fixes the lists. A separate bypass role needs `CREATEROLE`, which managed and cPanel databases often refuse. |
| D166 | Recommended topology at the G6 size: API and workers in separate processes (`FC_ROLE=api`, `FC_ROLE=worker,scheduler`), `FC_TIER=large`, PostgreSQL on its own node. The tier table in the deployment guide now gives measured figures. | One process for everything | In one process, API requests wait behind job transactions for pool connections (p99 631 ms against 83 ms split). |

## 6. What is not met, and what comes next

- **NFR-PERF-002 for mixed reads** (543 req/s on one shared 4 vCPU host). Two measured causes, in order of value:
  1. Query planning costs more than execution for simple reads. Prepared statements would remove most of it. They need care with PgBouncer in transaction mode, which supports them only from version 1.21, and FiberCore supports PgBouncer today. This is the next tuning step.
  2. The dashboard report, search, alarm summary and OLT list cost 28–109 ms each at 100,000 ONUs. Caching the dashboard figures for a few seconds and slimming the OLT list would cut most of it.

  Running PostgreSQL on its own node, as the reference setup assumes, has not been measured here.
- **Real devices.** Simulators answer in milliseconds. A real OLT takes seconds per command, so jobs take longer and more of them run at once. `FC_WORKER_CONCURRENCY` covers that without more CPU, because the jobs are waiting. Measure on the first real deployment, from the Jobs page and `fc_jobs_running`.
- **Trap path (NFR-PERF-003)** was not part of this test: the simulators send no traps.
- **Container image** and Kubernetes were not run in this environment (no Docker).

## 7. How to run it

```bash
# a server set up with its first administrator, FC_DEVICE_HOST_ALLOW=127.0.0.1, FC_TIER=large;
# at this size API and workers as separate processes
FC_ROLE=worker,scheduler PORT=3101 node server/dist/server.js &
FC_ROLE=api PORT=3100 node server/dist/server.js &
node server/load/run.mjs --url http://127.0.0.1:3100 --email admin@example.net --password '…' \
  --database-url "$DATABASE_URL" --huawei 400 --zte 100 --onus 200 --chaos \
  --metrics-urls http://127.0.0.1:3100/metrics,http://127.0.0.1:3101/metrics --server-pids <api pid>,<worker pid> --out load-report
node server/load/ingest.mjs --database-url "$DATABASE_URL" --seconds 30 --connections 4
```

`--help` lists every option. Use a database made for the test: the harness creates 500 OLTs.
