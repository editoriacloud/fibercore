-- =============================================================================
-- 020_audit.sql : append-only, hash-chained audit trail
--
-- Writers insert unsealed rows (seq/hash NULL) with no global lock. A
-- background "sealer" (single leader) chains rows per tenant in
-- (occurred_at, id) order every few seconds:
--   hash = SHA-256(prev_hash || canonical_json(row))
-- and advances audit.chain_head. Verification recomputes the chain.
-- Retention is by dropping whole monthly partitions (no row deletes).
-- =============================================================================

CREATE TABLE audit.entry (
  id           uuid NOT NULL DEFAULT fc.uuid_v7(),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  tenant_id    uuid NOT NULL,
  actor_type   text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'oauth_client', 'collector', 'system')),
  actor_id     uuid,
  actor_label  text,                  -- denormalized (email / key name) for readability after deletion
  action       text NOT NULL,         -- "onu.provision", "auth.login.failed", ...
  outcome      text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'failure', 'denied')),
  target_type  text,
  target_id    uuid,
  changes      jsonb,                 -- {field: [before, after]}, secrets redacted
  metadata     jsonb,                 -- job_id, reason, extra context
  ip           inet,
  user_agent   text,
  request_id   text,
  seq          bigint,                -- per-tenant chain position (set by sealer)
  prev_hash    bytea,
  hash         bytea,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX audit_entry_tenant_time_idx ON audit.entry (tenant_id, occurred_at DESC);
CREATE INDEX audit_entry_target_idx      ON audit.entry (target_type, target_id, occurred_at DESC);
CREATE INDEX audit_entry_actor_idx       ON audit.entry (actor_id, occurred_at DESC);
CREATE INDEX audit_entry_unsealed_idx    ON audit.entry (tenant_id, occurred_at, id) WHERE hash IS NULL;
SELECT fc.enable_tenant_rls('audit.entry');

-- Append-only: rows may only be sealed once; never deleted row-by-row.
CREATE OR REPLACE FUNCTION audit.trg_entry_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit entries are append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.hash IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['seq','prev_hash','hash'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['seq','prev_hash','hash']) THEN
    RAISE EXCEPTION 'audit entries are append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_entry_guard BEFORE UPDATE OR DELETE ON audit.entry
  FOR EACH ROW EXECUTE FUNCTION audit.trg_entry_guard();

CREATE TABLE audit.chain_head (
  tenant_id       uuid PRIMARY KEY,
  last_seq        bigint NOT NULL DEFAULT 0,
  last_hash       bytea,
  last_sealed_at  timestamptz
);
SELECT fc.enable_tenant_rls('audit.chain_head');

-- Every command sent to a device (FR-AUD-002). High volume => separate table.
CREATE TABLE audit.device_command (
  id                uuid NOT NULL DEFAULT fc.uuid_v7(),
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  tenant_id         uuid NOT NULL,
  olt_id            uuid NOT NULL,
  job_id            uuid,
  job_step_id       uuid,
  transport         text NOT NULL CHECK (transport IN ('ssh', 'telnet', 'snmp', 'netconf', 'http')),
  operation         text NOT NULL,       -- "cli", "snmp.set", "netconf.edit-config", ...
  command_redacted  text NOT NULL,
  response_excerpt  text,                -- first N KB, redacted
  status            text NOT NULL CHECK (status IN ('ok', 'error', 'timeout')),
  duration_ms       integer,
  collector_id      uuid,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX device_command_olt_idx ON audit.device_command (olt_id, occurred_at DESC);
CREATE INDEX device_command_job_idx ON audit.device_command (job_id) WHERE job_id IS NOT NULL;
SELECT fc.enable_tenant_rls('audit.device_command');
CREATE TRIGGER trg_device_command_guard BEFORE UPDATE OR DELETE ON audit.device_command
  FOR EACH ROW EXECUTE FUNCTION fc.trg_immutable();
