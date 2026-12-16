# FiberCore OSS

API-first, vendor-neutral GPON/EPON fiber network management platform.

FiberCore is the network management layer between physical PON networks
(OLTs, ONUs, splitters, fiber) and external business software (billing, CRM,
ERP). It is **not** a billing system; everything outside network management
integrates through its public REST API and signed webhooks.

## Status

Design phase. See [`docs/`](docs/):

- Phase 1 — [Market research & architecture recommendation](docs/phase-1/01-market-research-and-architecture.md) *(approved)*
- Phase 2 — [Software Requirements Specification](docs/phase-2/01-software-requirements-specification.md) *(approved)*
- Phase 3 — [Database design](docs/phase-3/01-database-design.md) + [reference DDL](docs/phase-3/ddl/) *(approved)*
- Phase 4 — [API design](docs/phase-4/01-api-design.md) + [OpenAPI 3.1 contract](docs/phase-4/openapi/fibercore-v1.yaml) *(approved)*
- Phase 5 — [Driver design](docs/phase-5/01-driver-design.md) + [reference Driver SDK](docs/phase-5/driver-sdk/) *(approved)*
- Phase 6 — [UI/UX design](docs/phase-6/01-ui-ux-design.md) + [clickable prototype](docs/phase-6/prototype/index.html) *(approved)*
- Phase 7 — [Deployment design](docs/phase-7/01-deployment-design.md) + [reference server & deploy templates](docs/phase-7/reference/) *(approved)*
- Phase 8 — Backend modules ([`server/`](server/)):
  - Module 1 — [Platform core](docs/phase-8/01-platform-core.md) *(approved)*
  - Module 2 — [Identity and access](docs/phase-8/02-iam.md) *(awaiting approval)*
- [Architecture decision log](docs/decisions.md)
