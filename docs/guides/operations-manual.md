# FiberCore OSS — Operations Manual

| Field | Value |
|---|---|
| Document | FC-GUIDE-OPS |
| Applies to | 0.9.0-dev |
| Audience | Whoever runs the server: system administrators, DevOps |
| See also | [Deployment guide](deployment-guide.md), [Security guide](security-guide.md), [Administrator manual](administrator-manual.md) (in-app administration) |

This manual covers the daily running of a FiberCore installation: the command line, health and monitoring, backups and restore, upgrades, data retention and troubleshooting.

---

## 1. The command line

Every command is run with the same `server.js` and reads the same configuration (`.env`, environment, `*_FILE`). On cPanel, run them in the app's terminal after entering its environment.

| Command | What it does |
|---|---|
| `node server.js` or `node server.js start` | Run the server (roles from `FC_ROLE`) |
| `node server.js migrate` | Apply pending database migrations and exit |
| `node server.js config` | Validate the configuration and print it with secrets redacted |
| `node server.js selftest` | Check the bundled SSH and SNMP transports and the encryption, then exit |
| `node server.js health` | Exit 0 if `/health/live` answers (used by container health checks) |
| `node server.js keygen` | Print a new random `FC_MASTER_KEY` |
| `node server.js rotate-key` | Re-wrap every stored secret and backup header under `FC_MASTER_KEY`, opening them with `FC_MASTER_KEY_PREVIOUS` (§4.5). Safe to run while FiberCore runs and to run again. Exit 1 while anything remains |
| `node server.js kms-wrap [--new]` | Wrap the master key read on standard input (or, with `--new`, a new random one) with the external key store in `FC_KMS`, check it unwraps, and print the `kms:…` value for `FC_MASTER_KEY`. Needs no database ([Deployment guide](deployment-guide.md) §10) |
| `node server.js key-status [--check] [--json]` | Show which master key wraps how many values, per table and for the backups. With `--check`, exit 1 while anything is under another key |
| `node server.js setup-token` | Print the first-run setup token (only useful before the first administrator exists) |
| `node server.js reset-password <email>` | Set a temporary password for a user, unlock the account and end their sessions |
| `node server.js collector-keygen` | Print a new remote-collector key as JSON (for `FC_COLLECTOR_KEY_FILE`, e.g. a Kubernetes Secret) and its fingerprint on standard error. Needs no configuration |
| `node server.js sso-disable <key>` | Turn off a single sign-on provider (when it is broken and enforced), so its users can sign in with a password again |
| `node server.js audit-verify [tenant-slug]` | Seal pending audit entries, then check every tenant's audit hash chain. Exit 1 on any problem |
| `node server.js backup [--dir DIR] [--keep N] [--without-telemetry]` | Write an encrypted database dump (needs `pg_dump`) |
| `node server.js backup list` | List the backups in the backup folder |
| `node server.js restore <file> --yes` | Replace the database contents with an encrypted backup (needs `pg_restore`) |
| `node server.js backup-decrypt <file> <out.dump>` | Write the plain `pg_dump` archive, e.g. to restore on another server |
| `node server.js driver-record --host H --user U [--telnet] [--snmp-port 161] [--out FILE]` | Record a real OLT's answers to every read operation of its driver, read-only, with customer data replaced, for a driver fix or certification ([Driver SDK guide](driver-sdk-guide.md) §9). Password in `FC_RECORD_PASSWORD` or `--password-file`. Needs no configuration or database |
| `node server.js driver-replay FILE [--update]` | Replay a recording into the installed driver and show what reads differently |
| `node server.js simulate-olt [--vendor huawei\|zte] [--ssh-port 2222] [--telnet-port N] [--onus N] [--olts N] [--chaos] [--key-dir DIR] [--new-host-key]` | Run a simulated Huawei MA5800 (default) or ZTE C320 (`--vendor zte`) for training and tests (no hardware needed). `--olts N` runs a fleet of N on consecutive ports, for load tests. Its SSH host key is kept in `<data dir>/simulator/` (or `--key-dir`), so a restarted simulator is the same device to FiberCore's pinned key; `--new-host-key` replaces it, after which an administrator clears the OLT's pinned key |

An unknown command prints the list. Exit codes: `0` success, `1` failure, `64` wrong usage, `78` configuration error.

## 2. Health and monitoring

| Endpoint | Use |
|---|---|
| `GET /health/live` | The process answers. Use for liveness probes and the cPanel keep-alive cron |
| `GET /health/ready` | Database reachable within 2 s, migrations done, not shutting down. Use for readiness and load balancers |
| `GET /metrics` | Prometheus text. Protect it with `FC_METRICS_TOKEN` (send `Authorization: Bearer <token>`) or keep it off the public proxy |

Metrics exported in this release:

| Metric | Meaning |
|---|---|
| `fc_build_info{version,node}` | Version running |
| `process_resident_memory_bytes` | Memory |
| `fc_http_requests_total` | Requests served |
| `fc_db_pool_connections{state}` | Pool total / idle / waiting. "waiting" above 0 for long means the pool is too small (`DATABASE_POOL_MAX`) or queries are slow |
| `fc_db_prepared_statements`, `fc_db_parameterised_queries_total{prepared}` | Prepared statements in use (at most 500 per process) and parameterised queries run prepared or not. Most should run prepared; a high `prepared="false"` share means `DATABASE_PREPARE` is off or many one-off queries |
| `fc_collector_relay_calls_total`, `fc_collector_relay_failures_total`, `fc_collector_relay_timeouts_total`, `fc_collector_relay_sessions_total`, `fc_collector_calls_served_total`, `fc_collector_long_polls`, `fc_collector_auth_failures_total` | Device commands sent through remote collectors (in the worker), how many failed or timed out, the sessions opened, the calls handed to collectors and the collectors waiting (in the API). Timeouts rising mean a collector is overloaded or its link is poor |
| `fc_cluster_processes`, `fc_cluster_restarts_total` | With `FC_API_PROCESSES` above 1: the processes the supervisor runs, and how often one died and was restarted. Every other metric then carries a `process` label (`api:0`, `api:1`, …, `jobs`, `supervisor`). Restarts that keep rising mean a process is crashing: check the log for its `child` |
| `fc_snmp_traps_total{outcome}` | Traps received, by outcome |
| `fc_webhook_attempts_total` | Webhook deliveries |
| `fc_audit_write_failures_total` | Must stay 0. Anything else needs investigation |

Suggested alerts: readiness failing for 2 minutes; `fc_audit_write_failures_total` increasing; no new database backup within `FC_DB_BACKUP_HOURS` × 2; disk under 15 % free on the database volume.

**Logs** are JSON lines on standard output (journald, Docker logs, cPanel's app log). `LOG_LEVEL` sets the detail (`info` by default). Passwords, tokens, cookies and API keys are redacted.

**In the application:** the Jobs page shows every device job (sync, discovery, provisioning, backups) with its status and steps; the Alarms page shows OLTs that are unreachable. An OLT that stops answering raises an alarm and an `olt.offline` webhook event.

## 3. Backups

There are three things to protect:

| What | How | Notes |
|---|---|---|
| **The database** | `node server.js backup` (or the scheduler with `FC_DB_BACKUP_HOURS`), or PostgreSQL tools (pgBackRest, WAL-G, the host's own backups) | Everything: inventory, users, audit, configuration history |
| **The master key** (`FC_MASTER_KEY`) | Keep it in a password manager or a sealed envelope, **never next to the backups** | Without it, stored OLT passwords, webhook secrets **and the encrypted backups themselves** cannot be read |
| **The `.env` / environment** | Your configuration management | Small, but needed to rebuild quickly |

### 3.1 Built-in encrypted dumps

```sh
node server.js backup                      # → FC_DATA_DIR/backups/…, keeps the newest FC_DB_BACKUP_KEEP (14)
node server.js backup --without-telemetry  # much smaller; telemetry is re-collected from the OLTs
node server.js backup list
```

The dump is a `pg_dump` archive encrypted with AES-256-GCM under a key sealed by the master key. To run it on a schedule, set `FC_DB_BACKUP_HOURS` (e.g. `24`); only the scheduler leader runs it. Copy the backup folder off the server (rsync, object storage); a backup on the same disk is not a backup.

For `standard` and `large` installs, also use continuous archiving (pgBackRest or WAL-G) to lose at most minutes, not a day.

### 3.2 OLT configuration backups

Separate from the database backups: FiberCore saves each OLT's running configuration every `FC_CONFIG_BACKUP_HOURS` (24 by default; per OLT with `driver_settings.config_backup_hours`) and on demand (**Back up now** on the OLT page). They are kept in the database, compared line by line in the UI, and downloadable as `.cfg` files.

## 4. Restore

### 4.1 Same server or a new server with FiberCore

1. Stop **all** FiberCore processes (every role, every host).
2. Make sure `FC_MASTER_KEY` is the key the backup was made with, or list that key in `FC_MASTER_KEY_PREVIOUS` (then run `rotate-key` after starting).
3. `node server.js restore /path/to/backup.dump.enc --yes`
4. Start FiberCore. Migrations bring an older backup up to the running version.
5. Run `node server.js audit-verify` to confirm the audit chains are intact.

### 4.2 Plain PostgreSQL restore

```sh
FC_MASTER_KEY=… node server.js backup-decrypt backup.dump.enc backup.dump
pg_restore --no-owner --role=fibercore -d fibercore backup.dump
```

### 4.3 Practise

Restore a backup into a scratch database once a month (`DATABASE_URL` pointing at the scratch database, then `restore`, then start a second instance on another port and sign in). A backup that was never restored is a hope, not a backup.

### 4.4 Lost master key

The database still restores, and everything works except what was encrypted: OLT passwords and SNMP communities, webhook secrets, TOTP secrets. Set a new key, then re-enter each OLT's credentials (OLT → Edit), rotate each webhook's secret, and ask users with two-step sign-in to set it up again (an administrator can reset it). Encrypted backups made with the old key cannot be read. (While you still have the old key, rotate instead: §4.5.)

### 4.5 Rotating the master key

Rotation replaces the master key without re-entering any secret: only the wrapped data keys change (FC-P10-013).

1. `node server.js keygen`, and store the new key next to the old one.
2. **Several hosts or replicas only:** first add the new key as `FC_MASTER_KEY_PREVIOUS` everywhere (the old key stays in `FC_MASTER_KEY`) and restart them all, so every process can open both.
3. Set `FC_MASTER_KEY` to the new key and `FC_MASTER_KEY_PREVIOUS` to the old one. Restart.
4. `node server.js rotate-key` (Kubernetes: `kubectl exec deploy/<release>-fibercore-api -- node server.js rotate-key`). It re-wraps the database values and the backup headers in `FC_DATA_DIR/backups`, and writes `system.master_key_rotated` to each tenant's audit trail.
5. `node server.js key-status --check` must say that every value uses the current key.
6. Remove `FC_MASTER_KEY_PREVIOUS` and restart.

**With an external key store** (`FC_KMS`), the same steps apply with wrapped values: in step 1, `node server.js keygen | node server.js kms-wrap` prints the new key already wrapped (keep the plain key offline only if your policy wants a break-glass copy), and the old `kms:…` value becomes `FC_MASTER_KEY_PREVIOUS`. Rotating the key store's own key (Vault `transit/keys/<k>/rotate`, AWS automatic rotation, a new Google or Azure key version) needs nothing from FiberCore: values wrapped with older versions still unwrap while the service keeps them. Run `kms-wrap` on the plain key again to move to the newest version.

Keep the old key for as long as you keep backup copies made before step 4 elsewhere. If the old key leaked, also change the OLT passwords and rotate the webhook secrets: rotation protects new copies of the database, not the ones already taken.

## 5. Upgrades

1. Read the release notes and take a backup (§3).
2. Replace the release files (cPanel: extract over the folder; systemd: replace `/opt/fibercore`; Docker: new image).
3. Restart. Migrations run at start under an advisory lock; with several processes, one migrates and the others wait.
4. Check `/health/ready`, sign in, open the Jobs page.

Migrations only add (expand/contract), or drop columns no released code reads, so the previous version still runs on the new schema: rolling restarts are safe, and **rolling back means deploying the previous release** — the schema is never rolled back. A migration that was already applied must never be edited; the server refuses to start if a checksum changes.

For split roles, run `node server.js migrate` once from the pipeline, with `FC_MIGRATE_ON_START=false` on the services. They wait (up to 10 minutes) until the schema they need is there, so the order does not matter. On Kubernetes the Helm chart does this for you: `helm upgrade` runs the migration Job first (deployment guide §8).

## 6. Data retention

Telemetry is stored in time partitions that are created and dropped automatically by the scheduler:

| Data | Kept |
|---|---|
| Raw ONU optical and traffic samples | 7 days |
| Raw PON, OLT health and uplink samples | 30 days |
| Hourly ONU rollups | 13 months |
| Hourly PON and OLT rollups | 25 months |
| Daily ONU rollups | 5 years |
| Daily PON and OLT rollups | forever |
| Device events (traps, state changes) | 90 days |
| ONU state history | 400 days |

The values are in `ops.partition_policy`. Inventory, the audit log, jobs and configuration history are not dropped by partitions.

## 7. Scaling

| Sign | Action |
|---|---|
| CPU of one process high; many OLTs | Move from `small` to `standard` (`FC_TIER`), give the database more memory |
| Polling falls behind (sample gaps on charts), or jobs wait long in the Jobs page | Polls are jobs. Raise `FC_WORKER_CONCURRENCY` (jobs at once per worker; default 2 / 8 / 32 by tier), then run more processes with `FC_ROLE=worker`. `fc_jobs_running` at the limit for long means the workers are full |
| SNMP traps from many OLTs | A process with `FC_ROLE=poller` receives traps (or a collector next to the OLTs) |
| OLTs on networks the core cannot reach | Run a collector there and pick it on those OLTs (deployment guide §9). One collector runs up to 64 device commands at once; split very large sites over several collectors |
| API slow while polling, `fc_db_pool_connections{state="waiting"}` above 0 | Run the API in its own process (`FC_ROLE=api`) and the workers in another, as at 500 OLTs ([FC-P10-006](../phase-10/06-load-test.md)) |
| Many API users | Run more `FC_ROLE=api` behind the proxy |

Several processes need no extra infrastructure: jobs and poll assignments are leased in PostgreSQL, and the scheduler is a single leader elected through an advisory lock (failover in well under a second).

## 8. Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| Exits at start with code 78 | Configuration | Read the listed problems; `node server.js config` |
| `rotate-key` reports values FAILED with "no master key with id …" | They were sealed with a key that is in neither `FC_MASTER_KEY` nor `FC_MASTER_KEY_PREVIOUS` (often a restored older backup) | Add that key to `FC_MASTER_KEY_PREVIOUS` and run it again; if the key is lost, re-enter those secrets (§4.4) |
| Exits at start with code 69, "the key store … could not be reached" | The external key store is down or unreachable (network, DNS, TLS); FiberCore retried for about 15 s | Restore access to the service; the supervisor starts FiberCore again. Running processes are not affected |
| Exits at start with code 78, "the master key could not be unwrapped", with the service's reason (HTTP 403, `AccessDeniedException`, `permission denied`) | FiberCore's identity may not use the key, the key was disabled or deleted, or `FC_MASTER_KEY` was wrapped with another key | Grant encrypt and decrypt on the key to the identity in the message; check `FC_KMS_KEY`; `node server.js config` repeats the check |
| `key-status` lists a column "no module declares" | A sealed column holds values the rotation cannot reach | Report it as a bug; keep the old key until it is fixed |
| "PostgreSQL 15 or newer is required" | Old database server | Upgrade, or use an external PostgreSQL in `DATABASE_URL` |
| "superuser" refused | App connects as a superuser | Create a normal owner role (deployment guide §6) |
| "applied migration … changed" | A migration file was edited | Restore the original file; add a new migration instead |
| UI loads but live updates do not | Proxy drops WebSocket | Fine: it falls back to long-polling. Fix the proxy (`Upgrade` headers) for less latency |
| Polling stops at night on cPanel | Passenger idle shutdown | Add the keep-alive cron (deployment guide §5) |
| OLT "unreachable" | Firewall, wrong credentials, SSH host key changed | Jobs page → the failed sync job shows the error. For `host_key_mismatch`, confirm the OLT really changed (e.g. a board swap), then clear the stored key (`DELETE /api/v1/olts/{id}/ssh-host-key`) and sync again |
| No traps arrive | UDP 162 not open, wrong trap destination on the OLT, cPanel | Check `fc_snmp_traps_total`; set `FC_SNMP_TRAP_PORT`; use a collector |
| Jobs of an OLT fail with "Collector … is offline" | The OLT is reached through a collector that has not called in for 3 minutes | Administration → Collectors shows when it was last heard from. Check the collector's log and its outbound HTTPS to the core. "cannot poll OLTs" means it runs an older release: upgrade it |
| Jobs fail with "Collector … has not enrolled its key", or the collector logs `HTTP 401` with `no_signature` or `not_enrolled` | A collector of an earlier release, or one that has not started since its token was renewed | Upgrade it to the core's release and restart it; it enrolls at start (FC-P10-012) |
| The collector logs "the core has another key for this collector" | It lost its key (a new machine, an emptied `FC_DATA_DIR`), or someone else enrolled first with its token | Administration → Collectors → **New token**, and start the collector with the new token. If you did not expect this, treat the old token as leaked |
| The collector logs `clock_skew` | Its clock is more than 5 minutes off and it could not correct for it | Run NTP on the collector host |
| "The collector did not answer in time" | Collector overloaded or its link to the core is slow | `fc_collector_relay_timeouts_total`; the collector's `calls_failed` in its heartbeat statistics |
| Webhook endpoint disabled | Receiver failed for 24 h | Fix the receiver, then re-enable the endpoint in Administration → Webhooks (an event `webhook.disabled` was sent) |
| A user is locked out | 5 wrong passwords in a row | The lock lasts 1 minute, doubling with each further wrong password up to 60 minutes. To unlock at once, `node server.js reset-password <email>` (sets a temporary password) |
| Nobody can sign in as administrator | Forgotten password | `node server.js reset-password <email>` on the server |
| Audit check fails | Tampering or a database restored partially | `node server.js audit-verify` names the tenant and entry; investigate before anything else |
