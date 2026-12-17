# FiberCore OSS — Phase 10: API contract, reference and SDK

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-001 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Submitted for approval** (D138–D141) |
| Date      | 2026-12-17 |
| Inputs    | Project brief ("Everything available through API. Provide OpenAPI documentation. Provide Swagger UI. Generate SDKs where possible."), SRS FR-API-001, API design FC-P4-001 §12–13, Phases 8 and 9 |
| Artifacts | [`fibercore-v1.yaml`](../phase-4/openapi/fibercore-v1.yaml), [`test/openapi.test.ts`](../../server/test/openapi.test.ts), [`modules/apidocs`](../../server/src/modules/apidocs/index.ts), [`packages/sdk`](../../packages/sdk/README.md), [`test/sdk.test.ts`](../../server/test/sdk.test.ts), [`served-spec.mjs`](../../packages/sdk/scripts/served-spec.mjs) |

---

## 1. Why this phase

Your brief ends at Phase 8 (backend modules); Phase 9 added the web UI. Checked against the brief and the SRS, the largest remaining gap was the API contract itself:

- **The server did not serve its API document or Swagger UI**, both required by the brief and planned in FC-P4-001 (`/api/v1/openapi.json`, `/api/docs`).
- **The document had drifted from the server.** It described 121 operations, but the server had 186. 70 routes were missing, including users, roles, audit, regions, credential sets, thresholds, maintenance windows and reports. Of the documented operations:
  - 25 named a different permission from the one the server checks;
  - about 50 had different request fields or query parameters, for example sites take `lat`/`lng`, not `location`;
  - 22 response schemas listed fields the server never sends, or missed fields it does send;
  - 6 described operations that do not exist.
- **There was no SDK.** FC-P4-001 §13 planned a TypeScript SDK for the MVP.

An integrator following the old document would have sent wrong fields and been refused. An SDK generated from it would have had wrong types. This phase makes the document true and keeps it true.

## 2. What was built

| Part | What it does |
|---|---|
| **Contract test** (`server/test/openapi.test.ts`) | Boots every module and compares the live route table with the document. It fails on: a route that is not documented; a documented operation that does not exist (unless marked planned); a permission that differs; a request body whose fields or required fields differ; query parameters that differ; a planned marker left on something that is now built. It runs with the server tests and `verify.sh` |
| **Complete document** | 186 operations on 131 paths. The 70 missing operations were drafted from the routes' own validation schemas and from real responses recorded while the server test suite ran, then given summaries by hand. Wrong permissions and request shapes were corrected from the code. The 22 drifted response schemas were rebuilt from recorded responses, keeping existing descriptions. Named schemas were added for User, Role, Region, CredentialSet, OnuModel, Threshold, MaintenanceWindow, AutoAuthorizationRule, AuditEntry, DeviceCommand, Driver, Session and Permission. It passes Redocly's `recommended` rules with no warnings |
| **Planned items** | `x-release` marks what is designed but not built: OAuth2 client credentials, bulk ONU actions on the server (the UI runs them in the browser, D119), ONU live diagnostics, per-ONU capabilities, service change (reprovision), and the `Idempotency-Key` header. The design document keeps them; the served document and the SDK leave them out, so nobody is promised something the server does not do |
| **`GET /api/v1/openapi.json`** | The document for this build: planned items removed, build version in `info.x-fibercore-version`. 30 KB gzipped. Public, like Swagger UI below: it describes the API, holds no data, and every operation still needs its own permission |
| **Swagger UI at `/api/docs/`** | Served from the release itself, with no CDN, so it works on isolated networks and on cPanel. It uses a strict CSP with no inline scripts or styles, and only the server's own document. Operations are grouped by area with a filter; **Authorize** takes an API key. Linked from the sidebar ("API reference") |
| **TypeScript SDK** (`packages/sdk`) | Types are generated from the served document with `openapi-typescript`. A small client of about 190 lines with no runtime dependencies provides: typed `get/post/put/patch/delete` (a wrong path, missing parameter or wrong body is a compile error), API key or token auth, `If-Match`, `FiberCoreError` carrying the RFC 9457 problem, `paginate()` over cursors, and `waitForJob()` long-polling. It retries after 429/503 using the server's advised wait, **only for GET, PUT and DELETE**, never for POST |
| **SDK checks** | Unit tests for URLs, auth, retries and pagination. Compile-time tests (`@ts-expect-error`) that wrong calls do not compile. A test that fails when the generated types are out of date. A test in the server suite that drives the real API through the SDK: create, read, `If-Match` update, a stale ETag answered with 412, pagination, delete, 404 and 401 |

![API reference](screens/api-reference.png)

### 2.1 Server changes

| Change | Why |
|---|---|
| New module `apidocs` serving the two endpoints above | Brief: OpenAPI and Swagger UI |
| `POST /onus/{id}/factory-reset` validates its body (`reason`), like the other ONU actions | It accepted any body; found by the contract test |
| Build writes `dist/apidocs/` (document plus Swagger UI files with their Apache-2.0 licence) | One self-contained release, as before |

No other server behaviour changed: where the document and the server disagreed, the document was corrected to match the server.

### 2.2 Checks

| Check | Result |
|---|---|
| Server tests | 154 pass, including the contract test, the API docs module test and the SDK test against the real API |
| SDK (`packages/sdk`) | 6 tests pass; `tsc --strict` clean |
| Web UI | 32 unit tests pass. Browser checks: 105 pass (all pages, light, dark and phone, axe WCAG 2.2 AA) |
| Swagger UI in Chromium | Loads all 19 groups with no console or CSP errors |
| `verify.sh` against the built release | New check: the document is served publicly with more than 140 operations and nothing planned; the Swagger page has a strict CSP; its bundle is served gzipped |
| Redocly lint | Valid, no warnings |

## 3. How to use it

- **Browse:** open `https://<your server>/api/docs/`, or choose **API reference** at the bottom of the sidebar. Create an API key under Administration › API keys, then paste it into **Authorize**.
- **Generate a client in another language:** point any OpenAPI 3.1 generator (for example `openapi-generator` for PHP or Python) at `https://<your server>/api/v1/openapi.json`.
- **TypeScript:** see [`packages/sdk/README.md`](../../packages/sdk/README.md).
- **Changing the API:** change the route and the YAML together. The contract test names any difference. Run `npm run sdk:generate` to refresh the SDK types.

## 4. Gaps and next steps

| Item | State | Proposed |
|---|---|---|
| Response bodies | Rebuilt from recorded responses and audited against them. The contract test checks requests but not responses | Add response checks to the server tests for the main entities |
| Planned API items | `Idempotency-Key`, OAuth2 client credentials, service change (reprovision), ONU live diagnostics, server-side bulk actions | Build them in a later step; each removes its `x-release` marker and the test then requires it |
| PHP and Python SDKs (FC-P4-001 §13, R2) | Any generator works from the served document | Publish generated packages once the licence (D12) is decided |
| SRS inventory not yet built | ODF and patch-panel ports, SFP modules as assets, warehouses and stock movements (FR-INV-021/022/025), splice records (FR-ODN-004). The tables exist; the APIs and screens do not | **Next:** Phase 10 step 2, physical plant and stock: APIs, documentation through this contract, and UI screens |
| Documentation set in the brief | Deployment guide and design documents exist; the user, administrator and operations manuals, and the developer, driver SDK and security guides, are not written yet | Phase 10 step 3 |
| Translations | Pages outside increment 4 are still English (D135) | Continue page by page alongside the steps above |

## 5. Screens

| | |
|---|---|
| ![Swagger UI overview](screens/api-reference.png) | ![An operation with its request body](screens/api-reference-operation.png) |

---

## 6. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D138 | The hand-written OpenAPI document is the contract, and a server test enforces it against the live routes: paths, methods, permissions, request fields and query parameters. Planned items carry `x-release` and are left out of what is served | Generate the document from the route schemas at runtime (as D8 intended) | Route schemas hold validation, not descriptions or response types; generation would lose the hand-written explanations and examples. The test gives the same guarantee, that the document cannot drift, while keeping a readable document |
| D139 | The served document and Swagger UI ship inside the release at `/api/v1/openapi.json` and `/api/docs/`, public, with a strict CSP and no CDN | Load Swagger UI from a CDN; require sign-in to read the document | Works offline, on isolated networks and on cPanel. The document holds no data; publishing what an API accepts is normal, and every operation still checks its permission |
| D140 | TypeScript SDK: types generated from the served document, a small fetch client with no runtime dependencies, the generated file committed and checked by a test; automatic retries only for GET, PUT and DELETE | A fully generated client (more code, runtime dependencies); retry everything | Small and auditable, and runs everywhere. A retried POST could reboot an ONU twice; until `Idempotency-Key` exists, only repeat-safe methods are retried |
| D141 | Where the document and the server disagreed, the document was corrected to match the server; the only behaviour change is that factory reset now validates its body. Unbuilt items (`Idempotency-Key`, OAuth2) are marked planned rather than promised | Change the server to match the old document | The server's behaviour is what the web UI and the tests depend on; the old document was wrong in places nobody relied on |
