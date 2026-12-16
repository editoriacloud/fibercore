# FiberCore OSS — Phase 8, Module 2: Identity and Access (IAM)

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-002 |
| Phase     | 8 — Backend modules (module 2 of 8) |
| Status    | **Approved 2026-12-16** (D56–D63) |
| Date      | 2026-12-16 |
| Inputs    | SRS FR-IAM-001…014, FR-SYS-001; database design FC-P3-001 (`iam` schema); API design FC-P4-001 §3 (auth), §12.1–12.2; D28 (EdDSA JWT + rotating refresh), D49 (scrypt), D51–D55 |
| Code      | [`server/src/modules/iam/`](../../server/src/modules/iam/); migration [`server/migrations/210_iam.sql`](../../server/migrations/210_iam.sql); tests [`server/test/iam.test.ts`](../../server/test/iam.test.ts) |
| Next      | Module 3 — Inventory (sites, OLTs, credentials, discovery) |

---

## 1. Summary

IAM decides **who is calling** and **what they may do**. It supplies one guard that every other module's routes go through, so later modules only declare a permission per route.

| Capability | How |
|---|---|
| Sign-in | Email + password (scrypt, D49). Errors are the same 401 for every failure, so they do not reveal whether an account exists. Accounts lock after 5 failures, for 1 minute and doubling up to 60 minutes. Requests are rate-limited per IP address and per account (429 with `Retry-After`) |
| Two-step verification | TOTP (RFC 6238, any authenticator app), with a used code refused a second time, plus 10 single-use recovery codes. Sign-in returns a 5-minute challenge, then `/auth/mfa/verify` |
| Tokens | 15-minute Ed25519 (EdDSA) access tokens, signed with keys stored sealed in `iam.signing_key`, rotated every 90 days and published at `/.well-known/jwks.json`. 14-day refresh tokens are rotated on each use. **Reusing** a refresh token ends the whole session |
| Browser mode | With the header `X-Requested-With: fibercore`, the refresh token goes in an `HttpOnly; SameSite=Strict; Secure` cookie limited to `/api/v1/auth`, and never in JavaScript. Refreshing needs the same header (CSRF guard) |
| API keys | `fc_live_xxxxxxxx_<secret>`. The secret is shown once and stored only as a SHA-256 hash. Scopes are limited to what the creator holds, with an optional IP allow-list (CIDR) and an expiry. A key stops working if its creator is disabled |
| Permissions | 70+ `resource:action` permissions in code, 10 built-in roles (SRS App. C), custom roles per tenant, assignments scoped to the tenant, a site or an OLT |
| Deny by default | A route without a declared permission **cannot start**: the server refuses to boot (FR-IAM-014) |
| Tenant isolation | Every query runs under RLS (D52). Another tenant's objects answer 404, never 403 |
| First run | Setup page/API, protected by a setup token printed in the start-up log and by `node server.js setup-token` |
| Admin CLI | `node server.js reset-password <email>` for a locked-out administrator |

### 1.1 What was built and checked

- 17 IAM integration tests against PostgreSQL with RLS (setup; uniform 401 and lockout; tampered and `alg:none` tokens; refresh rotation and reuse; cookie mode and CSRF; logout; TOTP enrol, replay and recovery; forced MFA and forced password change; RBAC and tenant isolation; the escalation guard; disabling users; API keys with scopes, revoke and CIDR; admin reset; signed cursors; the 429 limit). The whole suite is now 81/81 tests.
- An end-to-end check on the built `server.js`. It gets the setup token from the CLI and finds the same token in the start-up log, creates the first admin and calls the API signed in. It then checks JWKS, and that the CLI password reset ends live sessions.
- `verify.sh` stages 1–2 pass: type-check, build, 81/81 tests, 12/12 end-to-end checks on the built artefact (idle RSS 86 MiB). The container stage was not re-run for this module; nothing in the image build changed.
- The tests found and fixed one real bug: the permission cache was keyed by user only and is now keyed by tenant and user.

## 2. Endpoints

All under `/api/v1` except JWKS.

| Method & path | Permission | Notes |
|---|---|---|
| `GET /setup`, `POST /setup` | public | Only while no user exists; `409 setup_completed` afterwards |
| `POST /auth/login`, `/auth/mfa/verify`, `/auth/refresh` | public | |
| `POST /auth/logout`, `GET /auth/me` | signed in (also restricted sessions) | |
| `GET /auth/sessions`, `DELETE /auth/sessions/{id}` | signed in | Own sessions |
| `POST /auth/password` | signed in | Ends the user's other sessions |
| `POST /auth/mfa/totp`, `POST /auth/mfa/totp/confirm`, `DELETE /auth/mfa/totp` | signed in | Removing it needs the password; refused while an admin requires MFA |
| `GET/POST /users`, `GET/PATCH /users/{id}` | `user:read` / `user:create` / `user:update` | `PATCH` honours `If-Match` (ETag = version) |
| `PUT /users/{id}/roles` | `user:update` | Not on yourself |
| `POST /users/{id}/reset-password` | `user:reset_password` | Forces a change at next sign-in and ends sessions |
| `DELETE /users/{id}/sessions` | `session:revoke` | |
| `DELETE /users/{id}/mfa` | `user:update` | Lost phone |
| `GET /permissions`, `GET/POST /roles`, `GET/PATCH/DELETE /roles/{id}` | `role:read` / `role:write` | Built-in roles are read-only; an assigned role cannot be deleted |
| `GET/POST /api-keys`, `DELETE /api-keys/{id}` | `api_key:read` / `api_key:create` / `api_key:revoke` | |
| `GET /.well-known/jwks.json` | public | |

## 3. Design points

1. **Permissions are not in the token.** The access token holds only the user, tenant, session and sign-in method. Permissions are loaded per request, then cached for 30 seconds. A change made through the API clears the cache at once in the process that made it; other processes and the CLI see it within 30 seconds. So removing a role, disabling a user or revoking a session takes effect at once or within 30 seconds, never only when the token expires. (A cross-process cache flush over LISTEN/NOTIFY can shorten this later without API changes.)
2. **Nobody can hand out more than they have** (D57). Creating or changing a role, assigning roles and creating an API key all check that every permission involved is held tenant-wide by the person doing it. Resetting, disabling or changing another user also requires holding everything that user holds. Breaking this rule returns `422 grant_exceeds_own`, listing the permissions concerned. You cannot change your own roles or disable yourself.
3. **Restricted sessions** (D60). A user who must change their password, or must set up two-step verification, still signs in, but only the endpoints they need for that work. Everything else answers `403 permission_denied` with `action: change_password` or `action: enrol_totp`, so the UI knows which screen to show. The answer is 403, not 401, so clients do not loop on refresh.
4. **Password hashing is bounded** (D61). scrypt is deliberately expensive, so at most 2 hashes run at once per process and 50 can wait. Beyond that, sign-in answers 429. A flood of logins cannot starve the API or the event loop. A sign-in for an unknown or locked account still costs one hash, so response timing does not reveal which accounts exist.
5. **Refresh reuse detection with a grace window** (D59). A refresh token used a second time ends the session, a sign that it was stolen. The exception is a second use within 10 seconds, which is treated as a double submit from a slow network, for example two browser tabs.

## 4. Decisions requested

| # | Decision |
|---|---|
| D56 | The permission catalogue and the 10 built-in roles are defined in code and synced to `iam.role` at every start (upgrades can add permissions); tenants add custom roles. Built-ins are read-only. |
| D57 | Privilege-escalation guard: roles, assignments and API keys can only carry permissions the actor holds tenant-wide; acting on a stronger user is refused; new error `grant_exceeds_own` (422). |
| D58 | First-run setup is open only while no user exists and needs a setup token = HMAC(master key, installation id), shown in the start-up log and by `server.js setup-token`; new error `setup_completed` (409). |
| D59 | Refresh tokens rotate on every use; reuse after a 10 s grace window revokes the whole session. |
| D60 | Restricted sessions (`must_change_password`, admin-required MFA without a factor) answer 403 `permission_denied` with an `action` field outside the endpoints that resolve them. |
| D61 | scrypt hashing has bounded concurrency (2 running, 50 queued, then 429); unknown accounts pay a dummy hash. Confirms D49 scrypt in place of argon2id named in FR-IAM-001. |
| D62 | Additive endpoints beyond P4 §12: `/auth/sessions`, `/auth/password`, `/auth/mfa/totp*`, `/setup`, `/users/{id}/mfa`, `/users/{id}/sessions`, and the CLI commands `setup-token` and `reset-password`. |
| D63 | Every `/api/v1` route must declare `config.permission` (`public`, `authenticated` or a catalogue permission); the server refuses to start otherwise. |
