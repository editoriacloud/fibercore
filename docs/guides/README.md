# FiberCore OSS — Documentation Index

Start here. The **guides** in this folder are the manuals for people who install, run, use, integrate with and develop FiberCore. The **phase documents** (`docs/phase-N/`) are the design record: what was decided, why, and how it was verified.

## By reader

| You want to … | Read |
|---|---|
| Understand the business case | [Business requirements (BRD)](business-requirements.md) |
| Install FiberCore | [Deployment guide](deployment-guide.md) |
| Run it day to day (backups, upgrades, monitoring, troubleshooting) | [Operations manual](operations-manual.md) |
| Set it up for your organisation (OLTs, templates, users, keys, webhooks) | [Administrator manual](administrator-manual.md) |
| Use it (monitoring, authorizing ONUs, fibre network, field work, stock) | [User manual](user-manual.md) |
| Secure it | [Security guide](security-guide.md) |
| Connect billing, CRM or monitoring | [Plugin and integration guide](plugin-guide.md), the API reference at `/api/docs/` on your server, [`packages/sdk`](../../packages/sdk/README.md) |
| Support a new OLT vendor, or record an OLT for certification | [Driver SDK guide](driver-sdk-guide.md), [support matrix](support-matrix.md) |
| Change FiberCore itself | [Developer guide](developer-guide.md), [Testing guide](testing-guide.md) |
| See the architecture | [Diagrams](diagrams.md) (component, ER, sequence, deployment) |

## The brief's documentation list

| Document the brief asks for | Where |
|---|---|
| SRS | [FC-P2-001 Software Requirements Specification](../phase-2/01-software-requirements-specification.md) |
| BRD | [FC-BRD-001 Business requirements](business-requirements.md) |
| Architecture | [FC-P1-001 Market research and architecture](../phase-1/01-market-research-and-architecture.md) §8, [diagrams](diagrams.md) |
| Database design | [FC-P3-001 Database design](../phase-3/01-database-design.md), [`server/migrations/`](../../server/migrations/) |
| ER diagrams | [FC-P3-001](../phase-3/01-database-design.md) (per area), [diagrams §3](diagrams.md#3-entity-relationship-diagram-core-entities) (overview) |
| Sequence diagrams | [diagrams §4–6](diagrams.md), [FC-P5-001 §7](../phase-5/01-driver-design.md), [FC-P4-001](../phase-4/01-api-design.md) |
| Component diagrams | [diagrams §1–2](diagrams.md), [FC-P1-001 §8](../phase-1/01-market-research-and-architecture.md) |
| Deployment guide | [Deployment guide](deployment-guide.md) (how), [FC-P7-001](../phase-7/01-deployment-design.md) (why) |
| Developer guide | [Developer guide](developer-guide.md) |
| Driver SDK guide | [Driver SDK guide](driver-sdk-guide.md), [FC-P5-001](../phase-5/01-driver-design.md) |
| Plugin guide | [Plugin and integration guide](plugin-guide.md) |
| API documentation | Swagger UI at `/api/docs/`, [OpenAPI document](../phase-4/openapi/fibercore-v1.yaml), [FC-P4-001 API design](../phase-4/01-api-design.md), [FC-P10-001](../phase-10/01-api-contract.md) |
| Security guide | [Security guide](security-guide.md) |
| Testing guide | [Testing guide](testing-guide.md) |
| Operations manual | [Operations manual](operations-manual.md) |
| User manual | [User manual](user-manual.md) |
| Administrator manual | [Administrator manual](administrator-manual.md) |
| UI/UX design | [FC-P6-001](../phase-6/01-ui-ux-design.md), [prototype](../phase-6/prototype/index.html) |
| Decisions | [decisions.md](../decisions.md) |

The guides describe **0.9.0-dev** as built. Where a feature is designed but not built yet, the guide says so.
