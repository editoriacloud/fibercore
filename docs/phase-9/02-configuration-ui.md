# FiberCore OSS — Phase 9: Web UI, increment 2 (configuration)

| Field     | Value |
|-----------|-------|
| Document  | FC-P9-002 |
| Phase     | 9 — Web UI |
| Status    | **Approved 2026-12-17** (D118–D123) |
| Date      | 2026-12-17 |
| Inputs    | FC-P9-001 (increment 1, approved), UI/UX design FC-P6-001, API FC-P4-001, backend modules FC-P8-002 (inventory, drivers), FC-P8-003 (provisioning), FC-P8-004 (config backups) |
| Artifacts | [`olt-wizard.tsx`](../../apps/web/src/routes/olt-wizard.tsx), [`templates.tsx`](../../apps/web/src/routes/templates.tsx), [`olt-backups.tsx`](../../apps/web/src/routes/olt-backups.tsx), [`onus.tsx`](../../apps/web/src/routes/onus.tsx) (bulk), [`onu-detail.tsx`](../../apps/web/src/routes/onu-detail.tsx) (edit), [`lib/rules.ts`](../../apps/web/src/lib/rules.ts), [`lib/bulk.ts`](../../apps/web/src/lib/bulk.ts), [`test/config.test.ts`](../../apps/web/test/config.test.ts), [`test/e2e.mjs`](../../apps/web/test/e2e.mjs) |

---

## 1. Summary

Increment 2 covers setting up the network, not only watching it. An operator can now add an OLT, define what customers get, let new ONUs authorize themselves, keep and compare OLT configurations, correct an ONU's record and act on many ONUs at once. Everything runs through the existing API: **this increment adds no server endpoint**.

| Screen | What works |
|---|---|
| **Add OLT** (`/olts/new`, the "Add OLT" button on the OLT list) | Four steps. **1 Connection:** name, address, SSH or Telnet and port, and credentials: new (user and password, optionally named) or a saved credential set. **2 Detect:** a connection test job shows the driver, model, firmware, confidence, certification, SSH host key and each check with its time; Next stays disabled, with the reason, until a driver is recognised. **3 Capabilities:** what this driver can and cannot do on this OLT. **4 Create:** saves the credential set and the OLT, starts a sync that imports existing ONUs with live steps, then offers **Run discovery** and **Go to unconfigured ONUs**. Nothing is stored before step 4 |
| **Service templates** (`/templates`, new "Service" nav group) | List with status, services and VLANs, OLT profiles, current version and ONU count. Editor in a drawer: name, key (derived from the name), status, technology, OLT line and service profiles (suggested from the OLT's synced profiles), and up to 16 services (name, kind, VLAN, user VLAN). Saving a changed spec creates a new version with a change note; ONUs keep their version until re-provisioned, and the editor says so |
| **Auto-authorization rules** (`/templates?tab=rules`) | Ordered list (lowest priority number first; first match wins) with what each rule matches, its template, hit count and an enable switch. Editor: name, priority, serial prefixes, model globs, OLTs, template, enabled. A **live test** shows which of the last 50 discovered ONUs the rule would match while it is being edited. Delete asks for confirmation |
| **Config backups** (OLT detail, "Config backups" tab, `?tab=backups`) | Snapshot list (time, trigger, changed or same, lines added and removed, size). **Back up now** as a job. **Compare** any two snapshots (default: newest against the one before): lines added and removed, the changed sections, and a unified diff where `+` and `−` stay visible so colour is never the only signal. **View** a snapshot inline or **Download** it as a `.cfg` file |
| **Edit ONU** (ONU detail, "Edit") | Customer reference, description, address and tags in a drawer. Saved with `If-Match` on the ONU's version (D21), so a concurrent change is reported instead of overwritten. The drawer says that the OLT is not changed |
| **Bulk actions** (ONU list) | A checkbox column (`x` or Space selects the row under the keyboard cursor; the header box selects every loaded row). A bar shows the count and **Reboot**, **Disable**, **Enable**. ONUs an action cannot apply to (not provisioned, already disabled) are counted and skipped, and the confirm dialog says how many. Above 50 ONUs the operator types the count to confirm. Requests go four at a time with a progress bar and **Stop**; a `429` is retried after the server's `retry_after`, at most three times. The result lists every failure with its reason and links to the jobs |

![Add OLT, detect step](screens/olt-wizard-detect-light.png)

### 1.1 What was built and checked

| Check | Result |
|---|---|
| UI unit tests (`npm test` in `apps/web`) | 13 pass. New: the rule matcher agrees with the server's (prefix case, model globs, empty lists), glob escaping, rule descriptions, the bulk runner (order kept, concurrency limit, failures recorded, Stop) and its 429 retry |
| Browser checks (`test/e2e.mjs`) | All pass with `--changes --authorize --wizard` (67 checks). The route list adds `/olts/new`, `/templates`, `/templates?tab=rules` and the backups tab, each in light, dark and phone with axe WCAG 2.2 AA, console/CSP and overflow checks. New flows: edit an ONU; bulk-reboot two ONUs; create a template; create a rule with the live test; back up and compare; add an OLT through the wizard against a simulator to a successful sync |
| Server tests and artefact checks (`server/verify.sh`) | See §7 |
| Bundle | 159 KB gzip for the whole SPA (154 KB in increment 1) |

## 2. How each flow uses the API

| Flow | Calls, in order |
|---|---|
| Add OLT | `POST /olts/test-connection` (a job; polled) → `POST /credential-sets` (only for new credentials) → `POST /olts` with `driver_id` from the test → `POST /olts/{id}/sync {import_onus:true}` → optional `POST /olts/{id}/discover`. If a step fails, the error is shown and the wizard stays on step 4. A retry reuses the credential set already saved |
| Templates | `GET /service-templates`; `POST /service-templates`; `POST /service-templates/{id}/versions` when the spec changed; `PATCH /service-templates/{id}` for name, description and status; profile suggestions from `GET /olts/{id}/profiles` |
| Rules | `GET/POST/PATCH/DELETE /auto-authorization-rules`; live test data from `GET /discovery/unauthorized-onus?status=all&limit=50` |
| Backups | `GET /olts/{id}/backups`, `POST /olts/{id}/backups`, `GET /olts/{id}/backups/diff?from&to`, `GET /olts/{id}/backups/{sid}/content` |
| Edit ONU | `PATCH /onus/{id}` with `If-Match: "<version>"`; only changed fields are sent |
| Bulk | `POST /onus/{id}/reboot`, `/disable` or `/enable` once per ONU (D119) |

## 3. Behaviour rules carried forward

- Permissions hide what a user cannot do: Add OLT needs `olt:write`, the backups tab `olt:backup`, templates `template:read`/`template:write`, rules `onu:provision`, Edit `onu:update`, and each bulk action its own permission.
- Capabilities disable with the reason: Back up now explains `config.backup` when the driver lacks it; a bulk action that applies to none of the selected ONUs explains why.
- Every change to a device is a job, with its steps visible. Edits to FiberCore records (ONU fields, templates, rules) are immediate.
- Forms keep the server's limits (lengths, the service-name pattern, VLAN range) so most mistakes are caught before sending; server validation errors appear next to the form in the same error box as increment 1.

## 4. Gaps found (server side, for a later increment)

| Gap | Effect now | Proposed |
|---|---|---|
| No endpoint to move a provisioned ONU to another template or template version | Edit ONU does not offer a template change | `POST /onus/{id}/reprovision {template_id, version}` as a job with plan and rollback |
| `PATCH` on service templates and rules does not check `If-Match` | Two people editing the same template at once: the last save wins | Add the version check used by ONUs and OLTs |
| No server bulk endpoint | Bulk actions are limited by the browser tab staying open; fine for hundreds, slow for many thousands | `POST /onus/bulk/{action}` returning one parent job, when scheduled or very large bulk changes are needed |
| No rule dry-run on the server | The live test mirrors the server matcher in the browser (unit-tested against the same cases) | `POST /auto-authorization-rules/test` if the matcher grows (for example by signal level) |

## 5. Not in this increment (next ones)

| Next | Items |
|---|---|
| Increment 3 (administration and integrations) | Users and roles, API keys, webhooks with delivery log and replay, audit log with chain verification, thresholds and settings, branding, backup schedule editor |
| Increment 4 (field and network) | ODN tree and map, technician phone view (PWA), i18n extraction with RTL check, saved views stored server-side, column chooser |

## 6. Screens

| | |
|---|---|
| ![Template editor](screens/template-editor-light.png) | ![Rule editor with live test](screens/rule-editor-light.png) |
| ![Backups compare, dark](screens/backups-diff-dark.png) | ![Bulk selection](screens/onus-bulk-light.png) |
| ![Template editor on a phone](screens/phone-template.png) | |

## 7. Release checks

Run before this increment was delivered: `server/verify.sh` (UI build and unit tests, server tests, artefact end-to-end including the served UI, Docker image) and `apps/web/test/e2e.mjs --changes --authorize --wizard 127.0.0.1:2223` against a seeded server with two simulators.

---

## 8. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D118 | The add-OLT wizard composes existing endpoints (test → credential set → OLT → sync → discover); nothing is stored before the last step | A server "onboard OLT" endpoint | The pieces already exist, are tested and audited one by one; the wizard is pure UI and works with every driver |
| D119 | Bulk actions run in the browser: one job per ONU, four at a time, ineligible ONUs skipped and counted, type the count to confirm above 50, Stop and a per-ONU failure list | A server bulk endpoint now | Each ONU keeps its own audited job with steps and rollback; no new API surface. A server endpoint is listed in §4 for very large or scheduled bulk work |
| D120 | The rule editor's live test runs in the browser against the last 50 discovered ONUs, with a matcher that mirrors the server's (same glob, prefix rules) and is unit-tested | A server dry-run endpoint | Instant feedback while typing, no extra load; listed in §4 if matching grows |
| D121 | Edit ONU changes only FiberCore's record (customer reference, description, address, tags) with `If-Match`; a template change waits for a reprovision endpoint | Delete and re-authorize from the UI | Re-authorizing cuts service and loses history; a proper reprovision job is the safe way and is listed in §4 |
| D122 | The backups tab compares any two snapshots (default newest against previous), shows the diff with visible `+`/`−` markers, and downloads through an authenticated fetch; restore to the device is not offered | Offer restore now | Restore needs a driver capability and a plan/rollback design; seeing and keeping configurations covers the daily need |
| D123 | Template and rule saves are last-write-wins until the server checks `If-Match` on them (§4); the UI already sends only changed fields | Lock in the UI | A UI lock cannot protect against API users; the fix belongs on the server |
