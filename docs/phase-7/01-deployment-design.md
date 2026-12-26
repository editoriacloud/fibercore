# FiberCore OSS — Phase 7: Deployment Design

| Field     | Value |
|-----------|-------|
| Document  | FC-P7-001 |
| Phase     | 7 — Deployment design |
| Status    | **Approved 2026-12-16** (D43–D50) |
| Date      | 2026-12-12 |
| Inputs    | SRS FC-P2-001 v1.2 (G5, FR-SYS-*, NFR-AVL-*, NFR-SEC-*, NFR-OBS-*, NFR-PORT-001, NFR-SCAL-004, NFR-REL-005, UC-07), database design FC-P3-001, API design FC-P4-001, driver design FC-P5-001, UI design FC-P6-001, decisions D1–D42 |
| Artifacts | [`server/`](../../server/): working deployment skeleton. It builds the single-file artefact and includes config loader, migration runner, leader election, envelope encryption, health and metrics, graceful shutdown, Socket.IO, and a CLI. [`server/deploy/`](../../server/deploy/): Dockerfile, Compose, systemd unit, Caddy and nginx configs, env catalogue. [`server/verify.sh`](../../server/verify.sh): the checks in §16 |
| Next      | Phase 8 — Backend modules, one at a time |

---

## 1. Summary

The brief asks for one product that runs on shared cPanel hosting, a plain Linux VM, Docker and, later, Kubernetes. Most Node.js products reach that with a different install recipe per target. Those recipes drift, and the cheapest target (cPanel) is usually the one that breaks. FiberCore takes the opposite approach: **one artefact, one process model, one configuration method, everywhere.**

| Problem on the cheap targets | Answer |
|---|---|
| cPanel hosts often have no compiler, a different glibc, limited RAM for `npm install`, and a "Run NPM Install" button that fails on native modules | **No install step at all.** The release is a 632 KB tarball: one bundled `server.js` with every dependency inside, plus migrations. It contains no native addons, so it runs on any CPU and OS that has Node.js 22+ (D43) |
| Passenger may start several processes, kill idle ones, and restart at will | Nothing assumes a single process. Migrations and the scheduler coordinate through **PostgreSQL advisory locks**, so 1 or 20 processes behave the same (D44). Jobs are leased in the database, so a killed process loses nothing (§6) |
| No root, no systemd, no Docker, no Redis on shared hosting | Redis is optional. PostgreSQL is the only required service, and it runs as a **normal (non-superuser) role** (D47) |
| UDP 162/514 (SNMP traps, syslog) cannot be opened on shared hosting, and OLTs should not be exposed to the internet | The **remote collector** (same artefact, `FC_ROLE=collector`) runs inside the ISP network and connects outbound only (§8) |
| Misconfiguration shows up as a crash loop with no clear cause | Configuration is validated once at start. Every problem is listed in plain words and the process exits **78** (`EX_CONFIG`), which systemd and the docs treat as "fix the config", not "restart forever" (D45) |

### 1.1 What was built and checked

The deployment skeleton first built for this phase now lives on as [`server/`](../../server/) (D54); at approval time it was a runnable skeleton of the production server. It has every deployment-relevant part and none of the business modules (Phase 8 adds those). `verify.sh` builds it and tests the **built artefact**, copied to an empty folder with no `node_modules` anywhere, against a real PostgreSQL 16 as a non-superuser. It also builds the container image and runs the Compose stack.

| Check | Result |
|---|---|
| Unit tests: config (13), crypto (6), migrations (6, including the full Phase 3 schema applied as a non-superuser) | **25 / 25 pass** |
| Artefact | `server.js` 3.4 MB (632 KB as a release tarball), 81 packages bundled, **0 native addons** |
| Two instances started at the same moment on an empty database | One applied all 13 migrations; the other waited on the advisory lock; both became ready |
| Scheduler leadership | Exactly one leader; after SIGTERM to the leader, the standby took over in **≈ 220 ms** |
| Realtime | Socket.IO connects and receives a CloudEvent over long-polling only and over WebSocket |
| Graceful shutdown | A 1.5 s request in flight at SIGTERM completed with 200; new connections were refused; exit code 0 |
| Restart against an up-to-date database | Ready in **≈ 165 ms**, no migrations; idle RSS **65 MiB** |
| Bad configuration | Exit 78, all problems listed together |
| `*_FILE` secrets | Read correctly; setting both `NAME` and `NAME_FILE` is refused; `config` output redacts secrets |
| Passenger-style load | Loaded with `require()` from `cwd=/` with foreign `argv` and an intercepted `listen()`, configured from `.env`, then ready and drained cleanly |
| `selftest` with an empty environment | ssh2, net-snmp, pg, AES-256-GCM envelope and scrypt all OK on the bundle |
| Superuser `DATABASE_URL` in production | Refused, exit 78, with the reason |
| Container image | 250 MB (the base image is 239 MB), runs as `node`, no npm at runtime, selftest OK |
| Compose stack (PostgreSQL 16 + app) | Healthy under the Docker `HEALTHCHECK`; 13 migrations applied; app connected as a **non-superuser**; `docker stop` exited 0 |
| systemd unit | `systemd-analyze verify`: no errors apart from `/usr/bin/node` not being present in the test sandbox |

Writing the end-to-end checks found **one real bug**, now fixed. A keep-alive connection that served its last response *during* shutdown stayed open, so every restart waited the full 30 s drain timeout. While draining, the server now sends `Connection: close` and closes idle sockets every 250 ms (§7.4).

---

## 2. One artefact

### 2.1 What a release contains

```
fibercore-<version>.tar.gz          (632 KB; also published as a container image)
├── server.js                       all code + 81 dependencies, CommonJS, Node 22+
├── server.js.LEGAL.txt             third-party licence notices
├── migrations/NNN_*.sql            the SQL-first migrations (D18)
├── public/                         the built UI (Phase 6 SPA; placeholder page in the reference)
├── package.json                    {"main":"server.js","type":"commonjs"}: no dependencies
├── .env.example                    every variable, commented (§5)
├── BUNDLED_PACKAGES.txt            what is inside server.js (also in the SBOM)
└── tmp/                            Passenger's restart.txt lives here
```

`server.js.map` is published separately, so stack traces can be decoded without shipping 5.6 MB to every host.

### 2.2 Why bundle (D43)

| Option | cPanel | Linux VM | Container | Verdict |
|---|---|---|---|---|
| Ship source + `npm install` on the target | Fails on native modules without a compiler; slow or killed on small shared plans; versions drift between installs | Works, but needs build tools on a production host | Works (multi-stage) | Rejected: the weakest target breaks |
| Ship `node_modules` in the tarball | Works if no native modules; 30–80 MB, thousands of files (slow upload, inode quotas on shared hosting) | Works | Works | Acceptable, but large |
| **Bundle into one file (esbuild), no native addons** | Upload one small tarball; nothing to install; the "Run NPM Install" button is not needed | Same file | Same file in the image | **Chosen** |
| Single executable (Node SEA / pkg) | cPanel's Node selector expects a JS startup file | Works | Works | Not compatible with Passenger |

Every dependency was chosen so that bundling is possible:

| Need | Package | Native code? |
|---|---|---|
| HTTP | fastify 5 | No |
| Realtime | socket.io 4 (ws) | Optional `bufferutil`/`utf-8-validate` are left out; ws falls back to JS |
| PostgreSQL | pg 8 | Optional `pg-native` left out; pure-JS protocol |
| SSH to OLTs | ssh2 1.x | Optional `cpu-features` left out; ssh2 uses node:crypto |
| SNMP | net-snmp 3 | No |
| Crypto, password hashing | node:crypto (AES-256-GCM, scrypt) | Built into Node: no `bcrypt`/`argon2` addon (D49) |

The build fails CI if a `.node` file appears in `dist/` (`verify.sh` step 2). Any new dependency with a mandatory native part needs a decision record.

`import.meta.url` is rewritten at build time to the bundle's own path, so `server.js` always finds `migrations/` and `public/` next to itself, **whatever the working directory**. Passenger starts apps from a different `cwd`, and that is checked in §16.

### 2.3 The CLI is the same file

| Command | Purpose | Needs config |
|---|---|---|
| `node server.js` | Start (default). Forced when running under Passenger | Yes |
| `node server.js migrate` | Apply migrations and exit (CI/CD, Kubernetes init job) | Yes |
| `node server.js config` | Print the effective configuration, secrets redacted | Yes |
| `node server.js selftest` | Check transports, crypto and the platform. Run it on a host **before** configuring anything | No |
| `node server.js keygen` | Print a new `FC_MASTER_KEY` | No |
| `node server.js rotate-key` / `key-status` | Re-wrap every stored secret under `FC_MASTER_KEY`; show which key wraps what (added in FC-P10-013) | Yes |
| `node server.js health` | Probe `/health/live` on `PORT` (container `HEALTHCHECK`) | No |

Phase 8 adds the rest of FR-SYS-003 behind the same entry point: first admin, user recovery, `rotate-key`, `audit verify`, `backup` and `restore`, and driver management.

---

## 3. Process roles and topology

One artefact runs in different **roles** (P1 §8, D5):

| Role | Does | Instances |
|---|---|---|
| `api` | REST, WebSocket/SSE, UI static files, webhooks ingress | 1..n, stateless |
| `worker` | Job execution (PlanExecutor, D31), webhooks egress, reports | 1..n |
| `poller` | SNMP/CLI telemetry polling, OLT assignment by lease | 1..n |
| `scheduler` | Due polls, retention, backups, partition maintenance. **Singleton** by advisory-lock leadership (§7.3) | 1..n (one active) |
| `collector` | Runs at the ISP edge: polling and traps for OLTs the core cannot reach. No database | 0..n, runs alone |

`FC_ROLE=all` (the default) runs api + worker + poller + scheduler in one process. That is how the small and standard tiers run. It is also safe under Passenger, which may start several processes: each one takes part in leader election, only one schedules, and work is shared through database leases.

```mermaid
flowchart LR
  subgraph small["Small — cPanel / 1 process"]
    P1["server.js<br/>FC_ROLE=all"] --> PG1[(PostgreSQL 15+)]
  end
  subgraph standard["Standard — 1 VM / Compose"]
    P2["server.js<br/>FC_ROLE=all"] --> PG2[(PostgreSQL)]
    P2 -.optional.-> R2[(Redis/Valkey)]
  end
  subgraph large["Large — several nodes / Kubernetes (R4)"]
    LB[TLS load balancer] --> A1[api ×n]
    A1 --> PG3[(PostgreSQL primary + replica)]
    W1[worker ×n] --> PG3
    PO[poller ×n] --> PG3
    S1["scheduler ×2<br/>(1 leader)"] --> PG3
    A1 & W1 & PO --> R3[(Redis/Valkey HA)]
  end
  C["collector<br/>(ISP network)"] -- "HTTPS, outbound only" --> P1 & P2 & LB
  C --- OLT[(OLTs)]
```

---

## 4. Tiers and sizing

These are the NFR-SCAL-004 envelopes, with the resources each one needs. Phase 8 load tests confirm the numbers; until then the CPU and RAM figures are estimates from the measured 65 MiB idle footprint plus the Phase 3 storage model.

| Tier (`FC_TIER`) | Target | Envelope | App processes | App RAM | PostgreSQL | DB pool (default) | Redis |
|---|---|---|---|---|---|---|---|
| `small` | cPanel / shared or a 1 vCPU VPS | ≤ 20 OLTs, ≤ 5k ONUs | 1–2 (`all`) | 256–512 MB | 15+, 2–10 GB | 5 | No |
| `standard` | One VM, Compose or systemd | ≤ 100 OLTs, ≤ 25k ONUs | 1–2 (`all`) | 1–2 GB | 16+, 2 vCPU / 4 GB, 20–80 GB | 20 | Recommended |
| `large` | Several VMs / Kubernetes (R4) | ≥ 500 OLTs, 100k+ ONUs | split roles, ≥ 2 each | per role | Primary + replica, 8+ vCPU, TimescaleDB optional (D19) | 40 | Required (HA) |

`FC_TIER` sets defaults only: pool size now, and from Phase 8 also poll concurrency, retention profile (D19) and queue backend. Every value can still be set explicitly. PostgreSQL connections per process equal the pool size + 1 (leader election) + 1 during migrations. Shared hosts often cap connections per user at 10–20, which is why `small` defaults to 5.

---

## 5. Configuration (D45)

All configuration comes from **environment variables**, as FR-SYS-002 requires.

- **Optional `.env` file.** A `.env` next to `server.js` is read if it exists. The real environment always wins over it, so a value set in the cPanel UI, a systemd `EnvironmentFile` or Kubernetes is never silently overridden by a forgotten file.
- **`*_FILE` secrets.** Any secret can be given as `NAME_FILE=/path` instead (Docker or Kubernetes secrets). Setting both `NAME` and `NAME_FILE` is an error. A relative path resolves against the app directory.
- **All problems reported at once.** Validation reports every problem together, so a first install does not turn into a fix-one-restart-repeat loop. The process then exits 78.
- **No hardcoded paths.** Relative paths resolve against the folder containing `server.js`.

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` / `_FILE` | — (required) | `postgres://…`. A normal role that owns the database; superuser refused in production (D47) |
| `FC_MASTER_KEY` / `_FILE` | — (required) | 32 bytes, base64. `node server.js keygen`. Back it up separately (§11.2) |
| `FC_MASTER_KEY_PREVIOUS` / `_FILE` | — | Only during a rotation: older keys, comma separated, that open but never seal (added in FC-P10-013) |
| `FC_PUBLIC_URL` | — | `https://…` in production (http is refused except for localhost) |
| `PORT` | `3000` | Port number or a unix-socket path. Passenger ignores it and supplies its own socket |
| `HOST` | `0.0.0.0` | Bind address |
| `FC_ROLE` | `all` | `all` or a comma list: `api`, `worker`, `poller`, `scheduler`; or `collector`, which runs alone |
| `FC_TIER` | `small` | `small` / `standard` / `large` (§4) |
| `NODE_ENV` | `production` | `development` relaxes the https and superuser checks and allows `FC_TEST_ROUTES` |
| `FC_MIGRATE_ON_START` | `true` | Safe with several instances. Turn it off when a pipeline runs `node server.js migrate` |
| `DATABASE_SESSION_URL` / `_FILE` | `DATABASE_URL` | Direct (session-mode) connection used for advisory locks: migrations and leadership. Set it when `DATABASE_URL` goes through PgBouncer in transaction mode, where session locks do not work |
| `DATABASE_POOL_MAX` | by tier: 5 / 20 / 40 | |
| `REDIS_URL` / `_FILE` | — | Optional queue and cache backend |
| `FC_SHUTDOWN_TIMEOUT_MS` | `30000` | Drain time on SIGTERM (NFR-AVL-002). Keep it below the platform's kill timeout |
| `FC_TRUST_PROXY` | `true` | Use `X-Forwarded-*` from the reverse proxy |
| `FC_METRICS_TOKEN` / `_FILE` | — | Bearer token for `/metrics`. If unset, keep `/metrics` off the public proxy |
| `FC_DATA_DIR` | `data` | Plugins, collector buffer. Relative to `server.js` |
| `LOG_LEVEL` | `info` | `fatal` … `trace` |
| `FC_COLLECTOR_CORE_URL`, `FC_COLLECTOR_TOKEN` / `_FILE` | — | Collector role only |
| `FC_COLLECTOR_KEY` / `_FILE` | — | Collector role only: its keys from `collector-keygen`; otherwise kept in `FC_DATA_DIR` (added in FC-P10-012) |
| `FC_TEST_ROUTES` | `false` | Test endpoints. Refused in production |

The full commented catalogue ships as [`.env.example`](../../server/deploy/env.example).

---

## 6. cPanel (Passenger) — the small tier (D46)

UC-07 is the hardest target, so it gets the most care. cPanel's "Setup Node.js App" (CloudLinux Node.js Selector on most hosts) runs apps under **Phusion Passenger** behind Apache or LiteSpeed.

### 6.1 Install steps (what the operator does)

1. In cPanel **PostgreSQL Databases**, create a database and a user, and give the user all privileges on it. (See §6.3 for the version requirement.)
2. Upload `fibercore-<version>.tar.gz` to, for example, `~/fibercore`, and extract it there with the File Manager.
3. In **Setup Node.js App**, create an app:
   - Node.js 22 or newer
   - Application root `fibercore`
   - Application URL your (sub)domain
   - Startup file `server.js`
   - Mode Production
4. Add the environment variables `DATABASE_URL`, `FC_MASTER_KEY` and `FC_PUBLIC_URL`, or put them in `~/fibercore/.env`. Generate the key in the app's terminal with `node server.js keygen`. **Do not** press "Run NPM Install": there is nothing to install.
5. Start the app and open the URL. Migrations run on first start, and the first-run wizard (FR-SYS-001, Phase 8) creates the administrator.
6. Add the keep-alive cron job from §6.2.
7. If the OLTs are not reachable from the host, or traps and syslog are needed, install a collector (§8).

**Upgrading:** extract the new tarball over the old one and restart the app, or `touch tmp/restart.txt`. Migrations follow the expand/contract rules (§10.2), so no data step is manual.

### 6.2 Passenger behaviour and how FiberCore handles it

| Passenger / shared-hosting behaviour | Effect if ignored | FiberCore's answer | Checked |
|---|---|---|---|
| Loads the startup file with `require()` through its own loader; `argv` and `cwd` are not the app's | CLI parsing or relative paths break | Under Passenger (`globalThis.PhusionPassenger`) the server always runs `start`. Paths resolve from the bundle's own location | §16 (Passenger harness) |
| Replaces `listen()` with its own socket and ignores `PORT` | Binding the wrong port; an "address in use" crash | Any `listen` arguments are accepted. `PORT` may also be a socket path | §16 |
| **Idle shutdown:** stops the app after a few minutes without HTTP requests (`PassengerPoolIdleTime`, often 300 s), and starts it again on the next request | Polling and scheduled jobs stop overnight; alarms are missed | (1) A **keep-alive cron** in cPanel every 5 minutes runs `curl -fsS https://noc.example.net/health/live`, which also restarts the app if it was stopped. (2) All work is **leased in the database** (jobs, poll assignments, schedules), so a stopped process resumes where it left off and the scheduler catches up with missed runs. (3) For networks that cannot tolerate gaps, polling moves to a **collector** (§8), which is not subject to Passenger | Leases: Phase 8 module tests |
| May start **several processes** under load (`PassengerMaxPool`) and restart them at any time | Duplicate migrations, double scheduling | Advisory-lock migrations and leadership (D44). Workers claim jobs with `FOR UPDATE SKIP LOCKED` leases | §16 (two instances, failover) |
| Kills processes on restart after a grace period | Interrupted requests | SIGTERM drains within `FC_SHUTDOWN_TIMEOUT_MS`. Device plans resume from the last persisted step (D31) | §16 (graceful shutdown) |
| Apache or LiteSpeed in front may not pass WebSocket upgrades | Live updates fail | Socket.IO falls back to HTTP long-polling automatically. The UI shows the transport in the connection status | §16 (polling-only client) |
| No inbound UDP, no ports < 1024, no raw sockets | No SNMP traps or syslog | Traps and syslog are a **collector** feature. Polling (outbound SNMP/SSH) still works from cPanel when the host's firewall allows outbound to the OLTs | — |
| CloudLinux LVE limits (often 1 GB RAM, 20–100 processes, I/O caps) | Out-of-memory kills | 65 MiB idle. `small` uses a pool of 5 and low poll concurrency. The docs list the minimum plan: 1 GB RAM, 1 CPU | §16 (idle RSS) |
| Outbound connections may be blocked by the host firewall | OLT polling fails | `selftest` and the first-run wizard test reachability to an OLT. The fallback is a collector | Phase 8 |

### 6.3 PostgreSQL on cPanel

The schema needs **PostgreSQL 15 or newer**. In PostgreSQL 15+, `pg_trgm` is a *trusted* extension, so the database owner can create it without being a superuser (P3 §2).

Many cPanel servers still run an older PostgreSQL from the OS repository. FiberCore checks the version before migrating and stops with a clear message (exit 78) instead of failing in the middle of a migration. On such hosts the operator either asks the host for PostgreSQL 15+ or uses any external PostgreSQL service through `DATABASE_URL`. The second option is often the better one anyway, because it also brings automated backups.

MySQL/MariaDB, the database cPanel always has, is **not** supported. The schema relies on row-level security, `jsonb`, partitioning and `pg_trgm` (D2, D22).

---

## 7. Linux, containers and Kubernetes

### 7.1 systemd (standard tier, bare metal or VM)

[`fibercore.service`](../../server/deploy/fibercore.service):

- **Runtime:** runs as a dedicated `fibercore` user; `/opt/fibercore` is read-only; `/var/lib/fibercore` is writable.
- **Hardening:** `ProtectSystem=strict`, `NoNewPrivileges`, no capabilities, private `/tmp` and devices, native syscalls only.
- **Configuration:** comes from `/etc/fibercore/fibercore.env` (mode 0640).
- **Restarts:** `Restart=on-failure` with `RestartPreventExitStatus=78`, so a configuration error does not restart-loop.
- **Stopping:** `TimeoutStopSec=45` is longer than the 30 s drain.
- **Split roles:** one unit per role (`fibercore-api.service`, `fibercore-worker.service`, …), differing only in `FC_ROLE`.
- **Collector:** the collector's trap and syslog listeners need `CAP_NET_BIND_SERVICE` for ports 162/514. Alternatively, listen on high ports with a firewall redirect.

Supported distributions: Ubuntu 22.04/24.04, Debian 12/13, RHEL/Rocky/Alma 9/10, with Node.js 22 or 24 from NodeSource or the distribution.

### 7.2 Docker and Compose (D50)

**[`Dockerfile`](../../server/deploy/Dockerfile).** The build context is the repository root.

- The build stage runs `npm ci` with scripts disabled and then the same `build.mjs`.
- The runtime stage is `node:22-alpine` with npm, npx and yarn removed. It holds only `dist/`, runs as the unprivileged `node` user, has `HEALTHCHECK node server.js health`, and stops on `SIGTERM`.
- The container runs **the same `server.js` as the tarball**.
- Behind a TLS-inspecting corporate proxy, its CA is passed as a BuildKit secret, which never ends up in a layer.

**[`compose.yaml`](../../server/deploy/compose.yaml)** is the standard single-VM stack:

- PostgreSQL 16 with a health check and its port not published. A first-run init script creates the app's own **non-superuser** owner role (D47).
- The app waits for the database to be healthy and has `stop_grace_period: 40s`, which is longer than the drain.
- Add Redis/Valkey and a reverse proxy (Caddy or nginx examples) as needed.

The image is 250 MB, of which 239 MB is the official base image. Removing npm reduces the attack surface but not the size, because the base layer stays. Phase 8 CI evaluates a smaller runtime base (for example a distroless Node image, about 130 MB) once image scanning is in place. That choice does not change anything else in this design.

### 7.3 Coordination without extra infrastructure (D44)

| Need | Mechanism | Why not something else |
|---|---|---|
| Only one process migrates | `pg_try_advisory_lock(0x46437265, 1)`, polled every 250 ms for up to 120 s. Each migration runs in a transaction, and checksums are recorded in `public.fc_schema_migrations` | A separate "migration job" alone is not possible on cPanel; the lock works on every target, and Kubernetes can still use a job (§7.5) |
| Only one scheduler is active | Session-level advisory lock `(…, 2)` on a dedicated connection (`DATABASE_SESSION_URL`), with a 2 s heartbeat. On each takeover the new leader also increments the **fencing token** in the Phase 3 `ops.lease('scheduler')` row, and scheduler writes carry it (Phase 8), so a stalled former leader cannot write late. If the connection drops, PostgreSQL releases the lock and a standby takes it within its retry interval (measured ≈ 220 ms with a 300 ms retry; the production default is 5 s) | Redis locks (Redlock) need Redis, which is optional; etcd or ZooKeeper is far too heavy for the small tier |
| Work is shared between workers and pollers | Jobs are claimed with `FOR UPDATE SKIP LOCKED`; poller shards and OLT ownership use expiring `ops.lease` rows with fencing (Phase 3). These work through any connection pooler. Redis queues are an optional accelerator in the standard and large tiers | Same as above |

The advisory lock is tied to the database session, so a crashed or killed leader cannot hold leadership. The lock goes away with its connection.

### 7.4 Graceful shutdown (NFR-AVL-002)

When SIGTERM or SIGINT arrives:

1. `/health/ready` turns 503, so load balancers stop sending traffic.
2. The scheduler releases leadership, and a standby takes over at once.
3. Realtime connections close.
4. The HTTP server stops accepting new connections. In-flight requests finish, are answered with `Connection: close`, and idle keep-alive sockets are closed every 250 ms. This is the fix for the bug found in §1.1.
5. Workers stop claiming jobs. A running device plan finishes its current step and persists, and from Phase 8 the PlanExecutor resumes the rest after restart (D31).
6. The database pool closes, and the process exits 0.

If draining takes longer than `FC_SHUTDOWN_TIMEOUT_MS`, the process logs that and exits 1.

### 7.5 Kubernetes (R4)

The design is in place now so that nothing has to change later. Manifests and a Helm chart ship in R4 (NFR-PORT-001). *Delivered in Phase 10 step 10: [FC-P10-010](../phase-10/10-helm-chart.md), charts in [`server/deploy/helm/`](../../server/deploy/helm/).*

| Concern | Plan |
|---|---|
| Workloads | One Deployment per role (`api`, `worker`, `poller`, `scheduler` with 2 replicas); collector as a separate chart |
| Migrations | A pre-upgrade Job running `node server.js migrate`, with `FC_MIGRATE_ON_START=false` in the Deployments. The advisory lock still protects against overlap |
| Probes | liveness `/health/live`, readiness `/health/ready`, startup probe for the first migration |
| Shutdown | `terminationGracePeriodSeconds: 45`, plus a `preStop` sleep of 5 s so endpoints are removed before draining |
| Secrets | `*_FILE` pointing at mounted Secrets; external-secrets / Vault / KMS adapters (NFR-SEC-002) |
| Scaling | HPA on api CPU and request rate; workers on queue depth (KEDA, from `/metrics`) |
| Security | `runAsNonRoot`, read-only root filesystem, `FC_DATA_DIR` on an `emptyDir` or PVC, NetworkPolicy so only api is exposed |
| Database | External or operator-managed PostgreSQL (CloudNativePG recommended); the chart never runs PostgreSQL itself by default |

---

## 8. Remote collector

The collector is the same `server.js` with `FC_ROLE=collector`. It runs on any small Linux box, VM or container inside the ISP network (P1 §8.6, W1). It:

- **connects outbound only**, over HTTPS/WebSocket, to `FC_COLLECTOR_CORE_URL`, so no inbound port is opened on the ISP side and the core never needs a route to the OLTs;
- authenticates with a per-collector token (`FC_COLLECTOR_TOKEN`), which can be revoked in the core. *(Built in FC-P10-012 as a key pinned at enrollment that signs every request, instead of mutual TLS, which the TLS-terminating proxies would end.)*;
- runs the same drivers for polling and device jobs assigned to it, and listens for **SNMP traps (UDP 162)** and **syslog (UDP/TCP 514)**;
- **buffers** telemetry and events in `FC_DATA_DIR` while the core is unreachable and replays them in order. The core de-duplicates them using the CloudEvent id;
- has no database, and never stores device credentials at rest. Credentials arrive per job, encrypted to the collector's key (Phase 8 collector module).

The collector is what makes the cPanel tier usable for real networks. It is also the recommended set-up for any core that is hosted outside the ISP network.

---

## 9. Network, TLS and firewall

### 9.1 Ports

| From → To | Port | Purpose | Required |
|---|---|---|---|
| Users, API clients → reverse proxy | TCP 443 | HTTPS UI, API, WebSocket | Yes |
| Reverse proxy → app | TCP 3000 (or a unix socket) | Upstream HTTP | Not on cPanel (Passenger) |
| App → PostgreSQL | TCP 5432 | Database | Yes |
| App → Redis | TCP 6379 | Queue/cache | Optional |
| Poller/worker or collector → OLTs | TCP 22 (SSH), TCP 23 (Telnet, flagged insecure, NFR-SEC-012), UDP 161 (SNMP) | Management and telemetry | Yes |
| OLTs → collector (or core on VM tiers) | UDP 162 (traps), UDP/TCP 514 (syslog) | Fast state changes | Recommended |
| Collector → core | TCP 443 | Outbound tunnel | When a collector is used |
| App → webhook targets, SMTP, etc. | TCP 443 / 587 | Integrations | Optional, SSRF-protected (FR-WHK-009) |
| Prometheus → app | TCP 3000 `/metrics` | Metrics, token-protected | Optional |

### 9.2 TLS and reverse proxy

TLS always ends at a proxy in front of FiberCore:

- **cPanel:** AutoSSL with Apache or LiteSpeed.
- **VM:** [Caddy](../../server/deploy/Caddyfile), which gets certificates automatically, or [nginx](../../server/deploy/nginx.conf) with Let's Encrypt.
- **Kubernetes:** an ingress controller.

The proxy configs pass WebSocket upgrades, keep `X-Forwarded-*` headers, raise the read timeout to 75 s (longer than Socket.IO's ping interval), and keep `/metrics` internal. FiberCore sets HSTS when it sees `https` through `X-Forwarded-Proto` (NFR-SEC-004, Phase 8 security module). In production it refuses an `http://` public URL.

---

## 10. Database operations

### 10.1 Requirements and checks at start

- PostgreSQL **15+** (16 or 17 recommended), with UTF-8 encoding. Optional extensions: TimescaleDB (the `timescale` profile, D19) and PostGIS (future ODN maps).
- The login role **owns the database and is not a superuser** (D47), for two reasons:
  - superusers bypass row-level security even when it is `FORCE`d, which would silently disable tenant isolation (D22);
  - cPanel and managed services never give superuser rights anyway.

The server checks both before migrating. A superuser is refused in production and produces a loud warning in development.

### 10.2 Migrations and upgrades (D48)

Migrations follow these rules:

- They are **SQL files** (D18), applied in version order under the advisory lock, each one in a transaction. `-- fc:no-transaction` marks the rare exception, such as `CREATE INDEX CONCURRENTLY`.
- They are **forward-only and checksum-locked.** Editing an applied migration is refused at start ("add a new migration instead"). This is tested.
- They are **expand/contract**, so the *previous* app version keeps working on the *new* schema. A release may only *add* things: tables, nullable columns, columns with defaults, indexes created concurrently, new enum values. Renames and drops happen in a later "contract" release, once no running version uses the old shape.
- **Rolling upgrades:** new instances migrate and then start; old instances keep serving because the schema is still compatible. If the database already has migrations this build does not know, the build logs a warning and carries on. That is exactly what an old instance sees during a rolling upgrade, and it is tested.
- **Rollback** means deploying the previous app version. Because of expand/contract, it runs on the expanded schema. The schema itself is never rolled back automatically: down-migrations on live production data cause more incidents than they prevent. A broken migration is fixed with a new forward migration. A real disaster is handled by restoring from backup (§11).
- **CI enforces it:** Phase 8 CI runs the previous release's API test suite against the new schema, which is the compatibility proof. A linter blocks destructive statements outside contract releases.

Long migrations on large tables (backfills) run as resumable background jobs in batches, not inside the start-up migration.

---

## 11. Backup, restore and keys

### 11.1 Backup per tier

| Tier | Method | RPO / RTO |
|---|---|---|
| `small` (cPanel) | The host's own backups (cPanel backup includes PostgreSQL) **plus** a nightly logical dump run by the scheduler. `node server.js backup` (Phase 8) writes compressed, encrypted dumps to `FC_DATA_DIR/backups` or S3-compatible storage, with retention | ≤ 24 h / ≤ 2 h |
| `standard` | WAL archiving with **pgBackRest** or **WAL-G** to object storage, plus daily base backups; restore tested monthly | **≤ 15 min / ≤ 1 h** (NFR-REL-005) |
| `large` | Same as standard, plus a streaming replica (or the managed service's point-in-time recovery). Restore drills are part of the runbook | ≤ 5 min / ≤ 1 h |

Restore is the ordinary PostgreSQL restore followed by starting the app. Migrations bring an older backup up to the running version. Telemetry partitions can be excluded from backups to keep them small, because telemetry is re-collectable (P3 §7).

### 11.2 The master key (D49)

Device credentials, webhook secrets and integration tokens are stored with **envelope encryption** (NFR-SEC-002), implemented in [`crypto.ts`](../../server/src/platform/crypto.ts) with `node:crypto` only:

- Each secret gets a fresh 256-bit **data key** and is encrypted with AES-256-GCM.
- The data key is wrapped with the **master key** (AES-256-GCM).
- The record stores the key id and is bound to its owner through GCM's additional authenticated data (for example `olt:<id>:password`). An encrypted value copied into another row will not decrypt. This is tested.
- **Rotation** (FR-SYS-007):
  1. Configure the new key as current and the old one as `FC_MASTER_KEY_PREVIOUS` (variable added with the Phase 8 IAM/secrets module).
  2. Run `node server.js rotate-key` (Phase 8), which re-wraps every data key without touching the encrypted data and without downtime.
  3. Remove the old key.

  Built in FC-P10-013: the `Keyring`, `rotate-key` and `key-status`, and the procedure for several hosts.
- **Key sources:** an environment variable or file, or wrapped by HashiCorp Vault Transit, AWS KMS, Google Cloud KMS or Azure Key Vault (`FC_KMS`), unwrapped once per process at start. Built in FC-P10-014.

**The master key is never stored in the database or in database backups. Back it up separately**, for example in a password manager or a sealed envelope. A restored database without its key keeps everything except the stored device credentials, which would have to be entered again. The first-run wizard makes the operator confirm that the key has been saved.

User passwords use **scrypt** (N = 2¹⁷, r = 8, p = 1, about 128 MiB per hash, around 280 ms per operation on the test machine). It is built into Node.js, so no native `argon2`/`bcrypt` module is needed, which keeps the single-file artefact possible (D43). The parameters are stored in each hash (`scrypt$17$8$1$…`) so they can be raised later without breaking existing hashes. Login rate-limiting (NFR-SEC-007) bounds the CPU cost.

---

## 12. Observability

| Signal | Implementation |
|---|---|
| Logs | Structured JSON (pino) to stdout. The platform collects them: cPanel's app log, journald, Docker, Kubernetes. Authorization, cookie and API-key headers are redacted; Phase 8 adds tenant, request, job and correlation ids (NFR-OBS-001) and an optional file/syslog destination |
| Health | `/health/live` (process is up), `/health/ready` (database reachable within 2 s, migrations done, not shutting down; also reports the scheduler's leader or standby state) |
| Metrics | `/metrics` in Prometheus format, optionally behind a bearer token. The reference exports build info, RSS, request count, scheduler leadership, realtime clients and pool size; Phase 8 adds the full NFR-OBS-003 set (latency histograms, queue lag, poll success per OLT, driver errors, webhook backlog) |
| Tracing | OpenTelemetry, opt-in through `OTEL_EXPORTER_OTLP_ENDPOINT` (NFR-OBS-002, Phase 8). Phase 8 bundles the SDK, off by default to keep the small tier light |
| Platform status | UI page (FR-SYS-006): version and role of each node, leader, queue depths, poller assignments, collector status. Node heartbeats are stored in the database |

The reference Grafana dashboard and alert rules (scheduler leader count ≠ 1, readiness failures, poll success < 95 %, queue lag, database pool saturation, backup age) ship with the R2 Helm chart. A docs page explains how to use them with a plain Prometheus.

---

## 13. Security checklist (deployment side)

| Item | Where |
|---|---|
| Non-root everywhere: systemd user, container `USER node`, cPanel account | §7 |
| No compiler, npm or source on production hosts or images | §2, §7.2 |
| Secrets from env or files, never logged (`config` redacts; the logger redacts headers) | §5, tests |
| Database login is not a superuser (RLS stays in force) | §10.1, checked at start |
| TLS at the proxy; http public URL refused in production; HSTS | §9.2 |
| Test endpoints impossible in production | §5 |
| `/metrics` behind a token or kept internal | §5, §9.2 |
| OLT management not exposed to the internet (collector, outbound only) | §8 |
| SBOM (CycloneDX) and licence notices per release; dependency and image scanning in CI (NFR-SEC-008) | §14 |
| Signed releases: SHA-256 checksums plus a Sigstore/cosign signature for the tarball and image | §14 |

---

## 14. Release and CI pipeline

Each pull request runs:

1. Type-check, lint, unit tests.
2. Migration tests against PostgreSQL 15, 16 and 17.
3. The previous release's API tests against the new schema (expand/contract proof, §10.2).
4. Build. Fail on any native addon.
5. The `verify.sh` end-to-end suite on the built artefact.
6. UI checks (axe and keyboard, D42).
7. Container build and Compose smoke test.
8. Dependency, licence and image scans.

Each release builds the artefacts once and publishes them:

- `fibercore-<version>.tar.gz`, its `.sha256`, and `server.js.map`;
- a multi-arch image (`linux/amd64`, `linux/arm64`) on GHCR;
- the SBOM and cosign signatures;
- release notes that flag any contract migrations.

Versions follow semver. The `/api/v1` contract follows the Phase 4 deprecation policy.

### 14.1 Platform support matrix

| Platform | Status |
|---|---|
| Node.js 22 LTS, 24 LTS | Supported (CI tests both). Node 20 reached end of life in April 2026 and is not supported |
| x86-64 and arm64 (Linux, including AWS Graviton and Raspberry Pi 4/5 for collectors) | Supported. The artefact is pure JavaScript; CI runs the end-to-end suite on both |
| cPanel / CloudLinux Node.js Selector (Passenger), Plesk Node.js | Supported (small tier). Plesk also uses Passenger, so the same design applies |
| Ubuntu 22.04/24.04, Debian 12/13, RHEL/Rocky/Alma 9/10 (systemd) | Supported |
| Docker 24+, Compose v2+, Podman 4+ | Supported |
| Kubernetes 1.29+ | R4 |
| Windows / macOS | Development only (the same build runs; not supported in production) |
| PostgreSQL 15, 16, 17 (self-managed, cPanel, or managed services such as RDS, Cloud SQL, Azure Flexible Server) | Supported. Below 15 is refused at start |

---

## 15. Phase 8 module order (proposal)

The deployment skeleton becomes the composition root, and modules are added one at a time, each with code, tests, docs and approval, as the brief requires.

1. **Platform core.** Kysely data access with tenant GUC/RLS session handling, outbox, job leases, the module and role wiring from this skeleton, error model (RFC 9457).
2. **IAM.** Users, roles, scrypt, EdDSA JWT plus refresh, API keys, first-run wizard, CLI recovery.
3. **Audit.** Hash-chained log, `audit verify`.
4. **Inventory.** OLTs, boards, ports, ONUs; credentials stored with the envelope encryption.
5. **Driver runtime and the first driver family.** PlanExecutor, CLI engine, SNMP telemetry (Phase 5 SDK).
6. **Provisioning and discovery.** Authorize flow, service templates.
7. **Telemetry and faults.** Polling, traps, incidents and correlation.
8. **Realtime, webhooks, search, ODN, reports, the collector, backup CLI.**

---

## 16. Verification

Run it with:

```bash
cd server
npm ci --ignore-scripts --omit=optional
./verify.sh            # needs Node 22+, a local PostgreSQL 15+; Docker optional
```

The script:

1. type-checks and builds;
2. creates a **non-superuser** role and two databases;
3. runs the unit tests ([`test/`](../../server/test/));
4. copies `dist/` to an empty temporary folder, rejects any `.node` file, and runs [`verify/e2e.mjs`](../../server/verify/e2e.mjs) against it;
5. if Docker is available, builds the image, checks selftest and the absence of npm, runs the Compose stack until healthy, checks that the app's database login is not a superuser, and stops it gracefully.

Results from the run on 2026-12-12 (Node 22.23, PostgreSQL 16.15, Docker 29.9) are in §1.1. The Passenger harness reproduces the loader's observable behaviour: the `PhusionPassenger` global, foreign `argv` and `cwd`, an intercepted `listen()`, and configuration from `.env`. It does not reproduce Passenger's process manager. The process-manager behaviours (multiple processes, idle stop, restart) are covered by the two-instance, failover and drain checks, and installation on a real cPanel host is part of the release acceptance list (SRS §12, item 7).

Not yet verified, and planned in Phase 8 CI: arm64 (the build contains no architecture-specific code), Node 24, PostgreSQL 15 and 17, Podman, and load tests for the §4 envelopes.

---

## 17. Decisions requested

| ID | Decision | Section |
|---|---|---|
| D43 | The release is **one bundled CommonJS `server.js`** (esbuild) plus migrations and static UI, with **no native addons** and no install step on the target. The same artefact goes into the tarball (cPanel, systemd) and the container image. Any dependency with a mandatory native part needs a decision record | §2 |
| D44 | Coordination uses **PostgreSQL only**: advisory-lock migrations, advisory-lock scheduler leadership with an `ops.lease` fencing token, `SKIP LOCKED` job claims and expiring leases for poller shards. Advisory locks use a session connection (`DATABASE_SESSION_URL` behind transaction-mode poolers). Redis/Valkey is an optional accelerator in the standard and large tiers, never required | §7.3 |
| D45 | Configuration is **environment-only**, with an optional `.env` (the real environment wins), `*_FILE` for every secret, and validation at start that reports all problems together and exits **78**. Tier presets provide defaults only | §5 |
| D46 | **cPanel strategy:** Passenger-compatible start-up, keep-alive cron plus database-leased work against idle shutdown, Socket.IO polling fallback, traps and syslog only through the remote collector, **PostgreSQL 15+** (external if the host's is older). MySQL is not supported | §6 |
| D47 | The application's database login **owns the database and is never a superuser**. Refused at start in production; Compose creates such a role | §10.1 |
| D48 | **Forward-only, checksum-locked, expand/contract migrations.** Rollback means the previous app version on the expanded schema; data disasters mean restoring from backup; no automatic down-migrations | §10.2 |
| D49 | **Envelope encryption and password hashing use `node:crypto` only:** AES-256-GCM data keys wrapped by the master key with owner-bound additional authenticated data, re-wrap rotation, and scrypt (N = 2¹⁷) for passwords. Vault/KMS adapters come later behind the same interface. The master key is backed up separately from the database | §11.2 |
| D50 | The container runtime image has **no npm or build tools**, runs as non-root with a `HEALTHCHECK` and graceful `SIGTERM`, and is multi-arch. Kubernetes manifests and a Helm chart come in R4 following the plan in §7.5, with migrations run by a pre-upgrade Job | §7.2, §7.5 |
