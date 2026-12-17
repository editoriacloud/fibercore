# FiberCore OSS — Phase 9: Web UI, increment 4 (field and network)

| Field     | Value |
|-----------|-------|
| Document  | FC-P9-004 |
| Phase     | 9 — Web UI |
| Status    | **Submitted for approval** (D131–D137) |
| Date      | 2026-12-17 |
| Inputs    | FC-P9-001 to FC-P9-003 (approved), UI/UX design FC-P6-001, API FC-P4-001, ODN and reports FC-P8-008, telemetry FC-P8-007 |
| Artifacts | [`network.tsx`](../../apps/web/src/routes/network.tsx), [`map.tsx`](../../apps/web/src/routes/map.tsx), [`field.tsx`](../../apps/web/src/routes/field.tsx), [`components/odn.tsx`](../../apps/web/src/components/odn.tsx), [`lib/odn.ts`](../../apps/web/src/lib/odn.ts), [`lib/geo.ts`](../../apps/web/src/lib/geo.ts), [`lib/views.ts`](../../apps/web/src/lib/views.ts), [`lib/i18n.ts`](../../apps/web/src/lib/i18n.ts), [`i18n/`](../../apps/web/src/i18n), [`public/sw.js`](../../apps/web/public/sw.js), [`public/manifest.webmanifest`](../../apps/web/public/manifest.webmanifest), [`routes-me.ts`](../../server/src/modules/iam/routes-me.ts), [`280_ui_views.sql`](../../server/migrations/280_ui_views.sql), [`test/field-network.test.ts`](../../apps/web/test/field-network.test.ts) |

---

## 1. Summary

Increment 4 takes FiberCore out of the NOC: it shows the **fibre plant** (the documented PON trees and a map), gives **technicians a phone screen** they can install as an app, lets every user **save list views** and choose **columns**, and makes the interface **translatable**, with French, Swahili and Arabic (right-to-left) as the first languages.

| Screen | What works |
|---|---|
| **Fibre network** (`/network`) | Pick an OLT and a PON port; the documented tree shows the PON port, each splitter (ratio, loss, "5 of 8 ports used", ONUs and how many are down behind it) and each ONU (state, Rx, splitter port). **Add splitter** under the port or a splitter (code, ratio, measured loss or the typical one), **Place ONU** on a free splitter port, **Move** a splitter or ONU (a splitter cannot move under itself), **Remove** from the tree. ONUs on the port that are not in the tree are listed beside it with **Place**. **Mismatches** lists ONUs that report from a different PON port than the one they are documented on. Only the documentation changes; nothing is sent to the OLT |
| **Fibre path** (ONU detail tab, and the field view) | The ONU's path hop by hop (PON port › splitters with ratio, port and loss › ONU, plus fibre length and loss where documented), the estimated loss, the class B+ budget margin, the expected and the measured ONU Rx, and a verdict: as expected, **excess loss** (more than 3 dB worse than predicted: check connectors, bends, documentation), **over budget**, or no reading |
| **Map** (`/map`) | Sites, OLTs, enclosures and poles, and ONUs that have coordinates. Drag or arrow keys to move, wheel, double-click or +/− to zoom, 0 fits everything; the view is in the URL, so a link shows the same place. Layers can be switched off. ONUs load for the visible area from zoom 13; labels are placed without overlapping. Selecting a marker shows its details with **Open ONU / Open OLT / PON trees / Directions**. **List** shows every marker as a table (the accessible way to reach them). A background map appears when the operator configures a tile server (§3) |
| **Field** (`/field`, phone first) | Search by serial number, customer reference or description, or **Scan label** with the camera (where the browser can read barcodes). The ONU screen shows the state, a **large Rx readout** that refreshes every 15 s, OLT Rx, distance and age of the reading, and **Read again now**, which takes a fresh optical reading from the OLT and shows the change ("2.3 dB better") after cleaning a connector. **Save my location for this ONU** stores the phone's GPS position on the ONU (for the map). **Directions**, **Reboot** (confirmed), **Full details** and the fibre path |
| **Installable app** | A web manifest, icons (including a maskable one) and a service worker: Chrome, Edge and Safari offer "Install" / "Add to Home Screen"; the installed app opens on the field view. The service worker caches the application's own files only, never API responses (D134) |
| **Columns** (ONU list) | Show, hide and reorder columns (13 available: status, customer, serial, location, model, Rx, last change, OLT Rx, distance, firmware, provisioning, address, tags). The choice is in the URL (`cols=`). Narrow screens keep their compact two-line rows |
| **Saved views** (ONU list) | **Save view** stores the current filters and columns under a name, privately or **shared** with everyone in the organisation (they can use it, not change it). Saved views appear as tabs next to the built-in ones; your own can be renamed, updated, saved as a copy or deleted |
| **Language** (My account) | English, Français, Kiswahili, العربية, or "same as this browser". Saved to the account, so it follows the user to every device; the sign-in page uses the browser's language. Arabic switches the whole layout to right-to-left |

![Fibre network: a documented PON tree](screens/network-tree-light.png)

### 1.1 What was built and checked

| Check | Result |
|---|---|
| UI unit tests (`npm test` in `apps/web`) | 32 pass. New: Web Mercator projection and round trips, zoom around the cursor, fitting points, tile coverage across the date line, scale bar, columns (parse, always-shown column, URL value, grid, reorder), saved views matching the URL exactly, the PON tree helpers (free ports, paths, documented ONUs), fibre path verdicts, language choice, **every catalog translates every message with the same placeholders and nothing stale**, and the service worker skipping the API |
| Server tests (`server/verify.sh`) | New: own preferences (language, time zone, refused unknown time zone), saved views (private by default, shared read-only, owner-only changes, duplicate names), UI config; **Read again now** (one poll, repeated taps reuse it) and the ONU `bbox` filter against the simulator; tile-server configuration and the CSP image source; the Permissions-Policy header |
| Browser checks (`test/e2e.mjs --field`) | 114 checks pass. All routes, including the seven new views, in light, dark and phone layouts (axe WCAG 2.2 AA, console and CSP errors, overflow). New flows: the tree on a seeded PON; place an undocumented ONU on a splitter port and remove it; mismatches; the fibre path; the map (markers, select, keyboard zoom reflected in the URL, list view and back); the field view on a phone (search, open, **a real fresh reading** from the simulator); columns and a shared saved view (create, select, delete); French, then **Arabic with the sidebar on the right, no axe violations and no overflow**, then back; the manifest, icons and a registered service worker |
| Bundle | Main bundle 168 KB gzip (the fibre path is part of the ONU page). Network, map and field load on demand (12 KB gzip together); each language is its own 5–6 KB chunk loaded only when chosen |

### 1.2 Fixes found by this increment's checks

| Fix | Effect before |
|---|---|
| URL parameters that look like numbers are kept (`?q=12345`, `?z=16`) | The router reads them as numbers and the URL check dropped them: a shared link searching for a numeric serial or customer reference opened unfiltered |
| The UI waits and retries when the server answers 429 with a `retry_after` | A burst of page loads from one address (a NOC wall of screens behind one NAT) showed an error box instead of the page a moment later |
| Signal values are isolated from the surrounding text direction | In Arabic, "−18.5 dBm" was shown as "dBm 18.5−" |
| Status names (Online, LOS, Weak, No reading, alarm severities) are translated wherever they are shown | They stayed English inside translated pages |
| "1 ONU", not "1 ONUs" | Counts of one read wrongly in the tree, the port picker and the "not placed" badge |
| Map labels never cover another marker, and clicking a label selects its marker | Labels hid nearby ONUs; only the small symbol was clickable |

## 2. Server additions

The increment needed four small server changes; everything else uses the API as it was.

| Change | Why |
|---|---|
| `GET /auth/views?page=`, `POST /auth/views`, `PATCH/DELETE /auth/views/{id}` and the table `iam.saved_view` (migration `280_ui_views.sql`, row-level security like every tenant table) | Saved views on the server (D131). A user has at most 200; names are unique per user and page |
| `PATCH /auth/me` (`display_name`, `locale`, `timezone`) | Each user's language follows them (D135). Users only; an unknown time zone is refused |
| `POST /onus/{id}/read-optical` (`?wait=`) | **Read again now** (D136). Queues one optical poll of the ONU's OLT; a poll already queued or running, or one that finished in the last 20 seconds, is returned instead, so repeated taps never load the device |
| `bbox` filter on `GET /onus` | The map loads only the ONUs in view |
| `GET /ui/config`; `FC_MAP_TILE_URL` and `FC_MAP_ATTRIBUTION` | The optional map background (D132). The URL must be `https://` with `{z}`, `{x}` and `{y}`; its origin is added to the page's `img-src` and nothing else changes in the CSP |
| `Permissions-Policy: camera=(self), geolocation=(self), microphone=(), payment=(), usb=(), serial=()` on the UI page | The field view may use the camera (label scanning) and location; nothing else may |

All are in the OpenAPI document ([`fibercore-v1.yaml`](../phase-4/openapi/fibercore-v1.yaml)) and the deployment example ([`env.example`](../../server/deploy/env.example)).

## 3. How each screen uses the API

| Screen | Calls |
|---|---|
| Fibre network | `GET /olts`, `GET /olts/{id}/ports?kind=pon`, `GET /odn/tree?pon_port_id=`, `GET /onus?pon_port_id=`, `POST /odn/splitters`, `PUT/DELETE /odn/tree/splitters/{id}`, `PUT/DELETE /odn/tree/onus/{id}`, `GET /odn/mismatches` |
| Fibre path | `GET /onus/{id}/optical-path` |
| Map | `GET /ui/config`, `GET /olts`, `GET /sites`, `GET /odn/nodes?bbox=`, `GET /onus?bbox=` (zoom 13 and closer) |
| Field | `GET /onus?q=`, `GET /onus/{id}` (every 15 s), `POST /onus/{id}/read-optical?wait=30`, `PATCH /onus/{id}` (location, If-Match), `POST /onus/{id}/reboot` |
| Columns and saved views | `GET /auth/views?page=onus`, `POST /auth/views`, `PATCH/DELETE /auth/views/{id}` |
| Language | `PATCH /auth/me`, then `GET /auth/me` |

**Map tiles.** Without `FC_MAP_TILE_URL` the map shows markers on a plain grid with a scale bar, and the browser contacts no other server. To show streets, point it at a tile service you may use: your own (for example a self-hosted OpenStreetMap tile server) or a commercial one. The public OpenStreetMap servers have a usage policy that does not allow heavy or commercial use. Set `FC_MAP_ATTRIBUTION` to the credit line the service requires.

## 4. Behaviour rules

1. **Documentation is not configuration.** Placing, moving and removing in the PON tree changes FiberCore's records only; every such dialog says so. Changes are audited and emit `odn.tree_changed`.
2. **Splitter ports are suggested, not forced.** The first free output port is pre-selected; "Not recorded" is allowed for plant whose port numbers are unknown.
3. **The map draws in a fixed direction.** In right-to-left languages the page mirrors but the map does not, since north and east do not change with the language.
4. **Fresh readings are shared.** One "Read again now" reads the whole OLT's optical levels; other technicians tapping within 20 seconds get the same reading instead of a new poll.
5. **Location from a phone is rounded to 6 decimals (about 0.1 m)** and saved with the ONU's version (If-Match), so it never overwrites someone else's edit.
6. **Saved views are exact.** A view tab is selected only when the URL's filters and columns are exactly the view's; changing a filter deselects it until saved again.
7. **Untranslated text stays English.** Pages not yet extracted (§5) show English inside a translated shell; the language setting says so.

## 5. Gaps and what is left

| Item | State | Proposed |
|---|---|---|
| Translation coverage | The shell, navigation, search, shared components, error messages, the ONU list and all increment-4 pages are extracted (276 messages). The dashboard, OLT, alarm, job, template and administration pages are still English | Extract page by page; the catalog test then requires each new message in every language (D135) |
| Problem details from the server | Error titles are translated; the server's `detail` text is English | Send `Accept-Language` and translate the server's messages, or map more problem codes in the UI |
| Map editing | Coordinates are set from the field view (GPS) or the ONU edit form; enclosures and sites through the API | Drag-to-place markers and drawing cable routes (`route_geojson`) on the map |
| Offline field use | The installed app opens without a network but shows no data | Deliberately: see D134 |
| Saved views elsewhere | ONU list only | The same `page` mechanism for alarms, jobs and the audit log |

## 6. Screens

| | |
|---|---|
| ![Map with sites, OLT, enclosures and ONUs](screens/map-light.png) | ![Field view on a phone](screens/field-phone.png) |
| ![Fibre path with the loss budget](screens/fibre-path-light.png) | ![Arabic, right to left](screens/rtl-arabic.png) |
| ![Placing an ONU on a splitter port](screens/network-place-light.png) | ![Fibre network in dark mode](screens/network-tree-dark.png) |

---

## 7. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D131 | Saved views and each user's language are stored on the server (`iam.saved_view`, `PATCH /auth/me`); views are private unless shared, and shared views are read-only to others | Browser storage only | Views and language follow the user to the NOC wall, the laptop and the phone; a team lead can share "Weak signal on Harbour" with the shift |
| D132 | FiberCore draws the map itself (Web Mercator, SVG markers, 13 KB gzip); a tile background only when `FC_MAP_TILE_URL` is set, and only that origin is added to the CSP | A map library with a public tile server by default | By default no customer locations or browsing go to a third party, the CSP stays `'self'`, it works on isolated networks, and public tile servers' usage policies are respected |
| D133 | Visible columns live in the URL (`cols=`) and are part of a saved view | A per-user column preference | Same rule as all view state (D39): a shared link shows exactly the same table |
| D134 | The installable app caches only FiberCore's own files, never API responses; it opens on the field view | Cache ONU data for offline use | A lost or stolen phone holds no customer data, and every reading a technician sees is live; field work needs the network anyway to read the OLT |
| D135 | Translations are keyed by their English text, loaded per language on demand, with no i18n library; first languages English, French, Swahili and Arabic; extraction continues page by page and a test fails on any untranslated, stale or placeholder-mismatched message | An i18n library and translating every page at once | Small (each language 5–6 KB gzip), readable code, an RTL language from the start so layout problems surface now; the test keeps catalogs complete as pages are extracted |
| D136 | `POST /onus/{id}/read-optical` queues an optical poll of the whole OLT, reusing one queued, running or finished in the last 20 s; it needs `onu:read` | A single-ONU optical read in the driver contract | Drivers already read optics per OLT in one command; the reuse window protects the device from repeated taps by several technicians |
| D137 | The PON tree is edited in the UI as documentation (place, move, remove; splitter loss measured or typical); nothing is sent to the OLT | Infer the tree from the OLT | OLTs do not know passive splitters; the documented tree is what fault localisation (FC-P8-008) and the fibre path use |
