-- =============================================================================
-- 190_partition_policy.sql : data-driven partition maintenance
--
-- The partition-maintainer job (scheduler role, hourly) calls
-- fc.maintain_partitions(). It can also be run from cron / the CLI:
--   psql -c "SET fc.system = 'on'; SELECT * FROM fc.maintain_partitions();"
-- Retention values are platform defaults; tenants can request shorter
-- retention by row-level purges on rollups (not on raw partitions).
-- =============================================================================

CREATE TABLE ops.partition_policy (
  parent_table   text PRIMARY KEY,            -- schema-qualified name
  unit           text NOT NULL CHECK (unit IN ('day', 'month', 'year')),
  premake        interval NOT NULL,           -- create partitions this far ahead
  retention      interval,                    -- NULL = keep forever
  enabled        boolean NOT NULL DEFAULT true,
  last_run_at    timestamptz,
  last_result    jsonb
);

INSERT INTO ops.partition_policy (parent_table, unit, premake, retention) VALUES
  ('tel.onu_optical',        'day',   '7 days',  '7 days'),
  ('tel.onu_traffic',        'day',   '7 days',  '7 days'),
  ('tel.pon_port_stats',     'day',   '7 days',  '30 days'),
  ('tel.olt_health',         'day',   '7 days',  '30 days'),
  ('tel.uplink_stats',       'day',   '7 days',  '30 days'),
  ('tel.onu_optical_1h',     'month', '2 months', '13 months'),
  ('tel.onu_traffic_1h',     'month', '2 months', '13 months'),
  ('tel.pon_port_stats_1h',  'month', '2 months', '25 months'),
  ('tel.olt_health_1h',      'month', '2 months', '25 months'),
  ('tel.onu_optical_1d',     'year',  '1 year',  '5 years'),
  ('tel.onu_traffic_1d',     'year',  '1 year',  '5 years'),
  ('tel.pon_port_stats_1d',  'year',  '1 year',  NULL),
  ('tel.olt_health_1d',      'year',  '1 year',  NULL),
  ('flt.event',              'day',   '7 days',  '90 days'),
  ('inv.onu_state_history',  'month', '2 months', '400 days'),
  ('audit.entry',            'month', '2 months', NULL),        -- archive-then-drop handled by audit module
  ('audit.device_command',   'month', '2 months', '400 days'),
  ('intg.webhook_delivery',  'day',   '7 days',  '30 days'),
  ('intg.webhook_attempt',   'day',   '7 days',  '30 days');

CREATE OR REPLACE FUNCTION fc.maintain_partitions(p_now timestamptz DEFAULT now())
RETURNS TABLE (parent_table text, created integer, dropped integer)
LANGUAGE plpgsql
AS $$
DECLARE
  p ops.partition_policy%ROWTYPE;
  v_from timestamptz;
BEGIN
  FOR p IN SELECT * FROM ops.partition_policy pp WHERE pp.enabled ORDER BY pp.parent_table LOOP
    -- Start one unit back so the current period always exists.
    v_from := p_now - ('1 ' || p.unit)::interval;
    parent_table := p.parent_table;
    created := fc.ensure_partitions(p.parent_table::regclass, p.unit, v_from, p_now + p.premake);
    dropped := CASE WHEN p.retention IS NULL THEN 0
                    ELSE fc.drop_partitions_before(p.parent_table::regclass, p_now - p.retention) END;
    UPDATE ops.partition_policy pp
       SET last_run_at = p_now,
           last_result = jsonb_build_object('created', created, 'dropped', dropped)
     WHERE pp.parent_table = p.parent_table;
    RETURN NEXT;
  END LOOP;
END;
$$;
