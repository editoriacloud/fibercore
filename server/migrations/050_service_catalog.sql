-- =============================================================================
-- 050_service_catalog.sql : VLANs, bandwidth profiles, service templates
--                           (versioned), vendor profiles + mappings, ACS presets
-- =============================================================================

CREATE TABLE svc.vlan (
  id                  uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id           uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  delegate_tenant_id  uuid REFERENCES iam.tenant(id) ON DELETE SET NULL,
  vlan_id             smallint NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
  outer_vlan_id       smallint CHECK (outer_vlan_id BETWEEN 1 AND 4094),  -- Q-in-Q S-VLAN
  name                text NOT NULL,
  purpose             text NOT NULL CHECK (purpose IN ('internet', 'iptv', 'voip', 'management', 'tr069',
                                                       'walled_garden', 'transit', 'other')),
  scope_type          text NOT NULL DEFAULT 'tenant' CHECK (scope_type IN ('tenant', 'site', 'olt')),
  scope_id            uuid,
  description         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((scope_type = 'tenant') = (scope_id IS NULL))
);
CREATE UNIQUE INDEX vlan_scope_uq ON svc.vlan (tenant_id, scope_type, scope_id, outer_vlan_id, vlan_id) NULLS NOT DISTINCT;
SELECT fc.track_updates('svc.vlan');
SELECT fc.enable_tenant_rls('svc.vlan', true);

-- VLANs actually present on each OLT (synced), for validation before provisioning.
CREATE TABLE svc.olt_vlan_presence (
  tenant_id     uuid NOT NULL,
  olt_id        uuid NOT NULL,
  vlan_id       smallint NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
  name          text,
  uplink_ports  text[] NOT NULL DEFAULT '{}',
  synced_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (olt_id, vlan_id),
  FOREIGN KEY (tenant_id, olt_id) REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('svc.olt_vlan_presence');

-- Vendor-neutral bandwidth profile; drivers map to DBA/traffic profiles.
CREATE TABLE svc.bandwidth_profile (
  id               uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  name             text NOT NULL,
  up_dba_type      text NOT NULL DEFAULT 'max'
                   CHECK (up_dba_type IN ('fixed', 'assured', 'assured_max', 'max', 'fixed_assured_max')),
  up_fixed_kbps    integer CHECK (up_fixed_kbps >= 0),
  up_assured_kbps  integer CHECK (up_assured_kbps >= 0),
  up_max_kbps      integer CHECK (up_max_kbps > 0),
  down_cir_kbps    integer CHECK (down_cir_kbps >= 0),
  down_pir_kbps    integer CHECK (down_pir_kbps > 0),
  burst_kbytes     integer CHECK (burst_kbytes >= 0),
  priority         smallint CHECK (priority BETWEEN 0 AND 7),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  CHECK (up_max_kbps IS NULL OR up_assured_kbps IS NULL OR up_assured_kbps <= up_max_kbps),
  CHECK (down_pir_kbps IS NULL OR down_cir_kbps IS NULL OR down_cir_kbps <= down_pir_kbps)
);
SELECT fc.track_updates('svc.bandwidth_profile');
SELECT fc.enable_tenant_rls('svc.bandwidth_profile');

CREATE TABLE svc.acs_server (
  id              uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id       uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  kind            text NOT NULL DEFAULT 'genieacs' CHECK (kind IN ('genieacs', 'usp_controller', 'other')),
  name            text NOT NULL,
  base_url        text NOT NULL,                -- NBI endpoint
  credential_enc  bytea,
  cwmp_url        text,                         -- URL ONUs are told to inform to
  settings        jsonb NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);
SELECT fc.track_updates('svc.acs_server');
SELECT fc.enable_tenant_rls('svc.acs_server');

CREATE TABLE svc.acs_preset (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL,
  acs_server_id  uuid NOT NULL,
  name           text NOT NULL,
  parameters     jsonb NOT NULL,   -- TR-181/TR-098 path -> value (templated)
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, acs_server_id) REFERENCES svc.acs_server (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.track_updates('svc.acs_preset');
SELECT fc.enable_tenant_rls('svc.acs_preset');

CREATE TABLE svc.service_template (
  id                  uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id           uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  key                 text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_.-]{1,62}$'),
  name                text NOT NULL,
  description         text,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  current_version_id  uuid,               -- FK added after version table exists
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, id)
);
SELECT fc.track_updates('svc.service_template');
SELECT fc.enable_tenant_rls('svc.service_template');

-- Immutable versions. spec = validated JSON document (schema owned by the
-- service-catalogue module): technology, applicable models, UNIs, services
-- (VLAN, bandwidth profile, mode), WAN mode, ACS preset ...
CREATE TABLE svc.service_template_version (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id     uuid NOT NULL,
  template_id   uuid NOT NULL,
  version_no    integer NOT NULL CHECK (version_no >= 1),
  spec          jsonb NOT NULL,
  spec_hash     bytea NOT NULL,
  notes         text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES svc.service_template (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('svc.service_template_version');
CREATE TRIGGER trg_template_version_immutable BEFORE UPDATE ON svc.service_template_version
  FOR EACH ROW EXECUTE FUNCTION fc.trg_immutable();

ALTER TABLE svc.service_template
  ADD CONSTRAINT service_template_current_fk
  FOREIGN KEY (tenant_id, current_version_id)
  REFERENCES svc.service_template_version (tenant_id, id) ON DELETE RESTRICT
  DEFERRABLE INITIALLY DEFERRED;

-- Profiles as they exist on each OLT (synced from the device).
CREATE TABLE svc.vendor_profile (
  id                  uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id           uuid NOT NULL,
  olt_id              uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('line', 'service', 'dba', 'traffic', 'onu_type',
                                                    'tcont', 'gemport', 'vlan', 'other')),
  vendor_ref          text NOT NULL,           -- vendor id or name ("10", "ftth-100M")
  name                text,
  attributes          jsonb NOT NULL DEFAULT '{}',
  fingerprint         bytea,                   -- hash of normalized attributes (change detection)
  managed             boolean NOT NULL DEFAULT false,   -- created by FiberCore
  synced_at           timestamptz NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, olt_id) REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX vendor_profile_uq ON svc.vendor_profile (olt_id, kind, vendor_ref) WHERE removed_at IS NULL;
SELECT fc.enable_tenant_rls('svc.vendor_profile');

-- Neutral object -> vendor profile on a given OLT.
CREATE TABLE svc.profile_mapping (
  id                 uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id          uuid NOT NULL,
  olt_id             uuid NOT NULL,
  neutral_type       text NOT NULL CHECK (neutral_type IN ('bandwidth_profile', 'service_template_version', 'onu_model')),
  neutral_id         uuid NOT NULL,
  role               text NOT NULL DEFAULT 'primary',  -- e.g. "line", "service", "dba_up", "traffic_down"
  vendor_profile_id  uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (olt_id, neutral_type, neutral_id, role),
  FOREIGN KEY (tenant_id, olt_id)            REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, vendor_profile_id) REFERENCES svc.vendor_profile (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('svc.profile_mapping');
