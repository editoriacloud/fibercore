-- =============================================================================
-- 070_provisioning.sql : intended vs observed ONU service state, resource
--   allocation, discovery (unauthorized ONUs), zero-touch pre-registration,
--   auto-authorization rules, change approvals
-- =============================================================================

-- One row per managed ONU: what FiberCore intends vs what was last observed.
CREATE TABLE prov.onu_service_state (
  onu_id                uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL,
  template_version_id   uuid,
  intent                jsonb NOT NULL,          -- resolved vendor-neutral intent
  intent_hash           bytea NOT NULL,
  applied_intent_hash   bytea,                   -- = intent_hash when device matches intent
  applied_at            timestamptz,
  observed              jsonb,                   -- normalized device state at last sync
  observed_at           timestamptz,
  drift_status          text NOT NULL DEFAULT 'unknown' CHECK (drift_status IN ('in_sync', 'drift', 'unknown')),
  drift_details         jsonb,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, onu_id)              REFERENCES inv.onu (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, template_version_id) REFERENCES svc.service_template_version (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX onu_service_drift_idx  ON prov.onu_service_state (tenant_id) WHERE drift_status = 'drift';
CREATE INDEX onu_service_tplver_idx ON prov.onu_service_state (template_version_id);
SELECT fc.track_updates('prov.onu_service_state');
SELECT fc.enable_tenant_rls('prov.onu_service_state');

-- Vendor-neutral allocator for per-OLT numbered resources. The unique index
-- makes concurrent allocations conflict-safe (INSERT ... ON CONFLICT retry).
CREATE TABLE prov.resource_allocation (
  id              uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id       uuid NOT NULL,
  olt_id          uuid NOT NULL,
  resource_type   text NOT NULL,     -- "onu_index", "service_port", "gemport", "tcont", "vport", ...
  scope_key       text NOT NULL DEFAULT '',  -- e.g. PON port name for per-port pools
  resource_value  integer NOT NULL,
  onu_id          uuid,
  job_id          uuid,
  allocated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (olt_id, resource_type, scope_key, resource_value),
  FOREIGN KEY (tenant_id, olt_id) REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, onu_id) REFERENCES inv.onu (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX resource_allocation_onu_idx ON prov.resource_allocation (onu_id);
SELECT fc.enable_tenant_rls('prov.resource_allocation');

-- Discovery feed: ONUs seen on a PON but not authorized.
CREATE TABLE prov.unauthorized_onu (
  id               uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id        uuid NOT NULL,
  olt_id           uuid NOT NULL,
  pon_port_id      uuid NOT NULL,
  serial_number    text,
  mac_address      macaddr,
  loid             text,
  identity_key     text GENERATED ALWAYS AS
                   (coalesce(serial_number, mac_address::text, 'loid:' || loid)) STORED,
  vendor_code      text,
  equipment_id     text,
  firmware_version text,
  rx_dbm           real,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'authorizing', 'ignored', 'gone')),
  ignored_until    timestamptz,
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, olt_id)   REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (olt_id, pon_port_id) REFERENCES inv.olt_port (olt_id, id) ON DELETE CASCADE,
  CHECK (num_nonnulls(serial_number, mac_address, loid) >= 1)
);
CREATE UNIQUE INDEX unauthorized_onu_uq ON prov.unauthorized_onu (olt_id, pon_port_id, identity_key);
CREATE INDEX unauthorized_onu_feed_idx  ON prov.unauthorized_onu (tenant_id, status, last_seen_at DESC);
CREATE INDEX unauthorized_onu_ident_idx ON prov.unauthorized_onu (tenant_id, identity_key);
SELECT fc.enable_tenant_rls('prov.unauthorized_onu');

-- Zero-touch: business system pre-registers an ONU it expects to appear.
CREATE TABLE prov.expected_onu (
  id                 uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id          uuid NOT NULL,
  serial_number      text CHECK (serial_number ~ '^[A-Z0-9]{4}[0-9A-F]{8}$'),
  mac_address        macaddr,
  loid               text,
  template_id        uuid NOT NULL,
  external_ref       text,
  description        text,
  scope_type         text NOT NULL DEFAULT 'tenant' CHECK (scope_type IN ('tenant', 'site', 'olt', 'pon_port')),
  scope_id           uuid,
  overrides          jsonb NOT NULL DEFAULT '{}',   -- per-customer template params (e.g. PPPoE user)
  status             text NOT NULL DEFAULT 'waiting'
                     CHECK (status IN ('waiting', 'matched', 'provisioned', 'failed', 'expired', 'cancelled')),
  matched_onu_id     uuid,
  matched_at         timestamptz,
  job_id             uuid,
  expires_at         timestamptz,
  created_by_type    text NOT NULL,
  created_by_id      uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, template_id) REFERENCES svc.service_template (tenant_id, id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(serial_number, mac_address, loid) >= 1),
  CHECK ((scope_type = 'tenant') = (scope_id IS NULL))
);
CREATE UNIQUE INDEX expected_onu_serial_uq ON prov.expected_onu (tenant_id, serial_number)
  WHERE status = 'waiting' AND serial_number IS NOT NULL;
CREATE UNIQUE INDEX expected_onu_mac_uq ON prov.expected_onu (tenant_id, mac_address)
  WHERE status = 'waiting' AND mac_address IS NOT NULL;
CREATE INDEX expected_onu_loid_idx ON prov.expected_onu (tenant_id, loid) WHERE status = 'waiting';
SELECT fc.track_updates('prov.expected_onu');
SELECT fc.enable_tenant_rls('prov.expected_onu');

CREATE TABLE prov.auto_auth_rule (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  name         text NOT NULL,
  priority     integer NOT NULL DEFAULT 100,   -- lower first
  enabled      boolean NOT NULL DEFAULT true,
  match        jsonb NOT NULL,                 -- {olt_ids, pon_port_ids, sn_prefixes, models, loid_regex, require_expected}
  action       jsonb NOT NULL,                 -- {template_id, description_pattern}
  hit_count    bigint NOT NULL DEFAULT 0,
  last_hit_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name)
);
CREATE INDEX auto_auth_rule_order_idx ON prov.auto_auth_rule (tenant_id, priority) WHERE enabled;
SELECT fc.track_updates('prov.auto_auth_rule');
SELECT fc.enable_tenant_rls('prov.auto_auth_rule');

CREATE TABLE prov.change_request (
  id               uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  kind             text NOT NULL,             -- operation kind needing approval
  payload          jsonb NOT NULL,            -- the API request to execute once approved
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'expired', 'cancelled')),
  requested_by     uuid NOT NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid,
  decided_at       timestamptz,
  decision_reason  text,
  job_id           uuid REFERENCES ops.job(id) ON DELETE SET NULL,
  expires_at       timestamptz,
  CHECK (decided_by IS NULL OR decided_by <> requested_by)   -- four-eyes principle
);
CREATE INDEX change_request_pending_idx ON prov.change_request (tenant_id, requested_at) WHERE status = 'pending';
SELECT fc.enable_tenant_rls('prov.change_request');
