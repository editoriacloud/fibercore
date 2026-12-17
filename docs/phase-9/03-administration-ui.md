# FiberCore OSS — Phase 9: Web UI, increment 3 (administration and integrations)

| Field     | Value |
|-----------|-------|
| Document  | FC-P9-003 |
| Phase     | 9 — Web UI |
| Status    | **Approved 2026-12-17** (D124–D130) |
| Date      | 2026-12-17 |
| Inputs    | FC-P9-001 and FC-P9-002 (approved), UI/UX design FC-P6-001, API FC-P4-001, backend modules FC-P8-001 (identity and access), FC-P8-005 (faults), FC-P8-006 (telemetry), FC-P8-007 (webhooks and audit) |
| Artifacts | [`admin-users.tsx`](../../apps/web/src/routes/admin-users.tsx), [`admin-keys.tsx`](../../apps/web/src/routes/admin-keys.tsx), [`admin-webhooks.tsx`](../../apps/web/src/routes/admin-webhooks.tsx), [`admin-audit.tsx`](../../apps/web/src/routes/admin-audit.tsx), [`settings-alarms.tsx`](../../apps/web/src/routes/settings-alarms.tsx), [`account.tsx`](../../apps/web/src/routes/account.tsx), [`restricted.tsx`](../../apps/web/src/routes/restricted.tsx), [`components/admin.tsx`](../../apps/web/src/components/admin.tsx), [`components/account-forms.tsx`](../../apps/web/src/components/account-forms.tsx), [`lib/admin.ts`](../../apps/web/src/lib/admin.ts), [`test/admin.test.ts`](../../apps/web/test/admin.test.ts) |

---

## 1. Summary

Increment 3 adds an **Administration** area, so an ISP can run FiberCore without touching the API: people and their access, integrations with billing and other systems, the audit trail, alarm settings and each user's own account. Like increment 2, it adds **no server endpoint**.

| Screen | What works |
|---|---|
| **Users** (`/admin/users`) | List with status, roles, two-step sign-in state and last sign-in. **Add user**: name, email, temporary password (with the password rules), "must change password at first sign-in" (on by default), "must set up two-step sign-in", roles. **Manage**: name, two-step requirement, roles (organisation-wide; scoped roles are shown and kept), **Reset password**, **Sign out everywhere**, **Remove two-step sign-in** (lost phone), **Disable / Enable**. You cannot change your own roles or disable yourself; the UI says why |
| **Roles** (`/admin/users?tab=roles`) | Built-in roles (view only) and custom roles. The editor groups the permissions by area (onu, olt, alarm…), each with its description and a whole-area box. You can only grant permissions you hold. A role still assigned to someone cannot be deleted |
| **API keys** (`/admin/api-keys`) | List with status (active, expired, revoked), scopes (whole areas folded to `area:*`), allowed addresses, expiry and last use. **New API key**: name, presets ("Billing / CRM", "Monitoring (read-only)"), scopes by area or one by one (an area box grants `area:*`, including future permissions), allowed IP/CIDR blocks checked as you type, expiry date, live or test. The secret is **shown once** with a copy button. **Revoke** asks you to type the key's name |
| **Webhooks** (`/admin/webhooks`) | Endpoints with status, events, last success or failure and failures in a row. Editor: name, URL (checked as you type with the server's rules), events grouped by family with `family.*` for "all, including future ones", OLT filter, timeout, and "allow http" / "allow private address" (only for users with `tenant:update`). The signing secret is shown once, with how to verify it. **Pause / Resume**, **Rotate signing secret** (24 h overlap), **Delete** (type the name). **Deliveries** drawer: status filter, **Send test event**, each delivery's attempts with request headers, response status and body excerpt, **Redeliver** |
| **Audit log** (`/admin/audit`) | Newest first, 100 at a time with "Load older entries". Filters in the URL: action (`onu.*` style), outcome, actor type, date range. Each entry opens to show request ID, target, client, its place in the hash chain, and the recorded changes. **Verify chain** reports intact or the first broken entry. **Export CSV / JSON** downloads exactly what the filters show |
| **Alarm settings** (`/settings/alarms`) | Optical thresholds: the built-in defaults, your network-wide values and per-OLT overrides, each with warning, critical and hysteresis. The order of precedence is explained on the page. **Maintenance windows**: plan one for chosen OLTs and a time range, optionally silencing notifications and webhooks; cancel a planned window or end a running one |
| **My account** (`/account`, from the name and avatar at the top) | Profile, **change password** (other sessions are signed out), **two-step sign-in** set-up (setup key and an `otpauth://` link for the phone, confirmation with a real code, recovery codes shown once) and removal (asks for the password), and **where you are signed in** with sign-out per session or for all others |
| **First sign-in** | A user whose password was set by an administrator, or who must use two-step sign-in, sees a full-page step ("Choose your own password" / "Set up two-step sign-in") before anything else. After it, the session continues without signing in again |

![First sign-in after an administrator created the account](screens/first-sign-in-password.png)

### 1.1 What was built and checked

| Check | Result |
|---|---|
| UI unit tests (`npm test` in `apps/web`) | 20 pass. New: permission grouping and scope folding, CIDR parsing, webhook URL rules (same as the server), event selection with globs, audit date filters (whole local days), setup-key grouping, device names for sessions |
| Browser checks (`test/e2e.mjs`) | 94 pass with `--changes --authorize --admin --hook <receiver>`. The seven new pages are checked in light, dark and phone (axe WCAG 2.2 AA, console and CSP errors, overflow). New flows: add an auditor, then **sign in as them**: forced password change, then their menu and buttons limited to their role; create a role; create an API key, **call the API with it**, revoke it and check it is refused; create a webhook, send a test event to a real receiver and read the attempt; verify the audit chain and export CSV; add an OLT threshold and a maintenance window; turn two-step sign-in on with a **real TOTP code** and off again |
| Bundle | The administration pages load on demand (19 KB gzip together); the main bundle is 163 KB gzip |

### 1.2 Fixes found by this increment's checks

| Fix | Effect before |
|---|---|
| The drawer no longer re-runs its focus step when the page behind it re-renders | A background refresh (every list refetches) moved focus to the drawer's first field while typing, so characters could land in the wrong field. Affected every drawer since increment 1 |
| The account link in the top bar has an accessible name that includes its visible text | Screen-reader and voice-control users could not address it by what they see |

## 2. How each screen uses the API

| Screen | Calls |
|---|---|
| Users | `GET/POST /users`, `PATCH /users/{id}` (If-Match), `PUT /users/{id}/roles`, `POST /users/{id}/reset-password`, `DELETE /users/{id}/sessions`, `DELETE /users/{id}/mfa` |
| Roles | `GET /roles`, `GET /permissions`, `POST /roles`, `PATCH /roles/{id}` (If-Match), `DELETE /roles/{id}` |
| API keys | `GET /api-keys?include_revoked`, `POST /api-keys`, `DELETE /api-keys/{id}` |
| Webhooks | `GET /event-types`, `GET/POST /webhooks`, `PATCH /webhooks/{id}` (If-Match), `DELETE /webhooks/{id}`, `POST /webhooks/{id}/test`, `POST /webhooks/{id}/rotate-secret`, `GET /webhooks/{id}/deliveries`, `GET …/deliveries/{did}/attempts`, `POST …/deliveries/{did}/redeliver` |
| Audit | `GET /audit-entries`, `GET /audit-entries/verify`, `GET /audit-entries/export?format=csv|json` |
| Alarm settings | `GET/POST /thresholds`, `PATCH/DELETE /thresholds/{id}`, `GET/POST /maintenance-windows`, `DELETE /maintenance-windows/{id}` |
| Account and first sign-in | `POST /auth/password`, `POST /auth/mfa/totp`, `POST /auth/mfa/totp/confirm`, `DELETE /auth/mfa/totp`, `GET /auth/sessions`, `DELETE /auth/sessions/{id}`, then `POST /auth/refresh` to drop the restriction |

## 3. Behaviour rules

- Each page and button needs its permission (`user:read`, `user:create`, `user:update`, `user:reset_password`, `session:revoke`, `role:read`, `role:write`, `api_key:read/create/revoke`, `webhook:read/write`, `audit:read`, `alarm:read`, `alarm:clear`). The browser check signs in as an auditor and confirms the buttons it may not use are not shown.
- The server's guard rails stay in force and are explained in the UI: no granting beyond your own permissions, no changing your own roles, no disabling yourself, built-in roles read-only, assigned roles not deletable.
- Secrets never stay in the browser: API keys, signing secrets and recovery codes are held only in the open panel, which shows them once.
- Every change made here appears in the audit log; the test checks that the chain still verifies afterwards.

## 4. Gaps found (server side, for a later increment)

| Gap | Effect now | Proposed |
|---|---|---|
| No settings or branding endpoints | Organisation name, logo and colours cannot be changed from the UI | `GET/PATCH /tenant` with branding fields, served to the sign-in page |
| No API for OLT backup schedules | The schedule is set in configuration; the backups tab can only back up now | `GET/PUT /olts/{id}/backup-schedule` |
| No email delivery | New users get their temporary password from the administrator by another channel | Invitations by email once an SMTP setting exists |
| Thresholds and maintenance windows for sites, PON ports, ONU models and single ONUs | Available through the API; the UI offers the network-wide and per-OLT cases | Add scope pickers when sites and the ODN map arrive (increment 4) |

## 5. Next

| Next | Items |
|---|---|
| Increment 4 (field and network) | ODN tree and map, technician phone view (installable PWA), i18n extraction with an RTL check, saved views stored on the server, column chooser |

## 6. Screens

| | |
|---|---|
| ![Audit log with the chain verified](screens/audit-light.png) | ![Webhook deliveries with attempt details](screens/webhook-deliveries-light.png) |
| ![Role editor grouped by area](screens/role-editor-light.png) | ![Alarm settings](screens/alarm-settings-light.png) |
| ![API key secret shown once](screens/api-key-secret-light.png) | ![Recovery codes after two-step set-up](screens/totp-recovery-codes.png) |

---

## 7. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D124 | The UI assigns roles organisation-wide; site- and OLT-scoped assignments are shown and preserved on save, and edited through the API until sites have a UI | A scope picker now | Sites have no screen yet (increment 4); losing a scoped assignment on save would be worse than not offering the edit |
| D125 | A restricted session (password set by an administrator, or two-step sign-in required) gets a full-page step before the app; completing it refreshes the access token, which carries the restriction | Let the app load and fail on every call | One clear task instead of a page full of permission errors; no second sign-in |
| D126 | Two-step set-up shows the setup key (grouped in fours) and an `otpauth://` link; no QR code for now | Bundle a QR generator | Works on every authenticator without a new dependency; a small QR encoder can be added later without changing the flow |
| D127 | Secrets (API keys, webhook signing secrets, recovery codes) appear once in a highlighted panel with Copy; revoking a key or deleting a webhook needs the name typed | Show again on request | The server never stores them in readable form; typing the name prevents revoking the wrong key |
| D128 | Administration pages are separate chunks loaded on demand | One bundle | Keeps the daily network screens as fast as before (main bundle 163 KB gzip) |
| D129 | Audit export downloads through the signed-in session with the page's filters, and chain verification runs on demand | A plain link to the export URL | The API needs the bearer token; what you export is what you see |
| D130 | Alarm settings in the UI cover network-wide values and per-OLT overrides; maintenance windows are chosen by OLT | Every scope now | These are the common cases; the API already accepts the rest (§4) |
