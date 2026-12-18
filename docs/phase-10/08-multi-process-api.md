# FiberCore OSS — Phase 10 step 8: several API processes on one port

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-008 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Approved 2026-12-18** (D171–D176) |
| Date      | 2026-12-17 |
| Inputs    | NFR-PERF-002; D170 (one API process is bound by one core) |
| Artifacts | [`server/src/platform/cluster.ts`](../../server/src/platform/cluster.ts), migration [`320_live_state_versions.sql`](../../server/migrations/320_live_state_versions.sql), [`server/test/cluster.test.ts`](../../server/test/cluster.test.ts), [`server/test/versions.test.ts`](../../server/test/versions.test.ts), the release check in [`server/verify/e2e.mjs`](../../server/verify/e2e.mjs), the run report [`load-test/g6-multi-process.md`](load-test/g6-multi-process.md) |

---

## 1. Why this step

[FC-P10-007](07-read-throughput.md) left one Node.js process serving about 710 mixed reads a second, limited by the one core its JavaScript runs on. Until now, using more cores meant several processes on different ports behind a load balancer with sticky sessions. This step makes it one setting: `FC_API_PROCESSES=N` (or `auto`, one per core).

## 2. Design

`node server.js` with `FC_API_PROCESSES` above 1 becomes a **supervisor** ([`cluster.ts`](../../server/src/platform/cluster.ts)). It does no API or job work itself (D171). It:

1. applies the migrations once;
2. forks N **API processes** (`FC_ROLE=api`) that share the listening port: `node:cluster` hands each new connection to the next process in turn;
3. forks one **jobs process** with the remaining roles (worker, poller, scheduler), which does not listen. With `FC_ROLE=api` there is none;
4. restarts a process that dies: at once the first time, then with a growing pause (up to 30 s) while it keeps dying within a minute;
5. on SIGTERM, passes it to every process and exits when they have drained; if a process exits 78 (a configuration error), it stops them all and exits 78, so systemd does not restart in a loop.

Three things that one process did alone need the supervisor when there are several.

### 2.1 Long-polling reaches the process holding the session (D172)

A Socket.IO client that cannot use WebSocket falls back to long-polling: a series of HTTP requests that must all reach the process holding its session. A reverse proxy may send them over any of its connections, and balancing by connection cannot promise that.

- Each API process starts its session ids with its own number (`2.Xk…`).
- Each API process also listens on its own loopback port, and the supervisor tells every process all the ports.
- A long-polling request or a WebSocket upgrade for another process's session is passed to that process's loopback port.

Only those requests take the extra hop: WebSocket traffic after the upgrade and every other request are served where they land. **No sticky sessions are needed in front of it.** If the owning process has just died, the request is served locally and Socket.IO answers "session unknown", so the client reconnects, as it does after any restart.

### 2.2 The login limit counts for the whole set (D173)

The supervisor keeps the login and token-refresh limits, so N processes do not allow N times `FC_LOGIN_RATE_PER_MINUTE`. A process asks it on each counted request (a message over the cluster channel, well under a millisecond). If the supervisor does not answer within a second, the process counts on its own rather than failing the sign-in.

### 2.3 Metrics for the whole set (D174)

`/metrics` lands on any API process, which asks the supervisor. The supervisor collects every process's figures (up to 2 s) and returns them merged:

- one `# TYPE` line per metric;
- each sample with a `process` label (`api:0`, `api:1`, …, `jobs`, `supervisor`);
- plus `fc_cluster_processes` and `fc_cluster_restarts_total`.

`/health/live` and `/health/ready` answer for the process they reach, which is what a load balancer or Kubernetes probe needs.

### 2.4 Database connections (D175)

Each process has its own pool. The first full-size run, with 2 API processes and the jobs process each opening up to 40 connections, went over PostgreSQL's default `max_connections` of 100. The run's own measurement then failed, and the server logged 307 refused connections during the burst.

Now the API processes **split `DATABASE_POOL_MAX`**: each gets `ceil(max / N)`, at least 4. The jobs process keeps the whole of it for its concurrent jobs. N API processes thus hold about the connections one did. For the large tier with 4 API processes: 4 × 10 + 40, plus one event listener per API process and the scheduler's lock: about 85.

### 2.5 Where it does not apply

- **cPanel (Passenger)** starts and balances the app's processes itself, so `FC_API_PROCESSES` is ignored there, with a warning in the log. One process serves about 700 mixed reads a second, far more than a network hosted on cPanel needs.
- **Containers with a CPU limit:** `auto` counts the cores the process may run on, not the container's CPU quota, so set a number there. On Kubernetes, more replicas remain the way to grow past one node. Each replica can run several API processes.
- **CLI commands** (`migrate`, `simulate-olt`, …) never fork.

### 2.6 Found by the browser checks: live state changed the version (D176)

The browser check that saves an OLT's driver settings failed now and then with 412 "Someone else changed this". It had also failed once in step 7 and passed when run again.

**The cause.** The update trigger raised an OLT's `version` on every change, and `version` is the If-Match token (P4 §8). Every status poll writes `last_seen_at`, so an edit form open across a poll (every 120 s) was refused. An ONU edit failed the same way whenever the ONU changed state.

**The fix.** Migration 320 changes the trigger on `inv.olt` and `inv.onu`: the version and `updated_at` change only when a column other than the live-state columns changes.

- OLT live state: reachability, when it changed, last seen, last inventory sync, last backup.
- ONU live state: operating state, when it changed, last down cause, last online, last offline.

An update that changes nothing else, such as a poll, or a sync that finds the same model and firmware, leaves both as they were. Nothing in the API serves conditional GETs, so a version that stays still while live state moves hides nothing from a client.

## 3. How it was verified

- **Release check** (`verify.sh`, now 15 checks): one port with `FC_API_PROCESSES=3`.
  - Fresh connections reach all three API processes.
  - Six long-polling clients, each request on a new connection, get sessions held by all three processes, and every client receives the job event.
  - The job runs in the jobs process.
  - With a limit of 5, the sixth sign-in attempt is refused whichever process takes it.
  - `/metrics` has one `TYPE` line per metric and samples from all five processes.
  - SIGTERM exits 0.
- **Crash:** a killed API process was restarted at once. `fc_cluster_restarts_total` showed 1, and readiness answered 200 throughout.
- **Versions:** a test writes what polls write and what edits write, and checks that only the edits change the version. The browser check that failed passed after the fix (§2.6).
- **Unit tests:** merging metrics, the pool split, and the limiter (shared, and falling back to local when the supervisor does not answer). The config test covers `FC_API_PROCESSES` (1, a number, `auto`, out of range).
- **Full size** ([report](load-test/g6-multi-process.md)): `FC_ROLE=all` with `FC_API_PROCESSES=2`, 500 simulated OLTs and 100,005 ONUs with `--chaos`, on the same 4 vCPU host.
  - Onboarded in 92 s.
  - Warm-up 80 s.
  - **All 500 OLTs polled in the soak**, with the longest gap between status polls 129.9 s (target 150 s).
  - Reads p95 49 ms and p99 74 ms at 8 readers while polling.
  - No database errors.
  - This run came before migration 320 (§2.6), which changes only when the version moves. The test suites, the release check and the browser checks ran after it.

## 4. Results

Mixed reads, the API alone (`FC_ROLE=api`) on the 100,005-ONU database, 64 clients, the same 4 vCPU host. PostgreSQL and the load generator run on the same 4 cores. Core figures are averages over 10 s.

| `FC_API_PROCESSES` | Mixed reads | API processes | PostgreSQL | Whole host |
|---|---|---|---|---|
| 1 | 747 req/s | 0.84 cores | 1.30 | 2.49 of 4 |
| 2 | 990 req/s | 1.19 | 1.78 | 3.31 |
| 3 | **1,119 req/s** | 1.38 | 2.01 | 3.73 |
| 4 | **1,248 req/s** | 1.49 | 2.16 | 3.97 |

**NFR-PERF-002 (≥ 1,000 mixed reads a second per API instance) is met**: one instance with 3 API processes passes it. This is on a host that also runs PostgreSQL and the load generator, which the SRS reference does not ask for. At 4 processes the host's 4 cores are full. With PostgreSQL on its own node, as in the SRS, the API processes would have most of the 4 cores.

## 5. Decisions

| # | Decision |
|---|---|
| D171 | `FC_API_PROCESSES` (default 1; a number or `auto`) makes `node server.js` a supervisor: it migrates once, runs N API processes on the one port and one process with the other roles, restarts a process that dies, and stops all of them on SIGTERM (exit 78 if a process reports a configuration error). Ignored under Passenger and for CLI commands. |
| D172 | Socket.IO session ids start with the API process's number; a long-polling request or upgrade for another process's session is passed to that process's loopback port, so no sticky sessions are needed in front of one instance. |
| D173 | The supervisor keeps the login and refresh limits for all processes; a process counts on its own if the supervisor does not answer within 1 s. |
| D174 | `/metrics` answers for every process: one TYPE line per metric, samples labelled `process`, plus `fc_cluster_processes` and `fc_cluster_restarts_total`. Health endpoints answer for the process reached. |
| D175 | The API processes split `DATABASE_POOL_MAX` (`ceil(max / N)`, at least 4 each); the jobs process keeps it whole. |
| D176 | An OLT's or ONU's `version` and `updated_at` change only when a column other than its live state changes (migration 320), so polls and state changes never make an edit fail with 412. |
