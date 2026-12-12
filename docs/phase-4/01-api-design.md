# FiberCore OSS — Phase 4: API Design

| Field     | Value                                                                     |
|-----------|---------------------------------------------------------------------------|
| Document  | FC-P4-001                                                                 |
| Phase     | 4 — API design                                                            |
| Status    | **Awaiting approval**                                                     |
| Date      | 2026-12-12                                                                |
| Inputs    | SRS FC-P2-001 v1.1, database design FC-P3-001, decisions D1–D22           |
| Artifacts | `openapi/fibercore-v1.yaml` (OpenAPI 3.1 contract), `openapi/redocly.yaml` (lint rules), `examples/verify-webhook.{mjs,php}` |
| Next      | Phase 5 — Driver design                                                   |

---

## 1. Summary

The API contract is a **machine-checked OpenAPI 3.1 document** covering the MVP surface.

| Item | Result |
|---|---|
| Operations | **81** (MVP plus selected R2 operations, marked `x-release`) |
| Schemas / parameters | 73 / 53 |
| Lint (Redocly `recommended` + stricter rules) | **valid, 0 errors, 0 warnings** |
| Every operation declares its permission (`x-permission`) | 81 / 81 |
| SDK generation check | `openapi-typescript` generates 4,784 lines of types; a sample client typechecks under `tsc --strict` |
| Webhook signature verification | Reference implementations in Node.js and PHP, with self-tests passing (valid, tampered, rotated secret, replay) |

The rest of the API (users and roles, tenants, ODN/maps, collectors, notifications, reports, audit, settings, ACS) follows the same conventions. It is listed in the endpoint catalogue (§12) and gets added to the OpenAPI file in the release that implements it.

**How the contract is maintained.** In code, routes are declared with TypeBox schemas and the OpenAPI document is **generated** from them (D8). This hand-written file is the target. CI fails if the generated document is not backward-compatible with it, checked with `oasdiff` breaking-change detection.

---

## 2. Design principles

1. **One API for everyone.** The dashboard, the CLI, the mobile technician view and third-party systems all use `/api/v1`. There are no hidden endpoints (FR-API-001). The UI build gets its client from the same generated SDK that integrators use.
2. **Resource-oriented, with explicit actions.** Nouns for resources. Operations that aren't CRUD and change device state are **POST sub-resources with a verb** (`POST /onus/{id}/reboot`). They don't hide inside `PATCH`, because a reboot isn't a field update. They return jobs and need their own permissions and audit trail.
3. **Async for anything that touches a device.** A device operation takes 1–30 s and can partly fail. It always runs as a job (§7) with idempotency, dry-run and optional synchronous waiting.
4. **Typed and explicit beats generic.** Filters are explicit query parameters, and each one is backed by an index. There is no free-form filter language (§5.3).
5. **Stable error codes.** Clients branch on `code`, not on message text (§6).
6. **Additive evolution.** New fields and endpoints don't break `v1`. Clients must ignore unknown fields (§11).

---

## 3. Protocol conventions

| Topic | Convention |
|---|---|
| Base path | `/api/v1` (prefixed by `BASE_PATH` when FiberCore is served under a sub-path) |
| Transport | HTTPS (TLS 1.2+). HTTP is only allowed on loopback, or behind a TLS-terminating proxy with `TRUST_PROXY` configured |
| Media types | Requests and responses `application/json; charset=utf-8`. `PATCH` accepts `application/merge-patch+json` (RFC 7396) or `application/json` with the same semantics. Errors use `application/problem+json`. Webhooks use `application/cloudevents+json` |
| Field naming | `snake_case`, the same as the database and the webhook payloads, so there is no mapping layer. Precedent: Stripe and GitHub. SDKs keep the names as they are |
| IDs | UUIDv7 strings. Human refs (`INC-1042`) are additional fields, never keys |
| Time | RFC 3339 UTC (`2026-12-12T09:30:00Z`). Clients localize |
| Numbers | Optical power in dBm as decimals, rates in bps as integers, percentages 0–100 |
| Nullability | Absent and `null` are distinct on `PATCH`: absent means unchanged, `null` means clear |
| Unknown request fields | **Rejected** with 400 `validation_failed` (`additionalProperties: false`), so typos never silently do nothing |
| Unknown response fields | Clients **must ignore** them, because new fields are added within `v1` |
| Compression | `gzip` / `br` when the client sends `Accept-Encoding` |
| Request IDs | Every response has `X-Request-Id`. A client-supplied `X-Request-Id` (≤ 128 chars) is used when present and shows up in the audit log and server logs |
| Max body size | 1 MiB by default (bulk/import endpoints: 20 MiB) |

---

## 4. Authentication and authorization

### 4.1 Credential types

| Credential | Who | Format | Lifetime |
|---|---|---|---|
| **Access token (JWT)** | UI users, OAuth2 clients | `Authorization: Bearer eyJ…`. Signed **EdDSA (Ed25519)**, `kid` header, public keys at `/.well-known/jwks.json` | 15 min |
| **Refresh token** | UI users | Opaque, 256-bit. Browsers: `HttpOnly; Secure; SameSite=Strict` cookie, `Path=/api/v1/auth`. Other clients: response body | 14 days, rotated on every use |
| **API key** | Integrations | `fc_live_<prefix>_<secret>` or `fc_test_…`, sent as `Authorization: Bearer` or `X-API-Key`. Stored as prefix + SHA-256 of the secret. The prefix allows lookup without scanning, and the format lets secret scanners (GitHub, GitLab) recognize leaked keys | Until revoked or expired |
| **OAuth2 client credentials** (R2) | Machine-to-machine | `POST /oauth/token`, returns a JWT | Per client (default 1 h) |

**Access-token claims:** `sub`, `tid` (tenant), `typ` (`user` / `oauth_client`), `sid` (session), `amr` (`pwd`, `mfa`), `iat`, `exp`, `jti`.

Permissions are **not** embedded in the token. They're resolved per request from a cache with a 30 s TTL, invalidated on role change. That way revoking a role takes effect within seconds rather than when the token expires.

### 4.2 Browser session flow

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (SPA)
    participant A as FiberCore API
    B->>A: POST /auth/login {email, password}
    alt MFA enabled
        A-->>B: 200 {status: mfa_required, challenge_token}
        B->>A: POST /auth/mfa/verify {challenge_token, code}
    end
    A-->>B: 200 {access_token, expires_in} + Set-Cookie refresh (HttpOnly)
    Note over B: access token held in memory only
    B->>A: GET /onus (Authorization: Bearer …)
    A-->>B: 200
    B->>A: POST /auth/refresh (cookie + X-Requested-With: fibercore)
    A-->>B: 200 new access token + rotated cookie
    Note over A: reuse of a rotated refresh token ⇒ whole session revoked (FR-IAM-002)
```

**CSRF protection:** the only endpoints that act on cookies are `/auth/refresh` and `/auth/logout`. They need `SameSite=Strict` **and** the custom `X-Requested-With` header, which a cross-site form can't set. Everything else authenticates with the bearer header, so it can't be the target of a CSRF attack.

### 4.3 Authorization model

- **Permissions** are `resource:action` keys, for example `onu:provision`, `olt:sync`, `webhook:write`. Each operation declares exactly one in `x-permission`. A CI check fails the build if any route lacks one (FR-IAM-014).
- **Scopes:** a role assignment can be limited to sites or OLTs. A scoped user listing `/onus` only sees ONUs in their scope, and acting on an out-of-scope ONU returns **404, not 403**, so the existence of resources outside your scope isn't revealed.
- **403** is used only when the resource is visible but the action isn't permitted (for example a NOC operator trying to delete).
- **API keys and OAuth clients** carry an explicit `scopes` list, which must be a subset of the creator's permissions when created. The effective permission is the intersection.
- The **permission catalogue** is code-defined and exposed at `/auth/me` (effective permissions), so UIs can hide actions (FR-UI-007).

---

## 5. Collections

### 5.1 Envelope

```json
{
  "data": [ { "id": "…", "…": "…" } ],
  "page": { "next_cursor": "eyJ0IjoiMjAyNi0xMi0xMlQwOTozMDowMFoiLCJpIjoiMDE5M…", "has_more": true }
}
```

Single resources are returned bare (no envelope). Long-running operations return a **Job** (§7).

### 5.2 Cursor pagination

- `limit`: default 50, max 500. `cursor` is opaque (base64url of the sort key(s) + id, HMAC-signed so it can't be tampered with).
- Keyset pagination means stable results while data changes and constant cost at any depth. Offset pagination would cost O(n) on deep pages at 100k ONUs.
- `page.total_estimate` is included only where it's cheap (planner estimate or small filtered sets). Exact totals on huge tables aren't offered.

### 5.3 Filtering, sorting, fields

- **Explicit parameters per collection**, for example `GET /onus?olt_id=…&oper_state=los,offline&signal_level=critical`.
  - Arrays are comma-separated (`style: form, explode: false`), meaning "any of".
  - Different parameters are combined with AND.
  - Time ranges use `from` / `to`.
- **Why not a generic filter language** (`filter[field][op]=…`, OData, RSQL):
  - (a) Every exposed filter has a matching index, which keeps NFR-PERF targets achievable.
  - (b) SDKs get typed method parameters.
  - (c) Validation is exact.
  - (d) Under row-level security, only some operators can use indexes (FC-P3 §5.3). A free-form language would allow unindexable queries that look fine in testing and fall over at scale.
- **Fuzzy text** goes through `GET /search?q=` (the search projection, D20).
- **Sorting:** `sort=-onu_rx_dbm` with an allow-list per collection.
- **Includes:** `include=latest,model` embeds related data to avoid N+1 round trips. The allow-list is per endpoint.

### 5.4 Business-system lookups

`external_ref`, `serial_number` and `mac_address` are exact-match filters on `/onus`, all backed by unique indexes:

```http
GET /api/v1/onus?external_ref=CUST-10442&include=latest
```

This is the main pattern for billing and CRM: they don't need to store FiberCore IDs.

---

## 6. Errors

All errors are **RFC 9457 Problem Details**:

```json
{
  "type": "urn:fibercore:problem:capability_not_supported",
  "title": "Operation not supported by this device",
  "status": 422,
  "code": "capability_not_supported",
  "detail": "factory_reset is not supported on ZTE C320 firmware V2.1.0 without an ACS.",
  "instance": "/api/v1/onus/0193…/factory-reset",
  "request_id": "req_8KQ2…"
}
```

- `code` is **stable** and documented. `title` and `detail` are human-readable, localizable and may change.
- `type` is a URN (`urn:fibercore:problem:<code>`). It doesn't depend on a domain and stays valid for self-hosted installs. Docs map each URN to a page.
- **Validation** errors list each field as a JSON Pointer: `errors: [{ "path": "/services/0/vlan", "code": "out_of_range", "message": "…" }]`.
- **Device errors** include `device.step` and a redacted `device.response_excerpt`, so operators see what the OLT said (NFR-USE-002).

### 6.1 Error catalogue (initial)

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `validation_failed` | Schema or field validation failed (see `errors[]`) |
| 400 | `invalid_cursor` | Cursor tampered with or expired |
| 401 | `unauthenticated` | Missing or invalid credentials |
| 401 | `token_expired` | Access token expired (refresh and retry) |
| 401 | `mfa_required` | Operation needs an MFA-verified session |
| 403 | `permission_denied` | Lacks the permission for a visible resource |
| 404 | `not_found` | Doesn't exist or isn't visible |
| 409 | `conflict` | Generic state conflict |
| 409 | `duplicate_identifier` | SN / MAC / external_ref already used |
| 409 | `onu_busy` | Another job is in progress for this ONU |
| 409 | `olt_unreachable` | OLT is unreachable. The write was refused rather than queued indefinitely |
| 409 | `idempotency_in_progress` | The same Idempotency-Key is still being processed |
| 409 | `job_not_cancellable` | Job already finished |
| 412 | `version_mismatch` | `If-Match` failed (someone else changed it) |
| 422 | `capability_not_supported` | Driver, model or ACS can't perform the operation |
| 422 | `template_incompatible` | Template doesn't fit the ONU model or technology |
| 422 | `resource_exhausted` | No free ONU-ID / service-port / splitter port |
| 422 | `idempotency_key_reused` | Same key, different request body |
| 422 | `quota_exceeded` | Tenant quota (OLTs/ONUs) reached |
| 429 | `rate_limited` | Retry after `Retry-After` |
| 429 | `device_rate_limited` | Per-OLT live-read budget exhausted |
| 502 | `device_error` | The device rejected a command (see `device`) |
| 503 | `unavailable` | Dependency down (database/queue), or the node is draining |
| 504 | `device_timeout` | The device didn't respond in time |

Device failures inside a **job** don't turn into HTTP errors on later reads. The job ends `failed` / `rolled_back`, and its `error` field holds the Problem.

---

## 7. Asynchronous operations (jobs)

### 7.1 Contract

| Aspect | Behaviour |
|---|---|
| Response | `202 Accepted`, `Location: /api/v1/jobs/{id}`, body = Job |
| Synchronous convenience | `?wait=N` (≤ 60 s) holds the request open. If the job finishes in time the response is **200** with the finished Job, otherwise 202. A billing system can call `POST /onus/{id}/suspend?wait=30` and get the outcome in one request |
| Dry run | `?dry_run=true` returns **200** with `job.dry_run = true` and the full `plan`: ordered steps, rendered vendor commands for CLI drivers, and compensating commands. Nothing is saved or sent to the device (FR-DRV-006) |
| Idempotency | `Idempotency-Key` header (§8) |
| Progress | `GET /jobs/{id}` (also with `wait` for long polling), WebSocket topic `job.<id>`, webhooks `job.succeeded` / `job.failed` |
| Terminal states | `succeeded`, `succeeded_with_warnings`, `failed`, `rolled_back`, `cancelled` |
| Result | `job.result`, specific to the kind (`{ "onu_id": … }` for provisioning) |
| Per-OLT serialization | Writes to one OLT run one at a time. A queued job shows `status: queued` until its turn |
| Unreachable OLT | Write requests are refused immediately (409 `olt_unreachable`) instead of piling up in a queue the operator can't see |

### 7.2 Provisioning sequence

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (UI / billing)
    participant API as API
    participant DB as PostgreSQL
    participant Q as Queue
    participant W as Worker
    participant D as Driver → OLT
    C->>API: POST /onus?wait=20 (Idempotency-Key: K)
    API->>DB: tx: check key K, insert ONU (provisioning), job (queued), outbox
    API->>Q: enqueue job (OLT-serialized group)
    W->>Q: take job
    W->>D: build plan from intent (allocate ONU-ID, GEM, service-port)
    loop each step
        W->>D: apply step
        D-->>W: ok / error
    end
    alt any step failed
        W->>D: run compensations in reverse
        W->>DB: job rolled_back, ONU failed, outbox job.failed
    else
        W->>D: verify (read back state)
        W->>DB: job succeeded, ONU provisioned, outbox onu.provisioned
    end
    API-->>C: 200 Job (finished within wait) — or 202 if still running
```

---

## 8. Idempotency and concurrency

- **`Idempotency-Key`** is accepted on every POST that creates resources or runs device actions. It is **required** for `POST /onus`, the ONU actions and bulk operations when called with an API key or OAuth client. For browser sessions the UI generates one automatically.
  - Stored for 24 h with a hash of the request.
  - Same key + same body → the original response is replayed (`Idempotent-Replayed: true`).
  - Same key while the first request is still running → 409 `idempotency_in_progress`.
  - Same key + different body → 422 `idempotency_key_reused`.
- **Optimistic concurrency:** each resource has a `version`, exposed as `ETag: W/"<version>"`. `PATCH` and `DELETE` accept `If-Match`, and a mismatch returns 412 `version_mismatch`. The UI always sends `If-Match`. Integrations may leave it out (last write wins) for simplicity.
- **Per-ONU guard:** a second device job for the same ONU while one is running returns 409 `onu_busy`. Bulk jobs queue rather than fail.

---

## 9. Rate limiting

| Bucket | Default | Key |
|---|---|---|
| Authenticated API | 600 req/min, burst 100 | per credential |
| Tenant total | 3,000 req/min | per tenant (quota-configurable) |
| Auth endpoints | 10 attempts/min/IP, and lockout per account (FR-IAM-011) | IP + account |
| Live device reads (`/diagnostics`) | 30/min per OLT | per OLT, protecting device CPU |
| Bulk operations | 5 concurrent parent jobs | per tenant |

Responses carry the IETF `RateLimit` and `RateLimit-Policy` headers. A 429 includes `Retry-After`. The store is Redis when available, otherwise in-memory (single process only, D2).

---

## 10. Real-time and webhooks

### 10.1 One event envelope everywhere

Webhooks, WebSocket messages and SSE all carry the same **CloudEvents 1.0** JSON (schema `CloudEvent`):

```json
{
  "specversion": "1.0",
  "id": "0193a1c2-…",
  "source": "/fibercore/9f2c…/tenants/0193…",
  "type": "onu.offline",
  "time": "2026-12-12T09:31:07Z",
  "subject": "onus/0193b7d0-…",
  "tenantid": "0193…",
  "sequence": "42",
  "datacontenttype": "application/json",
  "data": {
    "kind": "onu_status",
    "onu": { "id": "0193b7d0-…", "serial_number": "HWTC1A2B3C4D", "external_ref": "CUST-10442",
             "olt_id": "…", "pon_port_id": "…" },
    "oper_state": "los",
    "previous_state": "online",
    "cause": "los",
    "incident_id": "0193c…"
  }
}
```

- `sequence` increases monotonically per subject, so receivers can drop stale events delivered out of order.
- `data.onu.external_ref` is always included, so a billing or CRM system can act without a lookup.
- `incident_id` links individual ONU events to the correlated incident. A receiver can suppress per-customer notifications and send one area-outage notice instead.

### 10.2 Event catalogue (v1)

| Group | Types |
|---|---|
| Required by the brief | `onu.online`, `onu.offline`, `onu.deleted`, `onu.provisioned`, `onu.rebooted`, `onu.signal.warning`, `onu.signal.critical`, `olt.online`, `olt.offline`, `configuration.changed`, `alarm.created`, `alarm.cleared` |
| Additional | `onu.discovered`, `onu.suspended`, `onu.resumed`, `onu.service.changed`, `onu.updated`, `onu.drift.detected`, `alarm.acknowledged`, `incident.created`, `incident.updated`, `incident.cleared`, `job.succeeded`, `job.failed`, `fibercore.ping` |

`GET /event-types` returns the catalogue with schema references. New types are additive. Subscriptions using `onu.*` receive new `onu.` types automatically, so receivers must ignore types they don't know.

### 10.3 Webhook delivery

| Aspect | Specification |
|---|---|
| Signature header | `FiberCore-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. During rotation there's a second `v1=` for the overlapping secret |
| Other headers | `FiberCore-Event-Id`, `FiberCore-Delivery-Attempt`, `Content-Type: application/cloudevents+json`, `User-Agent: FiberCore-Webhooks/<version>` |
| Receiver checks | Constant-time compare, timestamp within ±5 min (replay protection), dedupe on `id` |
| Success | Any 2xx within the timeout (default 10 s) |
| Retries | Exponential back-off with jitter: ~10 s, 30 s, 2 min, 10 min, 30 min, 1 h, then hourly up to 24 h. Then `dead`. Redeliver manually through the API or UI |
| Auto-disable | After 24 h of continuous failure, the endpoint becomes `disabled_failing` and the tenant admins are notified |
| Ordering | At-least-once, in order per subject on a best-effort basis. Use `sequence` for strict ordering |
| SSRF guard | Private, loopback and link-local targets are blocked unless an admin enables `allow_private_target`. DNS is re-resolved and checked on every attempt (FR-WHK-009) |

Reference verifiers are tested and shipped in `examples/`:

```js
// examples/verify-webhook.mjs (Node 22+)
verifyFiberCoreSignature(rawBody, req.headers['fibercore-signature'], [secret, previousSecret]);
```

```php
// examples/verify-webhook.php (PHP 8+, typical for billing systems)
fibercore_verify_signature(file_get_contents('php://input'), $_SERVER['HTTP_FIBERCORE_SIGNATURE'], [$secret]);
```

### 10.4 WebSocket (Socket.IO) and SSE

| Aspect | Specification |
|---|---|
| Endpoint | Socket.IO at `/api/v1/realtime` (falls back to long-polling automatically, for cPanel/Apache without WebSocket proxying) |
| Auth | `auth: { token }` on the handshake, JWT or API key. Re-authenticated on token refresh. The connection closes when the credential is revoked |
| Subscribe | `emit('subscribe', { topics: ['tenant.alarms', 'olt.<id>', 'onu.<id>', 'job.<id>', 'discovery'] })`, acknowledged with the topics granted and denied (permission and scope checks per topic) |
| Messages | `event` frames carrying the CloudEvent. High-frequency telemetry topics (`onu.<id>.live`) are throttled to ≤ 1 msg/s |
| Resume | The client sends `last_event_id`. The server replays up to 5 min of missed events from the outbox, otherwise it sends `resync_required` |
| Scale-out | Redis adapter when Redis exists. A single process works without it |
| **SSE** (R2) | `GET /api/v1/events/stream?topics=…` with `Last-Event-ID` support, for simple integrations and proxies without WebSockets |

---

## 11. Versioning and compatibility

- **URL major version** (`/api/v1`). Within v1, changes are additive only: new endpoints, optional request fields, response fields, enum values in *response* fields, and event types.
- Clients must ignore unknown fields and enum values. SDKs generate open enums (`string & {}`) for response enums, so new values don't break builds.
- **Breaking changes** go to `/api/v2`, served alongside v1 for at least 12 months. Deprecated operations send `Deprecation` and `Sunset` headers plus a `Link: rel="deprecation"` to the migration note.
- **CI gate:** `oasdiff breaking` compares the generated document with the last released one. A breaking change fails the build unless the major version changes.
- `x-release` marks operations that are planned but not yet active. Calling them before their release returns 404 `not_found`.

---

## 12. Endpoint catalogue

✔ = specified in the OpenAPI file in this phase. ◦ = conventions fixed here, schema added in its release.

### 12.1 MVP (specified)

| Area | Endpoints |
|---|---|
| Auth ✔ | `POST /auth/login`, `POST /auth/mfa/verify`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `POST /oauth/token` (R2) |
| API keys ✔ | `GET/POST /api-keys`, `DELETE /api-keys/{id}` |
| Sites ✔ | `GET/POST /sites`, `GET/PATCH/DELETE /sites/{id}` |
| OLTs ✔ | `GET/POST /olts`, `POST /olts/test-connection`, `GET/PATCH/DELETE /olts/{id}`, `POST /olts/{id}/sync`, `GET /olts/{id}/ports`, `GET /olts/{id}/capabilities`, `GET /olts/{id}/metrics` |
| Config backups ✔ | `GET/POST /olts/{id}/backups`, `GET /olts/{id}/backups/{snapshot}/content`, `GET /olts/{id}/backups/diff` |
| ONUs ✔ | `GET /onus`, `POST /onus` (provision), `GET/PATCH/DELETE /onus/{id}`, `POST /onus/{id}/{enable,disable,suspend,resume,reboot,factory-reset,change-service}`, `GET /onus/{id}/diagnostics`, `GET /onus/{id}/metrics`, `GET /onus/{id}/state-history`, `GET /onus/{id}/capabilities`, `POST /bulk/onus/{action}` (R2) |
| Discovery ✔ | `GET /discovery/unauthorized-onus`, `POST …/{id}/authorize`, `POST …/{id}/ignore`, `GET/POST /expected-onus`, `GET/DELETE /expected-onus/{id}` (R2) |
| Catalogue ✔ | `GET/POST /service-templates`, `GET /service-templates/{id}`, `POST /service-templates/{id}/versions`, `GET/POST /bandwidth-profiles`, `GET/POST /vlans` |
| Jobs ✔ | `GET /jobs`, `GET /jobs/{id}`, `POST /jobs/{id}/cancel` (R2) |
| Faults ✔ | `GET /alarms`, `POST /alarms/{id}/acknowledge`, `POST /alarms/{id}/clear`, `GET /incidents`, `GET /incidents/{id}`, `GET /incidents/{id}/affected-onus`, `POST /incidents/{id}/acknowledge` |
| Webhooks ✔ | `GET/POST /webhooks`, `GET/PATCH/DELETE /webhooks/{id}`, `POST /webhooks/{id}/rotate-secret`, `POST /webhooks/{id}/test`, `GET /webhooks/{id}/deliveries`, `POST …/deliveries/{id}/redeliver` |
| Search & meta ✔ | `GET /search`, `GET /event-types` |
| Outside `/api/v1` | `GET /health/live`, `GET /health/ready`, `GET /metrics` (Prometheus, access-controlled), `GET /.well-known/jwks.json`, `GET /api/docs` (Swagger UI), `GET /api/v1/openapi.json` |

### 12.2 Later releases (conventions fixed, schemas added in their release)

| Area | Release | Endpoints |
|---|---|---|
| Users, roles, sessions ◦ | MVP (UI admin) | `/users`, `/users/{id}`, `/users/{id}/roles`, `/roles`, `/roles/{id}`, `/permissions`, `/auth/sessions`, `/auth/mfa/totp` (enrol/confirm/disable), `/auth/password-reset` |
| Credential sets ◦ | MVP | `/credential-sets` (secrets write-only) |
| ONU models ◦ | MVP | `/onu-models` |
| Thresholds ◦ | MVP | `/thresholds` |
| Audit ◦ | MVP | `GET /audit-entries`, `GET /audit-entries/verify`, `GET /device-commands` |
| ODN / topology ◦ | R2 | `/odn/nodes`, `/odn/splitters`, `/odn/splitters/{id}/ports`, `/odn/cables`, `/odn/tree/{pon_port_id}`, `/onus/{id}/odn-link`, `/odn/serviceability?lat&lng`, `/odn/optical-budget?onu_id=` |
| Maps ◦ | R2 | `GET /map/features?bbox=&layers=` (GeoJSON FeatureCollection) |
| Maintenance windows ◦ | R2 | `/maintenance-windows` |
| Correlation rules ◦ | R2 | `/correlation-rules` |
| Notifications ◦ | R2 | `/notification-channels`, `/notification-rules`, `/notifications/{id}/test` |
| Reports ◦ | R2 | `/reports`, `/report-runs`, `/report-runs/{id}/download` |
| Import / export ◦ | R2 | `POST /imports` (multipart, dry-run), `GET /imports/{id}`, `GET /exports/{collection}?format=csv` |
| ACS ◦ | R2 | `/acs-servers`, `/onus/{id}/acs/parameters`, `POST /onus/{id}/acs/{wifi,wan,diagnostics,firmware}` |
| Auto-auth rules ◦ | R2 | `/auto-auth-rules` |
| Drift ◦ | R2 | `GET /onus?provisioning_status=drift`, `POST /onus/{id}/reapply`, `POST /onus/{id}/adopt-device-state` |
| Raw CLI ◦ | R2 | `POST /olts/{id}/cli` (audited, allow-list, `olt:cli`) |
| Tenants / resellers ◦ | R2/R3 | `/tenants`, `/tenants/{id}/delegations` |
| Collectors ◦ | R3 | `/collectors`, `POST /collectors/{id}/enrollment-token`, `POST /collectors/{id}/revoke` |
| Approvals ◦ | R3 | `/change-requests`, `POST /change-requests/{id}/{approve,reject}` |
| Stock ◦ | R3 | `/warehouses`, `/stock-items`, `/stock-movements`, `/technicians` |
| Platform ◦ | MVP/R2 | `/system/status`, `/system/settings`, `/drivers` (installed, enable/disable) |

---

## 13. SDKs

| SDK | Release | Generation | Notes |
|---|---|---|---|
| **TypeScript** | MVP | `openapi-typescript` types + a small hand-written `fetch` client (auth, retries with `Retry-After`, idempotency keys, cursor iterators, `waitForJob`) | The web UI uses it. No runtime dependencies. Verified in this phase (generated types typecheck under `--strict`) |
| **PHP** | R2 | `openapi-generator` (php-nextgen) + thin hand-written helpers (webhook verifier, pagination) | Most billing systems in the target markets are PHP |
| **Python** | R2 | `openapi-python-client` | Automation, NOC scripting |
| Postman / Insomnia collection | MVP | Generated from OpenAPI | Onboarding |

SDK versions follow the API document version. Each SDK release passes a contract test suite against a FiberCore instance with simulated OLTs.

---

## 14. Security notes specific to the API

- **Write-only secrets:** credential fields (`password`, `community`, `auth_key`, `private_key`, `auth_password`, `pppoe_password`) are `writeOnly` in the schema. Responses never contain them, and a serializer allow-list makes sure of it. This is tested.
- **CORS:** off by default (the UI is served from the same origin). Explicit origins are configurable for external dashboards. Credentials are allowed only for listed origins.
- **Input hardening:** schema validation with `additionalProperties: false`, length limits on every string, pattern validation for SN/MAC/VLAN. Driver parameters are typed, never raw strings concatenated into commands (NFR-SEC-006).
- **Enumeration resistance:** 404 for resources outside tenant or scope. Login errors are uniform (`unauthenticated`) whether the email exists or not.
- **Swagger UI / OpenAPI JSON** can be disabled or restricted to authenticated users in production (FR-API-002).
- **Audit:** every non-GET request writes an audit entry with the request ID, credential and changes (FR-AUD-001).

---

## 15. Decisions requiring approval

| # | Decision | Recommendation |
|---|---|---|
| D23 | JSON field naming | **snake_case** everywhere (API, events, DB), with no mapping layer (§3) |
| D24 | Device-state changes | **POST action sub-resources** returning **Jobs**, with `wait`, `dry_run` and `Idempotency-Key` (§2, §7, §8) |
| D25 | Collection querying | **Explicit, index-backed filter parameters + cursor pagination**; fuzzy text only through `/search`. No generic filter DSL (§5) |
| D26 | Errors | **RFC 9457 with stable `code`** and `urn:fibercore:problem:*` types (§6) |
| D27 | Event format | **CloudEvents 1.0** for webhooks, WebSocket and SSE, signed with `FiberCore-Signature` (HMAC-SHA256 over `t.body`) (§10) |
| D28 | Tokens | **EdDSA JWT access (15 min) + rotating refresh (HttpOnly cookie for browsers)**. Permissions resolved server-side, not embedded (§4) |
| D29 | Contract governance | **TypeBox-generated OpenAPI checked against this contract, with an `oasdiff` breaking-change gate in CI** (§1, §11) |

---

*Once approved, Phase 5 (Driver design) will define the Driver SDK: capability interfaces, intent and plan model, transport layer (SSH/SNMP/NETCONF/Telnet), session pooling, parsing and simulator/fixture tooling. It will also cover the concrete design of the Huawei, ZTE and VSOL drivers.*
