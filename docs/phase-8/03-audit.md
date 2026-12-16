# FiberCore OSS — Phase 8, Module 3: Audit

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-003 |
| Phase     | 8 — Backend modules (module 3 of 8, FC-P7-001 §15) |
| Status    | **Approved 2026-12-16** (D64–D69) |
| Date      | 2026-12-16 |
| Inputs    | SRS FR-AUD-001…006; database design FC-P3-001 (`audit` schema, 020_audit.sql, partition policy); API design FC-P4-001 §11–12; D51–D63 |
| Code      | [`server/src/modules/audit/`](../../server/src/modules/audit/), [`server/src/platform/partitions.ts`](../../server/src/platform/partitions.ts); migration [`server/migrations/220_audit.sql`](../../server/migrations/220_audit.sql); tests [`server/test/audit.test.ts`](../../server/test/audit.test.ts) |
| Next      | Module 4 — Inventory (sites, OLTs, boards, ports, ONUs, encrypted device credentials) |

---

## 1. Summary

The audit module answers **who did what, when, from where, and what changed**. Its record cannot be changed quietly afterwards.

| Capability | How |
|---|---|
| Every change is recorded (FR-AUD-001) | Every `POST`, `PUT`, `PATCH` and `DELETE` to the API is recorded with its outcome. That includes requests refused for lack of permission (`denied`) and requests that failed (`failure`), each with its error code. An entry holds the actor (user or API key, with the email or key name kept even if the account is later deleted), the action, the target, before→after values of changed fields, IP address, user agent and request ID |
| Security events (FR-AUD-006) | Sign-in success and failure (with the reason), lockout, attempts while locked or disabled, two-step verification success and failure, and refresh-token reuse. Recorded in the same database transaction as the event itself |
| Secrets never logged | Values under keys like `password`, `secret`, `token`, `community` and `api_key` are replaced with `[redacted]` at any depth. Device commands are masked after `password`, `community`, `key` and similar words |
| Device commands (FR-AUD-002) | `recordDeviceCommand()` is ready for the driver runtime (module 5), and `GET /device-commands` lists the entries |
| Tamper evidence (FR-AUD-003) | Entries are append-only: a database trigger refuses `UPDATE` and `DELETE`, even for the database owner. Every few seconds they are sealed into a SHA-256 hash chain per tenant. Verification is available through the API (`GET /audit-entries/verify`) and the CLI (`node server.js audit-verify`). It detects changed content, missing entries and a cut-off end |
| Search and export (FR-AUD-004) | Filter by actor, action (also by prefix: `auth.*`), outcome, target, request ID and time range, newest first, with signed cursors. Export as CSV or JSON, streamed, up to 1 million rows per file |

Built-in roles: **auditor** and the administrator roles can read the log (`audit:read`). Nobody can edit it through the application.

### 1.1 A platform gap fixed on the way

The partitioned tables (`audit.*`, telemetry, events, webhook deliveries) had no partitions until something called `fc.maintain_partitions()`, and nothing did yet. The first insert into any of them would have failed. Partitions are now created when every process starts (serialised by an advisory lock) and hourly by the scheduler leader (§5).

### 1.2 What was built and checked

- 12 new tests; the suite is now 93/93 against PostgreSQL with RLS. They cover:
  - action naming and redaction;
  - the setup entry;
  - the exact sequence of sign-in security events;
  - a create, an update with field changes, a refusal (403) and a failure (400);
  - that a reset password never appears in the log;
  - sealing (gap-free `seq` from 1) and verification;
  - append-only enforcement against the database owner;
  - filters, pagination, permissions and tenant isolation;
  - CSV and JSON export;
  - device-command redaction;
  - **tampering:** an attacker who disables the trigger and edits a row is caught at that row, restoring the row verifies again, and a deleted row or a deleted tail are both caught.
- End-to-end on the built `server.js`: the running server seals the chain by itself, and `server.js audit-verify` reports `ok`.
- `verify.sh` passes in full: 93/93 tests, 12/12 end-to-end checks, and the container image (252 MB, runs as `node`) with the Compose stack healthy and the app connecting as a non-superuser.

## 2. Endpoints

| Method & path | Permission | Notes |
|---|---|---|
| `GET /audit-entries` | `audit:read` | Filters: `actor_id`, `actor_type`, `action` (exact or `prefix*`), `outcome`, `target_type`, `target_id`, `request_id`, `from`, `to`; `limit`, `cursor` |
| `GET /audit-entries/export?format=csv\|json` | `audit:read` | Same filters; streamed download; CSV cells that start with `=`, `+`, `-` or `@` are prefixed with `'` so spreadsheets do not run them as formulas |
| `GET /audit-entries/verify[?from_seq=]` | `audit:read` | `{ok, checked, first_seq, last_seq, bad_seq, reason, unsealed}` |
| `GET /device-commands` | `audit:read` | Filters: `olt_id`, `job_id`, `status`, `from`, `to` |

CLI: `node server.js audit-verify [tenant-slug]` seals pending entries, checks each tenant and exits 1 if any chain is broken. It suits a cron job or monitoring check.

## 3. How entries are written (D64)

1. **The HTTP hook** records every state-changing request after its handler has run, using the request's principal, outcome and route. An action name comes from the route (`POST /users` → `user.create`, `PUT /users/{id}/roles` → `user.roles.set`, `POST /onus/{id}/reboot` → `onu.reboot`) unless the route names it. Handlers add detail with `note(req, …)`, for example the field changes of an update.
2. **Services record events themselves** where the HTTP view is not enough: sign-in, MFA and refresh (routes marked `audit: false`), and the CLI password reset (actor `system`, label `cli`). These entries are written in the same transaction as the event.
3. **Domain modules** (inventory onwards) call `recordAudit(tx, …)` inside their own transactions, so an entry can never be lost when the change is saved.

Trade-off of (1): the hook writes after the handler's transaction has committed. If the database fails in between, the change is kept and its entry is lost. This is logged as an error and counted in `fc_audit_write_failures_total`, so it can be alerted on. Step (3) closes this gap for every device and inventory change.

A failed sign-in for an email that does not exist has no tenant to attribute it to, so it is not in any tenant's log. Rate limits and the server log cover it (D69).

## 4. The hash chain (D65, D66)

- Writers insert rows unsealed, with no global lock, so writes do not slow each other down.
- The **sealer** runs on the scheduler leader every 5 seconds (`FC_AUDIT_SEAL_MS`). For each tenant it locks the chain head and gives each new row the next `seq`:

  ```text
  hash(n) = SHA-256( hash(n-1) || audit.canonical(row n) )      with hash(0) = empty
  ```

- The chain follows `seq`, the order of sealing, **not** `occurred_at`. A transaction that commits late can therefore never invalidate rows already sealed.
- `audit.canonical()` is defined in SQL ([220_audit.sql](../../server/migrations/220_audit.sql)). It is the jsonb text of a fixed object with time as integer microseconds, so an auditor can recompute the chain with `psql` alone, without trusting the application.
- **Verification** walks `seq` in order and reports the first problem:
  - `entry content was changed`;
  - `previous hash does not match`;
  - `entry missing from the chain`;
  - `entries at the end of the chain are missing` (checked against `audit.chain_head`).
- `from_seq` starts a check after a range that was archived and dropped (FR-AUD-005, R2). The first row checked is then anchored on its stored previous hash.
- **External anchors.** Someone with full database rights could in principle rewrite the whole chain from some point onwards. Each sealing run therefore logs `audit chain sealed` with the tenant, `seq` and hash. A log shipped off the server (syslog, journald, a log service) keeps anchors that the database administrator cannot change. Comparing them with `audit.chain_head` exposes a rewrite.

## 5. Platform additions (D67)

- `maintainPartitions(db)` creates the current and upcoming partitions for every table in `ops.partition_policy` and drops expired ones. It runs at every start, under an advisory lock, and hourly on the leader.
- `ModuleContext.periodic(name, everyMs, fn)` registers cluster-wide periodic work. It runs only on the scheduler leader, and a slow run is never overlapped by the next. The sealer, node pruning and partition maintenance use it. On cPanel (one process with all roles) that process is the leader.

## 6. Retention (D68)

`audit.entry` is kept indefinitely for now: its partition policy has no retention. FR-AUD-005 (configurable retention, default 400 days, archive to S3 or syslog before dropping) is an R2 item. It drops whole monthly partitions after archiving them, never single rows, and `from_seq` verification already supports the result. `audit.device_command` keeps 400 days, per the existing policy.

## 7. Decisions requested

| # | Decision |
|---|---|
| D64 | Audit entries come from three sources: an HTTP hook for every non-GET API request (including denied and failed ones), services for security events (in their transaction), and domain modules via `recordAudit(tx)` in their transaction. Write failures in the hook are logged and counted (`fc_audit_write_failures_total`). |
| D65 | The hash chain follows the sealer-assigned `seq`, not `occurred_at`; the canonical form and verification are defined in SQL (`audit.canonical`, `audit.seal`, `audit.verify`) and exposed through the API and the `audit-verify` CLI. |
| D66 | Each sealing run logs the chain head (tenant, seq, hash) as an external anchor against a full rewrite by a database administrator. |
| D67 | Partition maintenance runs at every start and hourly on the leader; `ModuleContext.periodic` provides leader-only periodic tasks. |
| D68 | Audit entries are kept indefinitely until R2 archive-then-drop (FR-AUD-005); device commands 400 days. |
| D69 | Sign-in failures for unknown emails are not written to any tenant's audit log (no tenant to attribute them to); they are rate-limited and visible in the server log. |
