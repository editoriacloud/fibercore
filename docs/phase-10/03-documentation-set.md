# FiberCore OSS — Phase 10 step 3: the documentation set

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-003 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Approved 2026-12-17** (D148–D152) |
| Date      | 2026-12-17 |
| Inputs    | Project brief (documentation list), all phase documents, the code as built at FC-P10-002 |
| Artifacts | [`docs/guides/`](../guides/README.md): index, BRD, deployment guide, operations manual, administrator manual, user manual, security guide, developer guide, driver SDK guide, plugin and integration guide, testing guide, diagrams. Fix to [FC-P3-001](../phase-3/01-database-design.md) diagrams |

---

## 1. Why this step

Your brief asks for SRS, BRD, architecture, database design, ER, sequence and component diagrams, a deployment guide, a developer guide, a driver SDK guide, a plugin guide, API documentation, a security guide, a testing guide, an operations manual, a user manual and an administrator manual.

Phases 1–10 produced the **design record**: the SRS, the architecture, the database, API, driver, UI and deployment designs, and a write-up for every module. They explain what was decided and why. What was missing were the **manuals**, written for the people who install, run, use, integrate with and extend FiberCore. Those documents describe the software as it is built today. There was also no BRD and no single place for the diagrams.

## 2. What was written

| Document | For | Content |
|---|---|---|
| [Index](../guides/README.md) | Everyone | A reader's map, and the brief's list mapped to the documents |
| [Business requirements (BRD)](../guides/business-requirements.md) | Owners, managers | Problems, objectives G1–G7 with measures **and their status today**, stakeholders, scope, BR-01…15 traced to the SRS, constraints, risks, roadmap |
| [Deployment guide](../guides/deployment-guide.md) | Installers | Requirements, configuration, first start, cPanel, systemd, Docker Compose, Kubernetes rules, remote collector |
| [Operations manual](../guides/operations-manual.md) | System administrators | Every CLI command, health and metrics, backups and restore (including a lost master key), upgrades, retention, scaling, troubleshooting |
| [Administrator manual](../guides/administrator-manual.md) | Tenant administrators | First steps (OLT wizard, templates, rules), users and the 11 built-in roles, API keys, webhooks, alarm settings, audit, OLT config backups |
| [User manual](../guides/user-manual.md) | Operators, engineers, technicians, storekeepers | Sign-in, the screen, jobs, dashboard, alarms and incidents, ONUs, OLTs, authorizing, fibre network, panels and splices, map, field view, stock |
| [Security guide](../guides/security-guide.md) | Operators, reviewers | A 12-point deployment checklist; how tenancy, secrets, sessions, authorization, device commands, web, webhooks and audit are protected; driver trust; known limits; reporting |
| [Developer guide](../guides/developer-guide.md) | Contributors | Repository layout, set-up, architecture, the 9-point checklist for a new endpoint (with a real route), coding rules, translations, build and release |
| [Driver SDK guide](../guides/driver-sdk-guide.md) | Driver authors | The contract (manifest, detect, facets, capabilities), safe commands, plans, CLI dialects, a step-by-step for a new vendor, bundled drivers and their real capabilities |
| [Plugin and integration guide](../guides/plugin-guide.md) | Integrators | Extension points (what exists and what does not), API conventions, SDK, webhooks with a signature check, realtime |
| [Testing guide](../guides/testing-guide.md) | Contributors, reviewers | The five test levels, test database, what a server test must prove, simulator, browser checks, release verification |
| [Diagrams](../guides/diagrams.md) | Everyone technical | Component, module dependencies, core ER, three sequences (authorize, webhook, sign-in), deployment topologies |

Every fact in the guides was taken from the code, not from the designs: the environment variables (`platform/config.ts`, `deploy/env.example`), the CLI commands and their help texts, permissions and roles (`iam/permissions.ts`), lockout and token lifetimes (`iam/auth.ts`, `iam/tokens.ts`), webhook headers, back-off and SSRF ranges (`webhooks/delivery.ts`), retention (`190_partition_policy.sql`), metrics, the driver capabilities each bundled driver declares, the e2e flags and the `verify.sh` checks. Where the designs describe something that is not built, the guides say so (D149).

## 3. Diagram check and a fix to an approved document

I rendered every Mermaid diagram in `docs/` with Mermaid 11 in Chromium. Two results:

- Two of the new sequence diagrams used `;` inside a message, which Mermaid reads as the end of a statement. I fixed them.
- **All five ER diagrams in FC-P3-001 (database design) failed to render**, on GitHub as well, because their attribute lists were written on one line separated by `;`. I rewrote the 21 entity blocks with one attribute per line. **The content is unchanged** (D152). Every diagram in `docs/` now renders.

## 4. Decisions for approval

| ID | Decision | Alternative | Why |
|---|---|---|---|
| D148 | The manuals live in `docs/guides/` and describe the software as built. The phase documents stay as the design record (what was decided and why). [`docs/guides/README.md`](../guides/README.md) maps the brief's list to both | Rewrite the phase documents into manuals | Readers need "how to" without the design debate; the design record stays the evidence behind decisions |
| D149 | A guide documents only what is built. Designed but unbuilt features are named as such where a reader would look for them: runtime driver install, declarative profiles, master-key rotation, external key stores, Helm chart, SSO, polling through collectors, ZTE/VSOL drivers | Document the full design | A manual that promises features the software lacks loses operators' trust and creates support load |
| D150 | The "plugin guide" covers the real extension points: the API, the SDK, webhooks, realtime and drivers. FiberCore has no in-process plugin loader for third-party code, by design (D36: the server holds every OLT credential) | Build a generic plugin loader | Consistent with D36; integrations outside the process cannot harm the network; vendor support belongs in drivers |
| D151 | The BRD was written after the SRS, from the brief, FC-P1-001 and the SRS business goals G1–G7. It states each goal's status honestly (G1 partly met: one full vendor driver; G6 designed, not load-tested) | Omit the BRD, or write it as if before the project | The brief asks for it; an honest status makes the next priorities clear (ZTE driver, load testing) |
| D152 | Mermaid diagrams are checked by rendering them; the FC-P3-001 ER diagrams were reformatted to valid syntax without changing their content | Leave the approved document untouched | They did not render anywhere, so the approved ER design could not be seen |

## 5. Verification

| Check | Result |
|---|---|
| Mermaid rendering of every diagram in `docs/` (Mermaid 11, Chromium) | All pass (after the fixes in §3) |
| Facts checked against code | Commands, variables, roles, limits, headers, back-off, retention, capabilities, test flags |
| Links between documents | Relative links checked to exist |
| Code | Unchanged in this step: no code, migration or API change |

## 6. What is next

The guides record the gaps (D149), so they give an ordered list of next steps. The two with the most business value are a ZTE driver (G1) and load testing at the G6 size. After those: polling through collectors, a Helm chart, SSO, and master-key rotation.
