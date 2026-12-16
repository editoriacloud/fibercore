-- Module 7 (FC-P8-007): telemetry and faults.
--   * Built-in correlation rule for PON mass outages (tunable per tenant by a row with the same key).
--   * Index for the poll scheduler and trap-triggered polls (latest job of a kind per OLT).

SELECT set_config('fc.system', 'on', true);
INSERT INTO flt.correlation_rule (tenant_id, key, params)
VALUES (NULL, 'pon.mass_outage', '{"min_onus": 4, "min_ratio": 0.5}')
ON CONFLICT DO NOTHING;
SELECT set_config('fc.system', '', true);

CREATE INDEX job_olt_kind_idx ON ops.job (olt_id, kind, queued_at DESC) WHERE olt_id IS NOT NULL;
