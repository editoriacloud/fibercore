-- =============================================================================
-- FiberCore OSS — Reference DDL
-- 000_foundation.sql : schemas, extensions, shared functions
--
-- Requirements: PostgreSQL 15+. Runs as a NON-superuser database owner
-- (cPanel-compatible). Only "trusted" extensions are used here.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Schemas: one per bounded context (module ownership = schema ownership)
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS fc;     -- shared kernel: functions only
CREATE SCHEMA IF NOT EXISTS iam;    -- identity & access, tenants
CREATE SCHEMA IF NOT EXISTS audit;  -- audit trail
CREATE SCHEMA IF NOT EXISTS inv;    -- inventory (active equipment, assets)
CREATE SCHEMA IF NOT EXISTS odn;    -- passive plant, PON tree, GIS
CREATE SCHEMA IF NOT EXISTS svc;    -- service catalogue
CREATE SCHEMA IF NOT EXISTS prov;   -- provisioning state
CREATE SCHEMA IF NOT EXISTS tel;    -- telemetry
CREATE SCHEMA IF NOT EXISTS flt;    -- events, alarms, incidents
CREATE SCHEMA IF NOT EXISTS cfg;    -- configuration backups
CREATE SCHEMA IF NOT EXISTS intg;   -- outbox, webhooks, ACS
CREATE SCHEMA IF NOT EXISTS ntf;    -- notifications
CREATE SCHEMA IF NOT EXISTS rpt;    -- reports
CREATE SCHEMA IF NOT EXISTS ops;    -- jobs, collectors, settings, leases

-- ---------------------------------------------------------------------------
-- Extensions (trusted since PG13: installable by a database owner)
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy/substring search indexes

-- ---------------------------------------------------------------------------
-- UUIDv7 generator (time-ordered; index-friendly). PG18 has uuidv7() natively;
-- this keeps PG15–17 compatible. Applications normally generate IDs
-- themselves; this is the column default for SQL-side inserts.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fc.uuid_v7()
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
PARALLEL SAFE
AS $$
DECLARE
  ts_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
  b     bytea  := uuid_send(gen_random_uuid());
BEGIN
  b := overlay(b PLACING substring(int8send(ts_ms) FROM 3) FROM 1 FOR 6);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);  -- version 7
  RETURN encode(b, 'hex')::uuid;                      -- variant bits kept from v4
END;
$$;

-- ---------------------------------------------------------------------------
-- Request context (set per transaction by the application with SET LOCAL /
-- set_config(..., true)). Fail-closed: no context => no tenant rows visible.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fc.current_tenant()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$ SELECT nullif(current_setting('fc.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION fc.is_system()
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$ SELECT coalesce(current_setting('fc.system', true), '') = 'on' $$;

-- ---------------------------------------------------------------------------
-- Row-level security helper: standard tenant policy on a table that has a
-- tenant_id column. FORCE makes it apply to the table owner too (single-role
-- deployments such as cPanel).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fc.enable_tenant_rls(p_table regclass, p_delegated boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  pred text;
BEGIN
  pred := 'fc.is_system() OR tenant_id = fc.current_tenant()';
  IF p_delegated THEN
    pred := pred || ' OR delegate_tenant_id = fc.current_tenant()';
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', p_table);
  EXECUTE format('CREATE POLICY tenant_isolation ON %s USING (%s) WITH CHECK (%s)',
                 p_table, pred, pred);
END;
$$;

-- ---------------------------------------------------------------------------
-- updated_at / optimistic-concurrency version maintenance
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fc.trg_touch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version    := OLD.version + 1;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION fc.track_updates(p_table regclass)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format('DROP TRIGGER IF EXISTS trg_touch ON %s', p_table);
  EXECUTE format('CREATE TRIGGER trg_touch BEFORE UPDATE ON %s
                  FOR EACH ROW EXECUTE FUNCTION fc.trg_touch()', p_table);
END;
$$;

-- Generic guard for immutable rows (template versions, etc.)
CREATE OR REPLACE FUNCTION fc.trg_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'rows of %.% are immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- ---------------------------------------------------------------------------
-- Partition management (native range partitioning on a timestamptz key).
-- Called by the application's partition-maintainer job; no pg_partman needed.
-- Partition name: <parent>_pYYYYMMDD (start of range, UTC).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fc.ensure_partitions(
  p_parent regclass,
  p_unit   text,          -- 'day' | 'month' | 'year'
  p_from   timestamptz,
  p_to     timestamptz)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  v_schema text;
  v_table  text;
  v_step   interval;
  v_start  timestamptz;
  v_end    timestamptz;
  v_name   text;
  v_count  integer := 0;
BEGIN
  IF p_unit NOT IN ('day', 'month', 'year') THEN
    RAISE EXCEPTION 'invalid partition unit %', p_unit;
  END IF;
  SELECT n.nspname, c.relname INTO v_schema, v_table
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.oid = p_parent;
  v_step  := ('1 ' || p_unit)::interval;
  v_start := date_trunc(p_unit, p_from, 'UTC');
  WHILE v_start < p_to LOOP
    v_end  := (v_start AT TIME ZONE 'UTC' + v_step) AT TIME ZONE 'UTC';
    v_name := v_table || '_p' || to_char(v_start AT TIME ZONE 'UTC', 'YYYYMMDD');
    IF to_regclass(format('%I.%I', v_schema, v_name)) IS NULL THEN
      EXECUTE format('CREATE TABLE %I.%I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
                     v_schema, v_name, p_parent, v_start, v_end);
      v_count := v_count + 1;
    END IF;
    v_start := v_end;
  END LOOP;
  RETURN v_count;
END;
$$;

-- Drops partitions whose upper bound is <= p_cutoff (retention). Returns count.
CREATE OR REPLACE FUNCTION fc.drop_partitions_before(p_parent regclass, p_cutoff timestamptz)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  r       record;
  v_upper timestamptz;
  v_count integer := 0;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS part, pg_get_expr(c.relpartbound, c.oid) AS bound
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = p_parent
  LOOP
    v_upper := substring(r.bound FROM 'TO \(''([^'']+)''\)')::timestamptz;
    IF v_upper IS NOT NULL AND v_upper <= p_cutoff THEN
      EXECUTE format('DROP TABLE %s', r.part);
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;
