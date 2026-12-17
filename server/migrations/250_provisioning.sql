-- 250_provisioning.sql : provisioning and discovery (module 6, FC-P8-006).

-- Plan executor step records, so an interrupted job resumes or rolls back exactly (FC-P5-001 §7.3).
ALTER TABLE ops.job_step ADD COLUMN record jsonb;

-- Allocations made by a job are released when it rolls back.
CREATE INDEX resource_allocation_job_idx ON prov.resource_allocation (job_id) WHERE job_id IS NOT NULL;

-- Discovery: which job saw the ONU last, and the PON port's position for display.
ALTER TABLE prov.unauthorized_onu ADD COLUMN last_job_id uuid;

-- Auto-authorization rules name a template by id inside `action`; keep lookups cheap.
CREATE INDEX expected_onu_template_idx ON prov.expected_onu (template_id);
