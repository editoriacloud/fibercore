# FiberCore OSS — Phase 9: Web UI, increment 1

| Field     | Value |
|-----------|-------|
| Document  | FC-P9-001 |
| Phase     | 9 — Web UI (built against the API from the approved Phase 6 design) |
| Status    | **Proposed** (D109–D117), awaiting approval |
| Date      | 2026-12-17 |
| Inputs    | UI/UX design FC-P6-001 (D37–D42) and its prototype, API FC-P4-001, deployment FC-P7-001, backend modules FC-P8-001…008 |
| Artifacts | [`apps/web/`](../../apps/web/): the React SPA. [`server/src/platform/webui.ts`](../../server/src/platform/webui.ts): same-origin serving. [`apps/web/test/e2e.mjs`](../../apps/web/test/e2e.mjs): browser checks. [`screens/`](screens/): screenshots |

---

## 1. Summary

The first UI increment is the operator's daily loop from the Phase 6 design, now working against the real API: **sign in or set up → dashboard → find an ONU → check it → act on it → authorize new ONUs → watch alarms, incidents and jobs**. It ships inside the same single artefact as the server: `npm run build` at the repository root builds the UI and copies it into `server/dist/public`. cPanel, plain Linux and Docker therefore get the same UI with nothing extra to install.

| Screen | What works |
|---|---|
| Setup and sign-in | First-run setup (setup token, organisation, first admin), sign-in, TOTP step, silent token refresh from the HttpOnly cookie, sign-out |
| Shell | Sidebar grouped by intent, filtered by permission, with counts (unconfigured, critical + major alarms). Collapsible, a drawer on phones. Command palette (Ctrl K or `/`) over ONUs, OLTs and pages. `g d/o/u/l/a/j` shortcuts. Live indicator (pause and resume). Light/dark toggle |
| Dashboard | ONUs online (hero), offline/LOS split (power off neutral), weak signal, active alarms by severity; each tile links to the filtered list. Open-incident banner, status segmented bar, online share per OLT, receive-power histogram with −25/−27 dBm lines, waiting for authorization, recent jobs |
| ONUs | Saved views (all, offline/LOS, weak, online), text/OLT/status/signal filters held in the URL, cursor paging with the next page prefetched, virtualised rows (cards on phones), `j`/`k`/Enter |
| ONU detail | Status, Rx, location and device tiles. Reboot, disable/enable, factory reset (disabled with the capability reason), delete (type-to-confirm). Each action is a job with live steps. Rx chart (24 h / 7 d / 30 d) with thresholds, 24 h traffic, status history, details |
| Unconfigured | List with model, PON, Rx and first seen. **Authorize → Authorize** in a drawer (template preselected, customer reference, description with its charset explained). **Preview commands** (dry run, nothing sent). Live job steps, then **Open ONU** / **Authorize next**. Ignore for 7 days |
| OLTs | List (reachability, vendor, firmware, ONU and PON counts, last backup and sync). Detail: device facts, busiest PON ports, the driver's capability table, Sync / Discover / Back up config as jobs |
| Alarms | Active and acknowledged alarms with severity filter and acknowledge. Incidents tab: probable cause, location, affected and recovered counts, confidence, acknowledge |
| Jobs | List with status filter (polls while jobs run). Drawer (`?job=<id>`, shareable) with steps, commands, errors, rollback, plan, result and cancel |

![Dashboard](screens/dashboard-light.png)

### 1.1 What was built and checked

| Check | Result |
|---|---|
| `apps/web/test/e2e.mjs` against a server with a simulated 303-ONU OLT: 12 routes × light, dark and phone; axe-core 4 WCAG 2.0/2.1/2.2 A+AA, console errors, CSP violations, horizontal overflow | **0 failures** |
| Flows: sign-in through the form; palette search by serial and Enter; capability gating (disabled + accessible reason); type-to-confirm; `g o`; chart keyboard readout and table view; authorize: preview shows `ont add …`, real authorize job succeeds, **Open ONU** | **48/48 pass** |
| Unit tests (formatting, status language, realtime invalidation map, URL sanitising) | 8/8 |
| Server: web UI serving test, authorize preview test, dashboard report test | pass (server suite) |
| Initial JS (whole SPA, no lazy chunks yet) | **154 KB gzip** (budget 200 KB, §13 of FC-P6-001) |

Visual review caught what the checks could not: overlapping threshold labels, legend shapes stacked above their text, wrapping filters, orphaned tile notes and squeezed bars on phones. A drawer placed inside the subtree it made `inert` was caught by the authorize flow test. All of these were fixed.

![Authorize with preview](screens/authorize-preview-light.png)

---

## 2. Structure (one repository, one artefact)

```
apps/web/
  index.html, vite.config.ts, tsconfig.json, package.json
  src/
    main.tsx            providers: query cache, session, realtime, router
    router.tsx          routes mirror API paths; search params validated (D39)
    styles.css          Phase 6 tokens and components (from the verified prototype) + product additions
    lib/                api client, session, realtime, formatting, types (pure parts unit-tested)
    components/         shell + palette, ui (badge, card, drawer, confirm, toast…), job, charts
    routes/             auth, dashboard, onus, onu-detail, unconfigured, olts, alarms, jobs
  test/                 unit tests (node --test), e2e.mjs (Playwright + axe)
```

| Command (repository root) | Does |
|---|---|
| `npm install` | Installs server and web dependencies (postinstall) |
| `npm run build` | Builds `apps/web/dist`, then `server/dist` with the UI in `public/` |
| `npm test` | Server, SDK, drivers and web unit tests |
| `npm run dev:web` | Vite dev server with `/api` and realtime proxied to `FC_DEV_API` (default `http://localhost:3000`) |
| `npm run verify` | Also builds and unit-tests the UI and checks the artefact serves it |

**Trying it without hardware:** start the server, then run `node server/dist/server.js simulate-olt --onus 300 --chaos`. This simulates a Huawei MA5800 with 303 ONUs (a few LOS, offline or weak) and 5 waiting for authorization, and changes one ONU's state every 15 s. Add it as an OLT at `127.0.0.1:2222` (user and password `admin`), then run Sync.

---

## 3. Serving (D114)

`server.js` reads `public/` once at start, keeps the files in memory and gzips text files once.

| Request | Response |
|---|---|
| `/assets/*` (hashed) | `cache-control: public, max-age=31536000, immutable`, gzip when accepted, ETag / 304 |
| Any other path without an extension | `index.html` (SPA fallback), `no-cache`, strict CSP |
| `/api/*`, `/health/*`, `/metrics` that match no route | RFC 9457 `not_found`, never HTML |
| A missing file with an extension (an old tab after a deploy) | 404, never `index.html` |

The CSP is `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. There is no `unsafe-inline` and no `unsafe-eval`. React sets styles through the CSSOM, which CSP allows. Without a built UI the server shows a one-line notice.

---

## 4. Behaviour rules carried from Phase 6

- **Access token in memory only.** On a 401 the client refreshes once through the cookie (with `X-Requested-With: fibercore`, the server's CSRF guard), then retries. Concurrent refreshes share one request. The token is also refreshed a minute before it expires.
- **No optimistic device state (D41).** Actions return a job, and the UI shows its steps until it finishes.
- **Realtime marks queries stale (D115).** Socket.IO uses the access token, and topics cover ONU, OLT, alarm, incident, job and configuration events. Events never patch the cache. Refetches are batched to once a second, and hidden tabs disconnect and refetch when shown again.
- **Gating (D40).** Actions the user has no permission for are not rendered. Actions the device cannot do are disabled with the reason as tooltip and `aria-describedby`.
- **Errors.** Problem `code` maps to plain words, plus the server's detail and a copyable trace ID.
- **Accessibility.** Skip link, focus moved to `main` on route change, page titles. Drawers make the shell `inert`, close with Esc and restore focus. The palette is a combobox + listbox. Charts are `role="img"` with a summary, arrow-key readout and a table view. Status is shown by shape and label. `prefers-reduced-motion` and `forced-colors` are respected.

---

## 5. API changes in this phase

| Change | Why |
|---|---|
| `POST /discovery/unauthorized-onus/{id}/authorize?dry_run=true` | The contract already listed `DryRun`, but the server rejected it. The preview now returns the plan with exact commands, sends nothing, leaves the ONU pending and is not audited |
| `GET /reports/signal-levels`, `GET /reports/signal-histogram` | The dashboard needs counts per signal band and a 1 dB histogram computed in one scoped query, not 100k rows in the browser |
| `simulate-olt --onus N --chaos` | A realistic demo and test fleet |
| Static serving of `public/` (replaces the single `/` route) | §3 |

---

## 6. Not in this increment (next ones)

| Next | Items |
|---|---|
| Increment 2 (configuration) | Add-OLT wizard (connection → detect → capabilities → discover), service templates and auto-authorization rules, config backups with diff, ONU edit (customer reference, description, template change), bulk actions with type-to-confirm over 50 |
| Increment 3 (administration and integrations) | Users and roles, API keys, webhooks with delivery log and replay, audit log with chain verification, thresholds and settings, branding |
| Increment 4 (field and network) | ODN tree and map (Leaflet), technician phone view (PWA), i18n extraction (react-i18next) with RTL check, saved views stored server-side, column chooser |
| Server gaps the UI will need | Live ONU diagnostics (`GET /onus/{id}/diagnostics`, the "Refresh signal now" button); incident affected-customer export |

---

## 7. Screens

| | |
|---|---|
| ![ONU list, offline/LOS view](screens/onus-light.png) | ![ONU detail, dark](screens/onu-detail-dark.png) |
| ![Alarms, dark](screens/alarms-dark.png) | ![Phone ONU list](screens/phone-onus.png) |

---

## 8. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D109 | The UI lives in `apps/web` in the same repository. The root `npm run build` builds it into `server/dist/public`, so there is one artefact for every target | A separate repository, or a separately deployed static site | One clone, one build, one upload; same origin, so no CORS and the HttpOnly refresh cookie works (D28) |
| D110 | Styling is plain CSS over the Phase 6 tokens, taken from the verified prototype. Amends D37's Tailwind row | Tailwind v4 | The tokens and components already passed axe in three layouts; Tailwind would add a build layer and re-implement them for no user gain. Tokens stay CSS variables (runtime theming) |
| D111 | Overlays use the native `<dialog>` (confirm, palette) and an own drawer with an `inert` background. Radix only where a primitive is really needed. Amends D37's Radix row | Radix for everything | Native elements give focus trapping and top-layer behaviour for free, with less JS; the e2e flows cover keyboard and focus |
| D112 | A thin hand-written API client and the response types the UI reads, checked by the e2e run against the real server. Types generated from the OpenAPI file come with a contract-conformance test. Amends D29 for the UI | Generate now with openapi-typescript | The contract and the server differ in places (this phase found one), so generated types would compile against a contract the server does not yet honour |
| D113 | Charts are small accessible SVG components (segmented bar, horizontal bars, histogram, line) following FC-P6-001 §7. ECharts (D9) is lazy-loaded later for large time series | ECharts now | 154 KB gzip for the whole SPA; every chart has a keyboard readout and a table view |
| D114 | The server serves the UI itself (§3): files held in memory, gzip once, immutable hashed assets, SPA fallback except API, health and metrics, strict CSP with no inline script or style | `@fastify/static` or a reverse proxy | No dependency; identical on cPanel, systemd and Docker; tested |
| D115 | Realtime in the UI only marks queries stale (batched per second); it never patches device state; hidden tabs disconnect | Patch the cache from events | Simpler and always consistent with the server (D41); the event-to-query map is unit-tested |
| D116 | API additions: authorize `dry_run` (contract fix), the `signal-levels` and `signal-histogram` reports, `simulate-olt --onus/--chaos` | Compute aggregates in the browser | Scales to 100k ONUs; demo and tests use a realistic fleet |
| D117 | UI quality gate: `apps/web/test/e2e.mjs` (axe WCAG 2.2 AA, console and CSP errors, overflow in light, dark and phone, plus key flows) runs before every release against a seeded server. `verify.sh` builds and unit-tests the UI and checks the artefact serves it | Unit tests only | Catches what unit tests cannot; it found the inert-drawer bug in this phase |
