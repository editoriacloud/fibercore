# FiberCore OSS — Phase 6: UI/UX Design

| Field     | Value |
|-----------|-------|
| Document  | FC-P6-001 |
| Phase     | 6 — UI/UX design |
| Status    | **Awaiting approval** (decisions D37–D42) |
| Date      | 2026-12-12 |
| Inputs    | SRS FC-P2-001 v1.1 (FR-UI-*, FR-RPT-001, FR-ODN-007, NFR-USE-*, NFR-I18N-001), API design FC-P4-001, driver design FC-P5-001, decisions D1–D36 |
| Artifacts | [`prototype/index.html`](prototype/index.html): clickable, self-contained prototype (open it in a browser, no build). [`prototype/check.mjs`](prototype/check.mjs): automated accessibility and flow checks. [`screens/`](screens/): screenshots |
| Next      | Phase 7 — Deployment design |

---

## 1. Summary

The UI is where FiberCore has to beat SmartOLT in daily use. Phase 1 found that operators judge these tools on four things: how fast they can find and fix one ONU, whether they trust what the screen says, how quickly new ONUs get online, and whether an outage is obvious. The design is built around those four.

| Operator question | Design answer |
|---|---|
| "Where is this customer's ONU and is it OK?" | Global search (Ctrl K or `/`) from every page by SN, customer reference, name or OLT. ONU page leads with status, signal, location and device, with 7-day signal and 24 h traffic below |
| "Can I trust this?" | Live updates over WebSocket; every device change is a job with visible steps; preview (dry run) shows the exact commands before anything is sent; actions a device cannot do are visibly disabled with the reason |
| "How fast can I connect a new customer?" | Unconfigured list → **Authorize → Authorize**: two clicks with a rule-suggested template (FR-UI-006 asks for ≤ 3), live job progress, rollback if a step fails |
| "Is something big broken?" | Topology correlation shows **one incident** ("probable fibre cut upstream of SPL-0/2/3-B, 28 ONUs") instead of 28 alarms, on the dashboard and the alarms page, with the PON tree |

The layout is AdminLTE-inspired, as the SRS asks (collapsible dark sidebar, top bar with search, notifications and user menu, card-based content), but built natively on the React stack rather than with the AdminLTE package (D37).

### 1.1 What was built and checked

A clickable prototype ([`prototype/index.html`](prototype/index.html), one file, no dependencies, synthetic data) implements the shell and six screens: dashboard, ONU list (100,000 virtualised rows), ONU detail, unconfigured ONUs with the authorize flow, alarms with incident correlation, and the design-system page. An automated check script drives it in light, dark and phone layouts:

| Check | Result |
|---|---|
| axe-core 4.14, WCAG 2.0/2.1/2.2 A + AA rules, 9 routes × 3 layouts | **0 violations** |
| Console errors, horizontal overflow (27 route/layout combinations) | **none** |
| Flows: palette search, 100k virtual list, filter, authorize in 2 clicks, injection-shaped input refused, dry-run preview, capability gating, type-to-confirm delete, chart keyboard access | **11/11 pass** |

The first run found 30 failures (axe and layout). All were fixed; §14 lists them.

![Dashboard, light](screens/dashboard-light.png)

---

## 2. Requirements covered

| Requirement | Where |
|---|---|
| FR-UI-001 responsive SPA, AdminLTE-inspired shell | §4, §12 |
| FR-UI-002 light/dark themes, tenant branding | §5.2, §5.6 |
| FR-UI-003, NFR-I18N-001 internationalisation, RTL | §11 |
| FR-UI-004 100k+ rows: server-side paging, virtualised rendering, saved views, column choice | §6.2, §9 |
| FR-UI-005 live updates | §9 |
| FR-UI-006 authorize in ≤ 3 clicks; find any ONU from any page | §6.4, §4.2 |
| FR-UI-007 hide or disable unavailable actions, with reasons | §8.3 |
| FR-UI-008 WCAG (raised to 2.2 AA from MVP, D42) | §10 |
| FR-UI-009 technician mobile view | §6.10 |
| FR-RPT-001 main dashboard | §6.1 |
| FR-ODN-007 interactive map | §6.8 |
| NFR-USE-001 "add OLT → discover → authorize first ONU" in ≤ 10 min | §6.7, §6.4 |
| NFR-USE-002 actionable errors with device excerpt | §5.7, §8.5 |

---

## 3. Users and their top tasks

| Persona | Context | Top tasks | Target |
|---|---|---|---|
| **NOC operator** | Desktop, all day, 2 screens, many tabs | Watch outages, acknowledge alarms, check one ONU on a call, reboot | Find any ONU in < 5 s from any page; outage visible within 5 s of the trap |
| **Provisioning / support agent** | Desktop, high volume | Authorize new ONUs, change templates, resolve "slow internet" calls | Authorize in 2 clicks; signal and traffic on one screen |
| **Field technician** | Phone, outdoors, poor network | Find ONU, live signal check, authorize at install, record GPS and splitter port, photo | One-handed, large targets, works on 3G (R3, FR-UI-009) |
| **Network engineer** | Desktop | Add OLTs, map vendor profiles, templates and auto-authorization rules, review config diffs | Add an OLT and authorize the first ONU in ≤ 10 min (NFR-USE-001) |
| **Tenant admin / reseller** | Desktop, occasional | Users and roles, webhooks, API keys, thresholds, branding | Self-service, no support ticket |
| **Integrator** | API first; UI to inspect | Webhook delivery log, replay, API keys | Debug a webhook without server access |

---

## 4. Information architecture

### 4.1 Navigation

```
Dashboard
Network        OLTs · ONUs · Unconfigured (count) · ODN / PON tree · Map
Operations     Alarms (count) · Incidents · Jobs · Config backups
Service        Service templates (+ auto-authorization rules) · Vendor profiles
Integrations   Webhooks · API keys · TR-069 / ACS
Administration Users & roles · Audit log · Settings
```

- Grouped by the operator's intent, not by database table. Counts appear only where action is needed (unconfigured ONUs, unacknowledged critical and major alarms).
- The sidebar collapses to icons (desktop) or becomes a drawer (< 900 px).
- Items the user has no permission for are not shown (D40).

### 4.2 Global search

`Ctrl K` / `⌘ K` / `/` opens a command palette on every page. It searches ONUs by SN, customer reference and name, OLTs by name, and page names. Results are grouped, keyboard-navigable (combobox + listbox pattern) and show live status. Backed by `GET /search` (the `inv.search_doc` projection, D20), so one query covers 100k ONUs in about 1 ms.

### 4.3 URLs mirror the API

| UI route | API resource |
|---|---|
| `/onus?status=los&olt_id=…&view=weak` | `GET /onus?status=los&olt_id=…` |
| `/onus/{id}` | `GET /onus/{onu_id}` (+ `/metrics`, `/state-history`) |
| `/olts/{id}?tab=ports` | `GET /olts/{olt_id}/ports` |
| `/jobs/{id}` | `GET /jobs/{job_id}` |

All filter, sort, tab and view state lives in the URL (D39), so every screen can be bookmarked, shared in a ticket, or opened in a new tab, and Back works as expected.

---

## 5. Design system

The [design-system page](prototype/index.html#/design) in the prototype renders these tokens and computes their contrast live for the current theme.

### 5.1 Principles

1. **State first.** Status, signal and location come before anything else on every object.
2. **Calm until it matters.** Neutral chrome; colour is reserved for state and data, so a red mark always means something.
3. **Never colour alone.** Every status has a shape and a text label (§5.3).
4. **Show the consequence before the action.** Previews, impact counts ("28 ONUs"), and confirmations scaled to risk.
5. **Dense but legible.** 14 px base, 13 px tables, 44 px rows (76 px cards on phones).

### 5.2 Colour tokens

Light and dark are each chosen, not inverted (CSS custom properties; `prefers-color-scheme` by default, user override stored per user).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--page` | `#f3f5f7` | `#0e1115` | App background |
| `--surface` | `#ffffff` | `#171a1f` | Cards, tables |
| `--surface-2` | `#f7f8fa` | `#1d2127` | Table headers, raised areas |
| `--text` | `#191919` | `#eceff3` | Primary text (17.6:1 light, 15.1:1 dark) |
| `--text-2` | `#5b6570` | `#a3adb8` | Secondary text (5.9:1 light, 5.6:1 on raised, 7.7:1 dark) |
| `--primary` | `#1b64be` | `#6aabf1` | Primary actions, links, focus context |
| `--danger` | `#c22f30` | `#eb6263` | Destructive actions |
| `--focus` | `#257de0` | `#84b9f3` | 2 px focus ring, offset 2 px |
| `--sidebar` | `#121820` | `#0b0e12` | Navigation (dark in both themes) |

### 5.3 Status language (reserved)

| Level | Colour | Shape | ONU state | Alarm severity | Signal |
|---|---|---|---|---|---|
| good | `#0aac23` | filled circle | Online | — | Good |
| warning | `#fbb315` | triangle | — | Minor | Weak (≤ −25 dBm) |
| serious | `#f18a59` | diamond | Offline | Major | Overload (≥ −8 dBm) |
| critical | `#dc3c3d` | square | LOS | Critical | Critical (≤ −27 dBm) |
| neutral | `#8a949f` | hollow circle | Power off (dying gasp) | Warning | No reading |

- Text stays in text ink. Badges are a tinted pill with the shape in the status colour and the label in `--text`, so contrast does not depend on the status colour.
- Status colours are never used for data series and are never themed by tenant branding.
- "Power off" (dying gasp) is neutral on purpose: it is a customer-side power loss, not a network fault, and SLA calculations can exclude it (FR-RPT-005).
- Signal bands come from tenant thresholds (FR-TEL-008); the defaults are shown.

### 5.4 Typography, spacing, shape

- System UI sans for everything (no web-font download, good CJK/Arabic fallback); monospace for serials and commands.
- Scale: 12 / 13 / 14 (base) / 15 / 20 / 26 / 48 (one hero figure per view). Tabular figures only in columns and axes.
- 4 px spacing grid; cards 16 px padding, 16 px gutters; radius 8 (cards) / 7 (controls) / 11 (pills).
- Elevation: one shadow for cards, one for overlays.

### 5.5 Components

Shell (sidebar, top bar, command palette, notification centre) · Card · Stat tile · Status badge · Signal badge · Button (primary, secondary, ghost, danger, disabled-with-reason) · Segmented control · Tabs · Data table (static) · Virtual table / card list · Filter bar + saved views · Bulk action bar · Drawer · Dialog (confirm, type-to-confirm) · Toast · Job progress (steps) · Plan preview · Key–value list · Activity feed · Empty / loading / error states · Charts (§7) · PON tree · Map.

Components are built on headless, accessible primitives (Radix UI) styled with the tokens, owned in the repo (`apps/web/src/components/ui`), not a third-party themed kit.

### 5.6 Tenant branding (R3)

A tenant may set a logo, product name and **one** brand accent. The accent replaces `--primary` after an automatic contrast check (≥ 4.5:1 for text on it in both themes, otherwise the nearest passing step is used). Status and chart colours are not brandable.

### 5.7 Content style

- Sentence case; verbs on buttons ("Authorize", "Reboot"), never "OK".
- Errors say what failed, why, and what to do (NFR-USE-002). For example: *"The OLT rejected the service port: VLAN 200 does not exist on Harbour-02. Create VLAN 200 on the OLT or change the template's VoIP VLAN."* The device's response excerpt is shown, collapsible.
- Field hints state limits up front (the description charset is explained before the user hits it).
- Numbers: units always shown (dBm, Mbit/s, %), true minus sign (−), locale-aware grouping.

---

## 6. Key screens

### 6.1 Dashboard (FR-RPT-001)

Filter row (time range, region, vendor) scopes everything below it. Then:

1. **Stat tiles:** ONUs online (hero figure, % and count), offline/LOS with LOS vs power-off split, weak signal count, active alarms by severity. Every tile links to the matching filtered list.
2. **Active incident banner** when one exists: probable cause, location, affected count, confidence, suppressed alarm count.
3. **Online ONUs (24 h)** line chart; **alarms by severity** segmented bar; **busiest PON ports** bars.
4. **Receive power distribution** histogram with weak/critical threshold lines; **waiting for authorization** list.
5. **Recent activity** (jobs, incidents, config changes), live.

User-configurable widget layouts are R3 (FR-RPT-004); the MVP dashboard is fixed but driven by the same filter row.

### 6.2 ONU list (FR-UI-004)

- Saved views as tabs: *All*, *Offline / LOS*, *Weak signal*, *Changed < 1 h*, plus user and team views (filters, columns, sort, stored server-side).
- Filter bar: text (SN, customer reference, OLT), status, OLT, PON, model, template, signal band. Every filter maps to an explicit, index-backed API parameter (D25).
- Columns: select, status, customer (name + reference), serial, OLT · PON:ID, model, Rx power (signal badge), last change. Column chooser; widths remembered.
- **Virtualised rendering** (TanStack Virtual) over **cursor-paged** data: only visible rows exist in the DOM. The prototype keeps 20 row nodes for 100,000 rows and renders row 50,000 on scroll.
- Bulk selection → bulk bar (reboot, disable, change template, export). Bulk runs as a job group, serialised per OLT by the executor (D31). Bulk actions over 50 ONUs need type-to-confirm.
- Phones: the same virtual list renders as two-line cards (name, status, location, signal).

### 6.3 ONU detail

![ONU detail, dark](screens/onu-detail-dark.png)

- Header: name, breadcrumb, actions (Resync, Reboot, Disable, Move, Factory reset, Delete). Unsupported actions are disabled with the capability reason (the Huawei reference driver has no factory reset, so the button explains *"capability onu.factory_reset: none"*).
- Tiles: status (with since), ONU Rx (with band and OLT Rx), location (OLT · PON:ID, distance, splitter port), device (model, SN, customer reference).
- Tabs:
  - **Overview:** 7-day Rx with thresholds, 24 h traffic down/up.
  - **Service:** template, flows (VLANs, GEM, rates), sync state.
  - **Events:** status changes, jobs, alarms.
  - **Configuration:** what is applied on the OLT, read back, compared with intent.
- Live: a status change updates the page in place; "Refresh signal now" calls `GET /onus/{onu_id}/diagnostics` (live read, FR-TEL-005, per-OLT rate-limited) and shows the result without a reload.

### 6.4 Unconfigured ONUs and authorize (FR-UI-006)

![Authorize with preview](screens/authorize-preview.png)

1. The list shows serial, model, OLT · PON, first seen, and the **suggested template** with the auto-authorization rule that suggested it.
2. **Authorize** (click 1) opens a drawer with the template preselected, an optional customer reference (carried in webhooks so business systems can match it), and an optional description with its charset explained.
3. **Authorize** (click 2) creates the job. The drawer shows its steps live (validate, allocate ONU ID, register, service ports, verify) and ends with *"CUST-… is online · Rx −19.8 dBm"*, with **Open ONU** and **Authorize next**.
4. **Preview commands** (optional) shows the dry-run plan with the exact commands per step and states that nothing has been sent. The commands follow the chosen template (profile names, one service port per flow).
5. If a step fails, the drawer shows the failed step, the device's response, and that the earlier steps were rolled back (D31).

Fully automatic authorization by rule needs zero clicks; rules are managed under Service templates.

### 6.5 Alarms and incidents

- An incident card on top with probable cause, a **PON tree** highlighting the failed branch (OLT port → 1:4 splitter → 1:32 branches, "28 of 28 LOS" on branch B), evidence ("100 % of branch B in LOS within 6 s; siblings normal; OLT Rx normal"), confidence, affected customer references, and webhook delivery status.
- Alarm table: severity badge, alarm, object, since, acknowledge. Child alarms grouped into an incident are collapsed, with their notifications suppressed. Severity filter, maintenance windows.
- Incidents page (planned): timeline, assignment, notes, affected-customer export.

### 6.6 Jobs

All device changes are jobs (D24). The list shows kind, target, requester, status (queued, running, succeeded, succeeded with warnings, rolled back, failed with drift) and duration. The detail view shows the plan, each step with redacted commands and output excerpt, compensations that ran, and retry for failed bulk items. A jobs drawer opens from any toast.

### 6.7 OLTs and the add-OLT wizard (NFR-USE-001)

- List: status, vendor and family, firmware, certification level (certified, community, experimental, D35), PON utilisation, last backup.
- **Add OLT** wizard, about 2 minutes:
  1. Connection (host, credentials, SNMP).
  2. Detect: shows the matched driver, family, firmware and confidence (D30 detection).
  3. Capabilities: what will and will not work, in plain words.
  4. Discover: runs discovery and links straight to Unconfigured ONUs.
- OLT detail: chassis/board/port grid coloured by state, PON utilisation, health charts, config backups, driver settings form (rendered from the driver's `settings_schema`).

### 6.8 ODN / PON tree and map (R2)

- **Tree:** per PON, from the closure table (D21), with live status per node and loss budget per branch; the same component as the incident tree.
- **Map** (FR-ODN-007): Leaflet with a canvas renderer and server-side clustering for 100k ONUs (only the viewport's clusters are fetched); layers for sites, closures, splitters, routes and ONUs; colour by status with the shapes from §5.3; incident overlay. Tiles configurable (FR-ODN-012).

### 6.9 Configuration, integrations, administration

| Screen | Essentials |
|---|---|
| Config backups | Versions per OLT, side-by-side diff with volatile lines hidden, restore via plan preview |
| Service templates | Neutral flows, VLANs, bandwidth; auto-authorization rules with "test against the last 50 discovered ONUs" |
| Vendor profiles | Synced device profiles and their mapping to templates (FR-SVC-004) |
| Webhooks | Endpoints, event subscriptions, secret rotation, delivery log with request/response, replay, test send |
| API keys | Scoped keys and OAuth clients, last use, expiry, revoke |
| Users & roles | Roles built from API permission names (`x-permission`), MFA status, reseller delegation |
| Audit log | Filters, before/after diff, hash-chain verification status |
| Settings | Thresholds, polling intervals, retention profile (D19), locale and timezone, branding (R3) |

### 6.10 Technician mobile view (FR-UI-009, R3)

Same SPA, phone layout, installable as a PWA:

- Find ONU (search, or scan the serial barcode with the camera).
- Live signal check with a big readout and band, refreshed every 5 s while the screen is open.
- Authorize at install.
- Record GPS (one tap) and splitter port; take a photo.

GPS and photo captures queue locally when offline and sync later. Targets are at least 44 × 44 px, and primary actions sit at the bottom within thumb reach.

![Phone ONU list](screens/phone-onu-list.png)

---

## 7. Data visualisation rules

Charts follow one rule set (checked in the prototype, enforced by an ECharts theme in the product):

- **Form follows the job.** One number → stat tile; change over time → line; distribution → histogram; part of a whole → segmented bar; ranking → horizontal bars. No pies for close values, no dual axes.
- **Colour by job.**
  - Categorical slots in a fixed order. Slots 1–2 (`#257de0`, `#f47230` light; `#338ced`, `#e76624` dark) were validated with a CVD/contrast checker: all checks pass in both modes. The light-mode orange is 2.88:1 against white, so charts using it always carry a legend, direct end labels and a table view.
  - Status colours are used only for status.
  - Single series use slot 1.
- **Marks:** 2 px lines, ≤ 24 px columns with 4 px rounded data ends, 2 px gaps, 10 % area wash, solid hairline grid, dashed reference lines with name and value (thresholds −25 and −27 dBm).
- **Interaction:** crosshair plus one tooltip for all series on line charts; per-mark tooltip on bars; hit areas larger than marks; **keyboard**: charts are focusable and arrow keys move the readout.
- **Every chart has a table view** (toggle), so no value is reachable only by hover.
- Refetch keeps the previous render at reduced opacity; no skeleton flash.
- Dark mode uses its own validated steps, not an inversion.

---

## 8. Interaction patterns

### 8.1 Device changes are jobs

No optimistic UI for device state (D41). An action returns `202` + job; the UI shows a toast with progress and a link, then updates the object when the job's events arrive. The screen never claims a device changed before the device and verify step say so.

### 8.2 Confirmation scaled to risk

| Risk | Example | Pattern |
|---|---|---|
| None | Resync, refresh signal | Immediate |
| Service-affecting, reversible | Reboot, disable | Dialog stating the impact ("drops service for about a minute") |
| Destructive or wide | Delete ONU, bulk > 50, config restore | Type-to-confirm (customer reference or count) |
| Any provisioning change | Authorize, template change, restore | Preview (dry run) available on the same screen |

### 8.3 Capability and permission gating (FR-UI-007, D40)

- **The device cannot do it:** the action stays visible but disabled, with the reason as tooltip *and* accessible description (`aria-describedby`). This teaches what each vendor supports and avoids "where did the button go?".
- **The user may not do it:** the action is not rendered. The API enforces the permission regardless (`x-permission`).
- Capabilities come from the OLT's resolved capability snapshot (D30); permissions come from `GET /auth/me`.

### 8.4 Loading, empty, error

- **Loading:** first load shows a quiet skeleton; refetch keeps the old content at reduced opacity.
- **Empty:** says why and what to do ("Nothing waiting. New ONUs appear here as soon as an OLT reports them.").
- **Error:** inline on the card, with retry. Problem details (RFC 9457) map to friendly text by `code`; the trace ID is copyable for support.

### 8.5 Keyboard

`Ctrl K` / `/` search · `g` then `o` ONUs, `g a` alarms, `g d` dashboard · `j`/`k` move in lists · `x` select row · `Esc` closes overlays. Everything works without a mouse; focus is visible everywhere (2 px ring).

---

## 9. Live updates and scale

- **Transport:** Socket.IO at `/api/v1/realtime` carrying CloudEvents (D27).
- **Subscription scope:** the client joins rooms for what is on screen: tenant summary, an OLT, an ONU, a job. The server never streams the whole fleet to a browser.
- **Applying events:** events patch the TanStack Query cache (row in the visible page, the object page, dashboard counters). Events carry a per-subject `sequence`; stale ones are dropped, and a gap triggers a refetch of that query.
- **Throttling:** events are batched into one render per second per view; a list re-sorts only on user action, never under the user's pointer.
- **Background tabs:** when the tab is hidden, the client leaves rooms; on return it rejoins and refetches stale queries.
- **The live indicator** in the top bar shows connected, reconnecting or paused; users can pause live updates.
- **Lists:** server-side filtering, sorting and cursor pagination (100 rows per page, prefetching the next page while scrolling). Counts come from a separate count query, which is approximate above 10,000 and labelled "≈".

---

## 10. Accessibility (D42)

Target: **WCAG 2.2 AA from the MVP** for all screens, not only core workflows. This raises FR-UI-008, which asked for 2.1 AA in R2.

| Area | Practice |
|---|---|
| Structure | Landmarks (`nav`, `main`), skip link, one `h1` per page, focus moved to `main` on route change, page title updated |
| Keyboard | All actions reachable; drawers and dialogs trap focus and restore it on close; `Esc` closes; command palette uses combobox/listbox semantics |
| Colour | Text ≥ 4.5:1, marks and UI ≥ 3:1 (computed on the design-system page); status = shape + label; links in text underlined |
| Tables | Static tables use `<table>`; the virtual list uses `role="table"` with `aria-rowcount`/`aria-rowindex`; scrollable regions are focusable |
| Charts | `role="img"` with a summary label, keyboard readout, table view |
| Live | Polite live region for job results and status changes, rate-limited; no announcement storms |
| Motion | `prefers-reduced-motion` removes transitions; nothing flashes |
| High contrast | `forced-colors` keeps borders on badges and buttons |
| Touch | Targets ≥ 24 px (WCAG 2.2) everywhere, ≥ 44 px in the technician view |

**Enforcement:** CI runs axe on every route in light, dark and phone layouts plus keyboard flow tests (as `check.mjs` does for the prototype). A violation fails the build.

---

## 11. Internationalisation (FR-UI-003, NFR-I18N-001)

- Every string is externalised (react-i18next with ICU messages for plurals and gender-neutral phrasing). English ships first (D15).
- Numbers, dates, durations and units use `Intl`. Times are shown in the user's timezone (tenant default) with UTC on hover; the API stays UTC.
- **RTL:** CSS logical properties only (`margin-inline-start`, not `margin-left`), so `dir="rtl"` mirrors the layout. Charts keep left-to-right time axes, as is convention.
- Serials, commands and identifiers are never translated or reformatted.

---

## 12. Frontend architecture (D37)

| Concern | Choice | Licence | Why |
|---|---|---|---|
| Framework | React 19 + TypeScript (strict) + Vite | MIT | Largest ecosystem; fits the brief |
| Routing | TanStack Router | MIT | Type-safe routes and **search-param state** (D39) |
| Server state | TanStack Query | MIT | Caching, background refetch, event patching (§9) |
| Tables | TanStack Table + TanStack Virtual | MIT | Headless; virtualised 100k-row lists |
| UI primitives | Radix UI (headless) + own styled components | MIT | Accessible behaviour without a visual theme to fight |
| Styling | Tailwind CSS v4 over the CSS-variable tokens of §5 | MIT | Tokens stay the single source; dark mode by variables |
| Charts | Apache ECharts (D9), tree-shaken, lazy-loaded | Apache-2.0 | Performance with large series; theme from §7 |
| Map | Leaflet + canvas renderer, lazy-loaded | BSD-2 | Brief and FR-ODN-007; clustering server-side |
| API client | `openapi-typescript` + `openapi-fetch`, generated from the contract | MIT | Types cannot drift from the API (D29) |
| Realtime | `socket.io-client` | MIT | Matches the server |
| Forms | React Hook Form with schemas generated from the API | MIT | Same validation rules as the server |
| i18n | i18next / react-i18next | MIT | §11 |
| Tests | Vitest + Testing Library (units); Playwright + axe (e2e, a11y) | MIT / MPL-2.0 (dev only) | §10 |

**Code layout** (`apps/web/src`): `app/` (shell, providers, router), `routes/` (one file per screen), `features/<context>/` (onus, olts, alarms, jobs, … matching the backend bounded contexts), `components/ui/` (design system), `lib/` (api client, realtime, i18n, formatting).

**Serving:** CI builds static assets once. The release artefact contains `apps/web/dist`, which the Fastify server serves same-origin with:
- an SPA fallback;
- immutable caching for hashed files;
- a strict CSP (no inline scripts, no `eval`).

There is no Node build on the server, so cPanel hosting gets the same UI as Docker (D4). Same origin means no CORS for the UI, and the HttpOnly refresh cookie works (D28).

**Theming at runtime:** tokens are CSS variables, so a theme or tenant accent change needs no rebuild.

---

## 13. Performance budgets

| Item | Budget |
|---|---|
| Initial JS (shell + dashboard, excluding charts and map) | ≤ 200 KB gzip |
| ECharts chunk (core + line + bar + custom), lazy | ≤ 160 KB gzip |
| Leaflet chunk, lazy | ≤ 60 KB gzip |
| Largest Contentful Paint, mid-range phone on 4G | < 2.5 s |
| Route change with cached data | < 300 ms |
| Event received → on screen | < 1 s (batched) |
| List scroll | 60 fps; ≤ 100 DOM rows regardless of total |
| Memory, 8-hour NOC session | No growth beyond the query cache limit (oldest queries evicted) |

Budgets are checked in CI (bundle size report, Lighthouse CI on the dashboard and ONU list).

---

## 14. Prototype verification

`node docs/phase-6/prototype/check.mjs --shots <dir>` (Playwright + axe-core). Final run: **ALL CHECKS PASSED**.

The first run found 30 failures; the fixes now shape the product rules:

| Finding | Fix (rule for the product) |
|---|---|
| Search button's accessible name differed from its visible text | Visible text is the accessible name; shortcut via `aria-keyshortcuts` |
| White text on the grey "Warning" segment (3.1:1) | Label ink chosen per fill (near-black on light fills) |
| Links inside text distinguishable by colour only | Underline links inside running text |
| Phone: card headers overflowed by 31–39 px | Card headers wrap; grid children `min-width: 0` |
| Scrollable table regions not keyboard-focusable | Scroll regions get `tabindex="0"` and a label |
| Drawer focus raced a fast second click | Focus helpers tolerate removed targets |

Visual review then caught what automated checks cannot, and each was fixed:
- the online-ONU axis showed repeated "93K" ticks (compact rounding), so full numbers are used when ticks are close;
- the weak-signal count was capped by a list limit;
- the phone search box wrapped onto three lines (it is now an icon with the same accessible name);
- the plan preview used the wrong template's profile names.

---

## 15. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D37 | React 19 + Vite + TypeScript SPA with TanStack Router/Query/Table/Virtual, Radix primitives and Tailwind over CSS-variable tokens; AdminLTE-*inspired* layout built natively; static build served same-origin by Fastify | AdminLTE package (Bootstrap + jQuery); Next.js with SSR | AdminLTE's jQuery plugins fight React and its accessibility is uneven; SSR adds a Node rendering tier cPanel can't host well and an internal tool gains little from it |
| D38 | Design tokens with chosen light and dark sets; reserved status palette, each level with its own shape and a text label; validated chart palette; tenant branding limited to logo, name and one contrast-checked accent | Free theming | Status meaning and accessibility must survive branding and colour-vision differences |
| D39 | The URL holds all view state (filters, sort, tabs, view); saved views stored server-side; UI routes mirror API paths | Component-local state | Shareable, bookmarkable, back-button-safe screens; one mental model for UI and API |
| D40 | Device-unsupported actions are visible but disabled with the capability reason; actions without permission are not rendered | Hide both, or disable both | Teaches vendor differences without cluttering screens with actions the user can never take |
| D41 | No optimistic UI for device state: every change is a job with live steps; a dry-run preview is available for every plan; confirmation is scaled to risk (type-to-confirm for delete, restore and bulk > 50) | Optimistic updates, one confirmation style | The screen must never claim a device changed before verify says so; friction matches consequence |
| D42 | WCAG 2.2 AA for all screens from the MVP, enforced by axe and keyboard e2e tests in CI on every route in light, dark and phone layouts; every chart has a table view. Amends FR-UI-008 (was 2.1 AA, R2) | 2.1 AA for core flows in R2 | Retrofitting accessibility costs more than building it in; the prototype shows it is achievable now |
