-- =============================================================================
-- 100_config_integration_notify.sql : OLT configuration backups, outbox,
--   webhooks, ACS device links, notifications, reports
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Configuration management
-- Content-addressed blobs: identical configs are stored once per tenant
-- (A -> B -> A reuses blob A). Snapshots are the version timeline per OLT.
-- ---------------------------------------------------------------------------
CREATE TABLE cfg.config_blob (
  tenant_id     uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  content_hash  bytea NOT NULL,                  -- SHA-256 of uncompressed content
  compression   text NOT NULL DEFAULT 'gzip' CHECK (compression IN ('none', 'gzip', 'brotli')),
  size_bytes    integer NOT NULL,
  line_count    integer,
  storage       text NOT NULL DEFAULT 'db' CHECK (storage IN ('db', 'fs', 's3')),
  content       bytea,                           -- when storage = 'db'
  storage_key   text,                            -- when storage = fs | s3
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, content_hash),
  CHECK ((storage = 'db') = (content IS NOT NULL)),
  CHECK ((storage = 'db') = (storage_key IS NULL))
);
SELECT fc.enable_tenant_rls('cfg.config_blob');

CREATE TABLE cfg.config_snapshot (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id     uuid NOT NULL,
  olt_id        uuid NOT NULL,
  captured_at   timestamptz NOT NULL DEFAULT now(),
  trigger       text NOT NULL CHECK (trigger IN ('scheduled', 'manual', 'pre_change', 'post_change', 'restore')),
  content_hash  bytea NOT NULL,
  changed       boolean NOT NULL,                -- differs from previous snapshot of this OLT
  diff_summary  jsonb,                           -- {added, removed, sections[]} vs previous
  job_id        uuid,
  created_by    uuid,
  FOREIGN KEY (tenant_id, olt_id)       REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, content_hash) REFERENCES cfg.config_blob (tenant_id, content_hash) ON DELETE RESTRICT
);
CREATE INDEX config_snapshot_olt_idx ON cfg.config_snapshot (olt_id, captured_at DESC);
SELECT fc.enable_tenant_rls('cfg.config_snapshot');

-- ---------------------------------------------------------------------------
-- Transactional outbox
-- Written in the same transaction as the state change. Dispatcher:
--   SELECT ... WHERE published_at IS NULL ORDER BY id
--   FOR UPDATE SKIP LOCKED LIMIT n;  -> fan out to webhooks/WS/notifications
-- Published rows are purged after 24 h.
-- ---------------------------------------------------------------------------
CREATE TABLE intg.outbox_event (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,   -- global dispatch order
  event_id      uuid NOT NULL DEFAULT fc.uuid_v7() UNIQUE,         -- CloudEvents id
  tenant_id     uuid NOT NULL,
  type          text NOT NULL,                     -- "onu.online", "incident.created", ...
  subject_type  text NOT NULL,
  subject_id    uuid NOT NULL,
  subject_seq   bigint NOT NULL,                   -- per-subject sequence for receiver ordering
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  data          jsonb NOT NULL,
  published_at  timestamptz
);
CREATE INDEX outbox_unpublished_idx ON intg.outbox_event (id) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx   ON intg.outbox_event (published_at) WHERE published_at IS NOT NULL;
SELECT fc.enable_tenant_rls('intg.outbox_event');

CREATE TABLE intg.subject_sequence (
  subject_type  text NOT NULL,
  subject_id    uuid NOT NULL,
  tenant_id     uuid NOT NULL,
  last_seq      bigint NOT NULL,
  PRIMARY KEY (subject_type, subject_id)
);
SELECT fc.enable_tenant_rls('intg.subject_sequence');

CREATE OR REPLACE FUNCTION intg.next_subject_seq(p_tenant uuid, p_type text, p_id uuid)
RETURNS bigint
LANGUAGE sql
AS $$
  INSERT INTO intg.subject_sequence AS s (subject_type, subject_id, tenant_id, last_seq)
  VALUES (p_type, p_id, p_tenant, 1)
  ON CONFLICT (subject_type, subject_id) DO UPDATE SET last_seq = s.last_seq + 1
  RETURNING last_seq;
$$;

-- ---------------------------------------------------------------------------
-- Webhooks
-- ---------------------------------------------------------------------------
CREATE TABLE intg.webhook_endpoint (
  id                    uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id             uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  name                  text NOT NULL,
  url                   text NOT NULL CHECK (url ~* '^https?://'),
  event_types           text[] NOT NULL CHECK (cardinality(event_types) >= 1),  -- supports "onu.*"
  filter                jsonb NOT NULL DEFAULT '{}',    -- {site_ids, olt_ids, tags}
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'disabled_failing')),
  allow_http            boolean NOT NULL DEFAULT false,
  allow_private_target  boolean NOT NULL DEFAULT false, -- SSRF override, admin only
  timeout_ms            integer NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 1000 AND 30000),
  consecutive_failures  integer NOT NULL DEFAULT 0,
  last_success_at       timestamptz,
  last_failure_at       timestamptz,
  disabled_at           timestamptz,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (allow_http OR url ~* '^https://')
);
CREATE INDEX webhook_endpoint_active_idx ON intg.webhook_endpoint (tenant_id) WHERE status = 'active';
SELECT fc.track_updates('intg.webhook_endpoint');
SELECT fc.enable_tenant_rls('intg.webhook_endpoint');

-- Up to two active secrets per endpoint during rotation.
CREATE TABLE intg.webhook_secret (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL,
  endpoint_id  uuid NOT NULL,
  secret_enc   bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz,                -- old secret remains valid until then
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES intg.webhook_endpoint (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX webhook_secret_endpoint_idx ON intg.webhook_secret (endpoint_id);
SELECT fc.enable_tenant_rls('intg.webhook_secret');

CREATE TABLE intg.webhook_delivery (
  id                     uuid NOT NULL DEFAULT fc.uuid_v7(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  tenant_id              uuid NOT NULL,
  endpoint_id            uuid NOT NULL,
  event_id               uuid NOT NULL,
  event_type             text NOT NULL,
  status                 text NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'retrying', 'succeeded', 'dead', 'suppressed')),
  attempts               smallint NOT NULL DEFAULT 0,
  next_attempt_at        timestamptz,
  last_response_status   smallint,
  last_error             text,
  completed_at           timestamptz,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE INDEX webhook_delivery_endpoint_idx ON intg.webhook_delivery (endpoint_id, created_at DESC);
CREATE INDEX webhook_delivery_event_idx    ON intg.webhook_delivery (event_id);
CREATE INDEX webhook_delivery_open_idx     ON intg.webhook_delivery (next_attempt_at) WHERE status IN ('pending', 'retrying');
SELECT fc.enable_tenant_rls('intg.webhook_delivery');

CREATE TABLE intg.webhook_attempt (
  delivery_id       uuid NOT NULL,
  attempted_at      timestamptz NOT NULL DEFAULT now(),
  tenant_id         uuid NOT NULL,
  attempt           smallint NOT NULL,
  request_headers   jsonb,                  -- signature header included, secret never
  response_status   smallint,
  response_headers  jsonb,
  response_excerpt  text,                   -- first 4 KB
  latency_ms        integer,
  error             text,                   -- dns | connect | tls | timeout | ssrf_blocked | ...
  PRIMARY KEY (delivery_id, attempt, attempted_at)
) PARTITION BY RANGE (attempted_at);
SELECT fc.enable_tenant_rls('intg.webhook_attempt');

-- ACS device <-> ONU link (TR-069)
CREATE TABLE intg.acs_device_link (
  onu_id          uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL,
  acs_server_id   uuid NOT NULL,
  acs_device_id   text NOT NULL,              -- e.g. GenieACS "<OUI>-<ProductClass>-<Serial>"
  oui             text,
  product_class   text,
  acs_serial      text,
  last_inform_at  timestamptz,
  link_method     text NOT NULL CHECK (link_method IN ('auto', 'manual')),
  linked_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (acs_server_id, acs_device_id),
  FOREIGN KEY (tenant_id, onu_id)        REFERENCES inv.onu (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, acs_server_id) REFERENCES svc.acs_server (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('intg.acs_device_link');

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
CREATE TABLE ntf.channel (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('email', 'telegram', 'slack', 'teams', 'sms', 'whatsapp', 'webhook', 'in_app')),
  name        text NOT NULL,
  config      jsonb NOT NULL DEFAULT '{}',   -- non-secret (chat id, recipients, provider)
  secret_enc  bytea,                          -- bot tokens, API keys
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);
SELECT fc.track_updates('ntf.channel');
SELECT fc.enable_tenant_rls('ntf.channel');

CREATE TABLE ntf.rule (
  id                 uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  name               text NOT NULL,
  enabled            boolean NOT NULL DEFAULT true,
  event_types        text[] NOT NULL,          -- "incident.*", "alarm.created", ...
  min_severity       text CHECK (min_severity IN ('critical', 'major', 'minor', 'warning', 'info')),
  scope              jsonb NOT NULL DEFAULT '{}',  -- {site_ids, olt_ids, tags}
  schedule           jsonb,                     -- on-call hours (tz-aware)
  channel_ids        uuid[] NOT NULL CHECK (cardinality(channel_ids) >= 1),
  recipient_user_ids uuid[] NOT NULL DEFAULT '{}',
  digest_seconds     integer NOT NULL DEFAULT 0,
  escalate_after_s   integer,                   -- re-notify if not acknowledged
  escalate_channel_ids uuid[],
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name)
);
SELECT fc.track_updates('ntf.rule');
SELECT fc.enable_tenant_rls('ntf.rule');

CREATE TABLE ntf.delivery (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id     uuid NOT NULL,
  rule_id       uuid,
  channel_id    uuid NOT NULL,
  event_id      uuid,
  recipient     text,
  status        text NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'suppressed')),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz
);
CREATE INDEX ntf_delivery_time_idx ON ntf.delivery (tenant_id, created_at DESC);
SELECT fc.enable_tenant_rls('ntf.delivery');

-- ---------------------------------------------------------------------------
-- Reports
-- ---------------------------------------------------------------------------
CREATE TABLE rpt.report_definition (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  report_type  text NOT NULL,           -- "onu_inventory", "signal_quality", "availability", ...
  name         text NOT NULL,
  params       jsonb NOT NULL DEFAULT '{}',
  schedule     text,                    -- cron expression (tenant timezone)
  formats      text[] NOT NULL DEFAULT '{csv}' CHECK (formats <@ ARRAY['csv','xlsx','pdf','json']),
  recipients   text[] NOT NULL DEFAULT '{}',
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);
SELECT fc.track_updates('rpt.report_definition');
SELECT fc.enable_tenant_rls('rpt.report_definition');

CREATE TABLE rpt.report_run (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL,
  definition_id  uuid,
  report_type    text NOT NULL,
  params         jsonb NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  outputs        jsonb NOT NULL DEFAULT '[]',   -- [{format, storage_key, size_bytes}]
  job_id         uuid,
  requested_by   uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  FOREIGN KEY (tenant_id, definition_id) REFERENCES rpt.report_definition (tenant_id, id) ON DELETE SET NULL (definition_id)
);
CREATE INDEX report_run_time_idx ON rpt.report_run (tenant_id, created_at DESC);
SELECT fc.enable_tenant_rls('rpt.report_run');
