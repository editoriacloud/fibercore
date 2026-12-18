# FiberCore OSS — Developer Guide

| Field | Value |
|---|---|
| Document | FC-GUIDE-DEV |
| Applies to | 0.9.0-dev |
| Audience | Developers changing FiberCore itself |
| See also | [Testing guide](testing-guide.md), [Driver SDK guide](driver-sdk-guide.md), [Diagrams](diagrams.md), [decisions log](../decisions.md) |

---

## 1. Repository layout

```
fibercore/
├── server/                 Fastify API + workers: one bundled server.js for every role
│   ├── src/main.ts         entry point and CLI (start, migrate, keygen, …)
│   ├── src/app.ts          HTTP app: health, metrics, security headers, module mounting
│   ├── src/platform/       config, db (RLS tenancy), crypto, jobs, leases, leader, outbox, realtime, web UI serving
│   ├── src/modules/        bounded contexts: iam, audit, inventory, jobs, drivers, provisioning,
│   │                       faults, telemetry, config, webhooks, odn, reports, collector, apidocs
│   ├── migrations/         forward-only SQL migrations (000_… to 290_…)
│   ├── test/               node:test suites (+ helpers/)
│   ├── deploy/             Dockerfile, compose, systemd, proxies, Helm charts, env.example
│   ├── build.mjs           esbuild → dist/server.js, dist/apidocs/openapi.json, migrations, public/
│   └── verify.sh           full verification of the built artefact
├── apps/web/               React 19 + Vite + TanStack Router/Query single-page app
│   ├── src/routes/         one file per page      src/components/   shell, ui kit, charts
│   ├── src/lib/            API client, realtime, i18n, helpers     src/i18n/   fr, sw, ar catalogs
│   └── test/               unit tests + e2e.mjs (Playwright browser checks)
├── packages/
│   ├── driver-sdk/         the driver contract, SafeToken commands, CLI engine, plan executor, simulator
│   ├── drivers/            bundled drivers: Huawei MA5600/MA5800 family, generic SNMP
│   └── sdk/                typed TypeScript client generated from the OpenAPI document
├── docs/                   phase documents (design + module write-ups), guides/, decisions.md
└── deliverables/           release and source zips
```

## 2. Set up

Requirements: Node.js 22.18+, PostgreSQL 15+ (local), git.

```sh
git clone https://github.com/editoriacloud/fibercore.git && cd fibercore
npm install                         # root postinstall installs server, apps/web and packages/sdk
createdb fibercore_dev              # owned by a NON-superuser role (RLS must apply)
cat > .env <<'EOF'
DATABASE_URL=postgres://fc_dev:secret@localhost/fibercore_dev
FC_MASTER_KEY=<node -e "console.log(require('crypto').randomBytes(32).toString('base64'))">
FC_PUBLIC_URL=http://localhost:3000
NODE_ENV=development
EOF
npm run build && npm start          # http://localhost:3000, setup token in the log
node server/dist/server.js simulate-olt --ssh-port 2222 --onus 300   # a fake OLT to add (user/password admin/admin)
```

For UI work, keep the server running and start Vite with hot reload: `npm run dev:web` (proxies `/api` and realtime to `FC_DEV_API`, default `http://localhost:3000`).

The server runs TypeScript directly in tests (Node's type stripping); `npm run build` is needed for `server.js`. TypeScript is checked with `npx tsc --noEmit -p server` and `-p apps/web`.

## 3. Architecture in one page

- **One artefact, many roles.** `FC_ROLE` chooses which parts run: `api`, `worker` (jobs), `poller` (telemetry), `scheduler` (single leader), or `collector`. Coordination uses PostgreSQL only: job leases with `FOR UPDATE SKIP LOCKED`, advisory-lock leadership, an outbox for events.
- **Modules** (`FcModule`, `server/src/platform/modules.ts`) register routes, jobs, periodic tasks, metrics, NOTIFY channels (`ctx.listen`, all on the process's one LISTEN connection) and CLI commands through a `ModuleContext`. They are listed in dependency order in `server/src/modules/index.ts`. A module only uses another module through what its `index.ts` exports.
- **Tenancy:** every request runs in `db.tenant(tenantId, tx => …)`, which sets the tenant for row-level security. `db.system(…)` is for platform tasks only.
- **Device work** always goes through jobs: a driver turns an intent into a **plan**; the core's `PlanExecutor` runs it with one writer per OLT, persists each step, verifies, and rolls back.
- **Events:** state changes are written to the outbox in the same transaction (`emit`), then fan out to webhooks and Socket.IO realtime.

The diagrams are in [diagrams.md](diagrams.md); the decisions behind them in [decisions.md](../decisions.md).

## 4. Adding to the API — the checklist

A new endpoint is not finished until all of these are done. This is how every Phase 8–10 module was built.

1. **Migration** (`server/migrations/NNN_name.sql`, next free number). Forward-only, expand-only (add tables, nullable or defaulted columns, indexes). A tenant table gets a `tenant_id` column and `SELECT fc.enable_tenant_rls('schema.table');`, which enables and forces row-level security with the tenant policy. Never edit an applied migration.
2. **Permission** in `server/src/modules/iam/permissions.ts` (`resource:action` with a description), and add it to the built-in roles that need it.
3. **Route** in the module, mounted with `ctx.routes(plugin)` under `/api/v1`. A real example (`server/src/modules/inventory/stock.ts`):
   ```ts
   api.patch('/technicians/:id', {
     config: { permission: 'stock:write' },
     schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: TECH_PROPS } },
   }, async (req) => {
     const p = tenantWide(req, 'stock:write');           // principal; refuses OLT-scoped roles here
     const id = (req.params as { id: string }).id;
     return db.tenant(p.tenantId, async (tx) => {         // row-level security for this tenant
       await one(sql`SELECT id FROM inv.technician WHERE id = ${id} FOR UPDATE`.execute(tx), 'technician');
       await sql`UPDATE inv.technician SET … WHERE id = ${id}`.execute(tx);
       await auditInTx(req, tx, { action: 'technician.update', targetType: 'technician', targetId: id });
       return one(sql`${TECH_SQL} WHERE t.id = ${id}`.execute(tx), 'technician');
     });
   });
   ```
   For resources with a `version`, honour `If-Match` (`ifMatch(req)`) and return an `ETag`. Emit an outbox event (`emit(tx, …)`) when integrators need to know.
   Use the shared helpers: `Problem(code, detail)` for errors (RFC 9457), `page()`/`Cursors` for cursor pagination, `LIMIT_SCHEMA`, `assertTenantWide`/`oltScope`/`canOnOlt` for scoped roles. PostgreSQL constraint errors map to API problems automatically (unique → `409 duplicate_identifier`, foreign key → `409 conflict`, check → `422 validation_failed`), so let the database enforce invariants.
4. **OpenAPI:** describe the operation in `docs/phase-4/openapi/fibercore-v1.yaml` with `x-permission`, schemas and examples. The contract test (`server/test/openapi.test.ts`) fails if a route and the document disagree (paths, methods, permissions). Lint: `cd docs/phase-4/openapi && npx -y @redocly/cli@1 lint fibercore-v1.yaml`.
5. **Webhook event** (if any): add it to `server/src/modules/webhooks/catalog.ts` and the document.
6. **SDK:** `npm run sdk:generate` at the root regenerates `packages/sdk/src/schema.ts`; its test fails while it is stale.
7. **Tests** in `server/test/` against a real database (see the [Testing guide](testing-guide.md)).
8. **UI** (if any): a page in `apps/web/src/routes/`, registered in `router.tsx`, with a nav item in `components/shell.tsx` gated by the permission. All visible text goes through `t()`/`tk()`, then add the translations (§6).
9. **Docs:** a write-up in `docs/phase-N/` and decisions in `docs/decisions.md`.

## 5. Coding rules

- TypeScript strict; no `any` in new code without a reason in a comment.
- No duplicated logic: shared helpers live in `platform/` or the owning module's exports.
- Validate at the edge (JSON schema with `additionalProperties: false`) and enforce invariants in the database (CHECK, UNIQUE, FK).
- No string concatenation in SQL (kysely `sql` template) or device commands (`cmd` + `SafeToken`).
- Every write is audited in the same transaction. Every route declares one permission.
- Errors are `Problem`s with a stable `code` and a sentence a person can act on.
- UI: accessible (WCAG 2.2 AA; axe runs in the browser checks), works on a phone, light and dark, no inline styles that break the CSP, colour never the only signal.
- Explain architectural choices before implementing them: new decisions go in `docs/decisions.md` for approval.

## 6. Translations

The UI is keyed by the English text: `t('Reboot')`, `tk('Stock')` (for labels defined outside components). Catalogs are `apps/web/src/i18n/{fr,sw,ar}.ts`. After adding text:

```sh
cd apps/web && node src/i18n/keys.mjs > /tmp/messages.txt   # every key used in src/
```

Add the missing keys to each catalog. The web test suite fails if any catalog misses a key, so an untranslated string cannot ship.

## 7. Build and release

```sh
npm run build                          # web UI then server → server/dist/
npm test                               # every package
npm run typecheck                      # TypeScript, every package (server, web, sdk, driver-sdk, drivers)
npm run verify                         # server/verify.sh: build, tests, end-to-end against the artefact, Docker if present
(cd server/dist && zip -qr ../../deliverables/fibercore-<v>-release.zip .)
git archive --format=zip --prefix=fibercore/ -o deliverables/fibercore-<v>-source.zip HEAD -- . ':(exclude)deliverables'
```

The release must contain no native modules (`verify.sh` checks this), so it runs on any OS and CPU with Node 22.
