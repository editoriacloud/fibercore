-- =============================================================================
-- 060_ops.sql : jobs & plan steps, idempotency keys, settings, custom field
--               definitions, cluster nodes & leases
-- (The job QUEUE itself is BullMQ/Redis or the PG queue library's own schema;
--  ops.job is the durable, queryable record exposed as /api/v1/jobs.)
-- =============================================================================

CREATE TABLE ops.job (
  id                   uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id            uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  kind                 text NOT NULL,             -- "onu.provision", "olt.backup", "onu.bulk.reboot", ...
  status               text NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'running', 'succeeded', 'succeeded_with_warnings',
                                         'failed', 'rolled_back', 'cancelled')),
  priority             smallint NOT NULL DEFAULT 5 CHECK (priority BETWEEN 0 AND 9),
  dry_run              boolean NOT NULL DEFAULT false,
  target_type          text,
  target_id            uuid,
  olt_id               uuid,                      -- for per-OLT serialization and filtering
  parent_job_id        uuid REFERENCES ops.job(id) ON DELETE CASCADE,
  requested_by_type    text NOT NULL CHECK (requested_by_type IN ('user', 'api_key', 'oauth_client', 'system', 'rule')),
  requested_by_id      uuid,
  request_id           text,
  input                jsonb NOT NULL DEFAULT '{}',
  plan                 jsonb,                     -- rendered plan summary (also in steps)
  progress             smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  result               jsonb,
  error                jsonb,                     -- RFC 9457 problem document
  attempts             smallint NOT NULL DEFAULT 0,
  children_total       integer NOT NULL DEFAULT 0,
  children_done        integer NOT NULL DEFAULT 0,
  children_failed      integer NOT NULL DEFAULT 0,
  worker_node          text,
  queued_at            timestamptz NOT NULL DEFAULT now(),
  started_at           timestamptz,
  finished_at          timestamptz,
  cancel_requested_at  timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX job_tenant_status_idx ON ops.job (tenant_id, status, queued_at DESC);
CREATE INDEX job_olt_active_idx    ON ops.job (olt_id, queued_at) WHERE status IN ('queued', 'running');
CREATE INDEX job_target_idx        ON ops.job (target_type, target_id, queued_at DESC);
CREATE INDEX job_parent_idx        ON ops.job (parent_job_id) WHERE parent_job_id IS NOT NULL;
CREATE INDEX job_finished_idx      ON ops.job (finished_at) WHERE finished_at IS NOT NULL;  -- retention purge
SELECT fc.enable_tenant_rls('ops.job');

CREATE TABLE ops.job_step (
  id                uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id         uuid NOT NULL,
  job_id            uuid NOT NULL,
  seq               smallint NOT NULL,
  name              text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('device', 'verify', 'compensate', 'internal')),
  status            text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'skipped', 'compensated')),
  compensates_seq   smallint,                     -- for kind=compensate: which step it undoes
  command_redacted  text,                         -- rendered command(s) for CLI drivers
  output_excerpt    text,
  error             jsonb,
  started_at        timestamptz,
  finished_at       timestamptz,
  UNIQUE (job_id, seq),
  FOREIGN KEY (tenant_id, job_id) REFERENCES ops.job (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('ops.job_step');

CREATE TABLE ops.idempotency_key (
  tenant_id        uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  key              text NOT NULL CHECK (length(key) BETWEEN 8 AND 255),
  principal_id     uuid,
  method           text NOT NULL,
  path             text NOT NULL,
  request_hash     bytea NOT NULL,              -- same key + different body => 422
  status           text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  response_status  smallint,
  response_body    jsonb,
  job_id           uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX idempotency_expiry_idx ON ops.idempotency_key (expires_at);
SELECT fc.enable_tenant_rls('ops.idempotency_key');

-- Settings: tenant_id NULL = platform-wide.
CREATE TABLE ops.setting (
  tenant_id   uuid REFERENCES iam.tenant(id) ON DELETE CASCADE,
  key         text NOT NULL,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);
CREATE UNIQUE INDEX setting_uq ON ops.setting (tenant_id, key) NULLS NOT DISTINCT;
ALTER TABLE ops.setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.setting FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON ops.setting FOR SELECT
  USING (fc.is_system() OR tenant_id IS NULL OR tenant_id = fc.current_tenant());
CREATE POLICY tenant_write ON ops.setting FOR ALL
  USING (fc.is_system() OR tenant_id = fc.current_tenant())
  WITH CHECK (fc.is_system() OR tenant_id = fc.current_tenant());

CREATE TABLE ops.custom_field_definition (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  entity_type  text NOT NULL CHECK (entity_type IN ('onu', 'olt', 'site', 'splitter', 'odn_node', 'cable')),
  key          text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  label        text NOT NULL,
  data_type    text NOT NULL CHECK (data_type IN ('string', 'number', 'boolean', 'enum', 'date')),
  enum_values  text[],
  required     boolean NOT NULL DEFAULT false,
  searchable   boolean NOT NULL DEFAULT false,
  sort_order   smallint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, entity_type, key),
  CHECK ((data_type = 'enum') = (enum_values IS NOT NULL))
);
SELECT fc.enable_tenant_rls('ops.custom_field_definition');

-- Cluster membership (platform-level, not tenant-scoped; no RLS).
CREATE TABLE ops.node (
  node_id       text PRIMARY KEY,               -- hostname:pid:random
  roles         text[] NOT NULL,
  version       text NOT NULL,
  hostname      text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  meta          jsonb NOT NULL DEFAULT '{}'
);

-- Leases: scheduler leader election and poller ownership of OLT shards.
-- Acquire/renew: INSERT ... ON CONFLICT (resource) DO UPDATE ... WHERE
--   lease.expires_at < now() OR lease.holder = EXCLUDED.holder RETURNING *.
CREATE TABLE ops.lease (
  resource     text PRIMARY KEY,                -- "scheduler", "poller-shard:17", "olt:<uuid>"
  holder       text NOT NULL,
  acquired_at  timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  fencing      bigint NOT NULL DEFAULT 1        -- increments on takeover; guards stale holders
);
CREATE INDEX lease_expiry_idx ON ops.lease (expires_at);
