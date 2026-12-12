-- =============================================================================
-- 030_inventory.sql : sites, credentials, collectors, OLTs, boards, ports,
--                     ONU models, ONUs, state history, stock & assets
-- =============================================================================

CREATE TABLE inv.region (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  parent_id   uuid REFERENCES inv.region(id) ON DELETE RESTRICT,
  code        text NOT NULL,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);
SELECT fc.track_updates('inv.region');
SELECT fc.enable_tenant_rls('inv.region');

CREATE TABLE inv.site (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  region_id   uuid REFERENCES inv.region(id) ON DELETE SET NULL,
  kind        text NOT NULL DEFAULT 'central_office'
              CHECK (kind IN ('central_office', 'pop', 'cabinet', 'building', 'datacenter', 'other')),
  code        text NOT NULL,
  name        text NOT NULL,
  address     text,
  lat         numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng         numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  tags        text[] NOT NULL DEFAULT '{}',
  custom      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  CHECK ((lat IS NULL) = (lng IS NULL))
);
SELECT fc.track_updates('inv.site');
SELECT fc.enable_tenant_rls('inv.site');

-- Device credentials. Secret material is ONE envelope-encrypted blob:
--   [format ver][kek id][wrapped DEK][iv][auth tag][ciphertext(JSON)]
-- Non-secret descriptors (username, SNMPv3 auth/priv protocol) live in params.
CREATE TABLE inv.credential_set (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('ssh', 'telnet', 'snmp_v2c', 'snmp_v3', 'netconf', 'http_api')),
  params       jsonb NOT NULL DEFAULT '{}',
  secret_enc   bytea NOT NULL,
  kek_id       text NOT NULL,          -- which key-encryption key wrapped the DEK (rotation)
  rotated_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);
CREATE INDEX credential_set_kek_idx ON inv.credential_set (kek_id);
SELECT fc.track_updates('inv.credential_set');
SELECT fc.enable_tenant_rls('inv.credential_set');

-- Remote collectors (owned by the collectors module, ops schema).
CREATE TABLE ops.collector (
  id                     uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id              uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  site_id                uuid,
  name                   text NOT NULL,
  status                 text NOT NULL DEFAULT 'pending_enrollment'
                         CHECK (status IN ('pending_enrollment', 'connected', 'disconnected', 'revoked')),
  enrollment_token_hash  bytea,
  enrollment_expires_at  timestamptz,
  cert_fingerprint       text UNIQUE,
  cert_expires_at        timestamptz,
  software_version       text,
  hostname               text,
  last_ip                inet,
  last_seen_at           timestamptz,
  capabilities           jsonb NOT NULL DEFAULT '{}',
  stats                  jsonb NOT NULL DEFAULT '{}',  -- queue depth, buffered items, load
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  version                integer NOT NULL DEFAULT 1,
  revoked_at             timestamptz,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES inv.site (tenant_id, id) ON DELETE RESTRICT
);
SELECT fc.track_updates('ops.collector');
SELECT fc.enable_tenant_rls('ops.collector');

CREATE TABLE inv.olt (
  id                       uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id                uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  site_id                  uuid,
  name                     text NOT NULL,
  vendor                   text,                        -- "huawei", "zte", "vsol", ... (detected or set)
  model                    text,
  firmware_version         text,
  hardware_version         text,
  serial_number            text,
  driver_id                text,                        -- e.g. "@fibercore/driver-huawei"
  driver_mode              text NOT NULL DEFAULT 'auto' CHECK (driver_mode IN ('auto', 'pinned')),
  driver_version           text,
  mgmt_host                text NOT NULL,               -- IP or DNS name
  ssh_port                 integer DEFAULT 22   CHECK (ssh_port BETWEEN 1 AND 65535),
  telnet_port              integer DEFAULT 23   CHECK (telnet_port BETWEEN 1 AND 65535),
  snmp_port                integer DEFAULT 161  CHECK (snmp_port BETWEEN 1 AND 65535),
  netconf_port             integer DEFAULT 830  CHECK (netconf_port BETWEEN 1 AND 65535),
  transports               text[] NOT NULL DEFAULT '{ssh,snmp}'
                           CHECK (transports <@ ARRAY['ssh','telnet','snmp','netconf','http']),
  cli_credential_id        uuid,
  snmp_credential_id       uuid,
  netconf_credential_id    uuid,
  collector_id             uuid,
  lifecycle                text NOT NULL DEFAULT 'staging'
                           CHECK (lifecycle IN ('planned', 'staging', 'active', 'maintenance', 'decommissioned')),
  reachability             text NOT NULL DEFAULT 'unknown'
                           CHECK (reachability IN ('unknown', 'reachable', 'degraded', 'unreachable')),
  reachability_changed_at  timestamptz,
  last_seen_at             timestamptz,
  last_inventory_sync_at   timestamptz,
  last_backup_at           timestamptz,
  pon_technologies         text[] NOT NULL DEFAULT '{}',
  capabilities             jsonb NOT NULL DEFAULT '{}', -- resolved driver capability snapshot
  driver_settings          jsonb NOT NULL DEFAULT '{}', -- session limit, poll intervals, quirks
  lat                      numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng                      numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  tags                     text[] NOT NULL DEFAULT '{}',
  custom                   jsonb NOT NULL DEFAULT '{}',
  notes                    text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  version                  integer NOT NULL DEFAULT 1,
  deleted_at               timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id)               REFERENCES inv.site (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cli_credential_id)     REFERENCES inv.credential_set (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, snmp_credential_id)    REFERENCES inv.credential_set (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, netconf_credential_id) REFERENCES inv.credential_set (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, collector_id)          REFERENCES ops.collector (tenant_id, id) ON DELETE RESTRICT,
  CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE UNIQUE INDEX olt_name_uq ON inv.olt (tenant_id, name) WHERE deleted_at IS NULL;
CREATE INDEX olt_site_idx      ON inv.olt (site_id);
CREATE INDEX olt_collector_idx ON inv.olt (collector_id) WHERE collector_id IS NOT NULL;
CREATE INDEX olt_state_idx     ON inv.olt (tenant_id, lifecycle, reachability) WHERE deleted_at IS NULL;
SELECT fc.track_updates('inv.olt');
SELECT fc.enable_tenant_rls('inv.olt');

-- Boards / cards. Vendor addressing normalized to rack/shelf/slot
-- (Huawei frame -> shelf, rack 0; ZTE rack/shelf/slot as-is).
CREATE TABLE inv.olt_board (
  id               uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id        uuid NOT NULL,
  olt_id           uuid NOT NULL,
  rack             smallint NOT NULL DEFAULT 0,
  shelf            smallint NOT NULL DEFAULT 0,
  slot             smallint NOT NULL,
  kind             text NOT NULL DEFAULT 'other'
                   CHECK (kind IN ('control', 'pon', 'uplink', 'power', 'fan', 'combo', 'other')),
  board_type       text,                 -- vendor type, e.g. "H901GPHF", "GTGH"
  status           text,                 -- normalized: normal | fault | offline | absent | unknown
  vendor_status    text,                 -- raw vendor status string
  serial_number    text,
  hardware_version text,
  software_version text,
  attributes       jsonb NOT NULL DEFAULT '{}',
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  removed_at       timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, olt_id) REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX olt_board_position_uq ON inv.olt_board (olt_id, rack, shelf, slot) WHERE removed_at IS NULL;
SELECT fc.enable_tenant_rls('inv.olt_board');

CREATE TABLE inv.olt_port (
  id                  uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id           uuid NOT NULL,
  delegate_tenant_id  uuid REFERENCES iam.tenant(id) ON DELETE SET NULL,  -- wholesale delegation
  olt_id              uuid NOT NULL,
  board_id            uuid,
  kind                text NOT NULL CHECK (kind IN ('pon', 'uplink', 'mgmt')),
  technology          text NOT NULL CHECK (technology IN
                        ('gpon', 'xgpon', 'xgspon', 'combo_gpon_xgspon', 'epon', '10gepon', 'ethernet')),
  rack                smallint NOT NULL DEFAULT 0,
  shelf               smallint NOT NULL DEFAULT 0,
  slot                smallint NOT NULL,
  port                smallint NOT NULL,
  name                text NOT NULL,            -- vendor display, e.g. "0/1/3", "gpon-olt_1/2/3"
  if_index            integer,
  admin_state         text CHECK (admin_state IN ('up', 'down')),
  oper_state          text CHECK (oper_state IN ('up', 'down', 'unknown')),
  speed_mbps          integer,
  max_onus            smallint,                 -- logical limit (e.g. 128 GPON)
  description         text,
  attributes          jsonb NOT NULL DEFAULT '{}',
  first_seen_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (olt_id, id),
  FOREIGN KEY (tenant_id, olt_id)   REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, board_id) REFERENCES inv.olt_board (tenant_id, id) ON DELETE SET NULL (board_id)
);
CREATE UNIQUE INDEX olt_port_position_uq
  ON inv.olt_port (olt_id, kind, rack, shelf, slot, port) WHERE removed_at IS NULL;
CREATE INDEX olt_port_board_idx ON inv.olt_port (board_id);
SELECT fc.enable_tenant_rls('inv.olt_port', true);

CREATE TABLE inv.sfp_module (
  id              uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id       uuid NOT NULL,
  olt_port_id     uuid,
  vendor          text,
  part_number     text,
  serial_number   text,
  module_type     text,             -- "GPON C+", "XGS-PON N1", "10G-LR", ...
  wavelength_nm   integer,
  ddm             jsonb NOT NULL DEFAULT '{}',   -- last DDM snapshot
  installed_at    timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  FOREIGN KEY (tenant_id, olt_port_id) REFERENCES inv.olt_port (tenant_id, id) ON DELETE SET NULL (olt_port_id)
);
CREATE UNIQUE INDEX sfp_current_uq ON inv.sfp_module (olt_port_id) WHERE removed_at IS NULL;
CREATE INDEX sfp_serial_idx ON inv.sfp_module (tenant_id, serial_number);
SELECT fc.enable_tenant_rls('inv.sfp_module');

-- ONU model catalogue. Built-in models: tenant_id NULL, shared read-only.
CREATE TABLE inv.onu_model (
  id                     uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id              uuid REFERENCES iam.tenant(id) ON DELETE CASCADE,
  vendor                 text NOT NULL,
  model                  text NOT NULL,
  equipment_id_patterns  text[] NOT NULL DEFAULT '{}',  -- regexes matched against reported equipment id
  device_type            text NOT NULL CHECK (device_type IN ('sfu', 'hgu', 'mdu', 'sbu', 'sfp_onu', 'other')),
  technologies           text[] NOT NULL DEFAULT '{gpon}',
  eth_ports              smallint NOT NULL DEFAULT 1,
  pots_ports             smallint NOT NULL DEFAULT 0,
  wifi_bands             text[] NOT NULL DEFAULT '{}',    -- {"2.4","5","6"}
  catv                   boolean NOT NULL DEFAULT false,
  usb_ports              smallint NOT NULL DEFAULT 0,
  capabilities           jsonb NOT NULL DEFAULT '{}',     -- omci_wan, tr069, ipv6, ...
  vendor_type_profiles   jsonb NOT NULL DEFAULT '{}',     -- per OLT vendor: {"zte": {"onu_type": "ZTE-F660"}}
  is_builtin             boolean NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  version                integer NOT NULL DEFAULT 1,
  CHECK (is_builtin = (tenant_id IS NULL))
);
CREATE UNIQUE INDEX onu_model_uq ON inv.onu_model (tenant_id, lower(vendor), lower(model)) NULLS NOT DISTINCT;
SELECT fc.track_updates('inv.onu_model');
ALTER TABLE inv.onu_model ENABLE ROW LEVEL SECURITY;
ALTER TABLE inv.onu_model FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON inv.onu_model FOR SELECT
  USING (fc.is_system() OR tenant_id IS NULL OR tenant_id = fc.current_tenant());
CREATE POLICY tenant_write ON inv.onu_model FOR ALL
  USING (fc.is_system() OR tenant_id = fc.current_tenant())
  WITH CHECK (fc.is_system() OR tenant_id = fc.current_tenant());

CREATE TABLE inv.onu (
  id                     uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id              uuid NOT NULL,
  delegate_tenant_id     uuid REFERENCES iam.tenant(id) ON DELETE SET NULL,
  olt_id                 uuid NOT NULL,
  pon_port_id            uuid NOT NULL,
  onu_index              smallint NOT NULL CHECK (onu_index >= 0),   -- ONU-ID / LLID on the port
  serial_number          text CHECK (serial_number ~ '^[A-Z0-9]{4}[0-9A-F]{8}$'),
  mac_address            macaddr,
  loid                   text,
  auth_secret_enc        bytea,                 -- GPON password / LOID password (encrypted)
  model_id               uuid REFERENCES inv.onu_model(id) ON DELETE SET NULL,
  vendor_code            text,                  -- 4-char vendor id from SN / reported
  equipment_id           text,
  firmware_version       text,
  hardware_version       text,
  description            text,
  external_ref           text,                  -- key used by business systems
  address                text,
  lat                    numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng                    numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  admin_state            text NOT NULL DEFAULT 'enabled'
                         CHECK (admin_state IN ('enabled', 'disabled', 'suspended')),
  oper_state             text NOT NULL DEFAULT 'unknown'
                         CHECK (oper_state IN ('online', 'offline', 'los', 'dying_gasp', 'power_off',
                                               'disabled', 'unauthorized', 'unknown')),
  oper_state_changed_at  timestamptz,
  last_down_cause        text,
  last_online_at         timestamptz,
  last_offline_at        timestamptz,
  management_mode        text NOT NULL DEFAULT 'managed'
                         CHECK (management_mode IN ('managed', 'imported_custom', 'unmanaged')),
  provisioning_status    text NOT NULL DEFAULT 'pending'
                         CHECK (provisioning_status IN ('pending', 'provisioning', 'provisioned', 'failed',
                                                        'deprovisioning', 'drift')),
  tags                   text[] NOT NULL DEFAULT '{}',
  custom                 jsonb NOT NULL DEFAULT '{}',
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  version                integer NOT NULL DEFAULT 1,
  deleted_at             timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, olt_id)   REFERENCES inv.olt (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (olt_id, pon_port_id) REFERENCES inv.olt_port (olt_id, id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(serial_number, mac_address, loid) >= 1),
  CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE UNIQUE INDEX onu_position_uq ON inv.onu (pon_port_id, onu_index)    WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX onu_serial_uq   ON inv.onu (tenant_id, serial_number)   WHERE deleted_at IS NULL AND serial_number IS NOT NULL;
CREATE UNIQUE INDEX onu_mac_uq      ON inv.onu (tenant_id, mac_address)     WHERE deleted_at IS NULL AND mac_address IS NOT NULL;
CREATE UNIQUE INDEX onu_extref_uq   ON inv.onu (tenant_id, external_ref)    WHERE deleted_at IS NULL AND external_ref IS NOT NULL;
CREATE INDEX onu_loid_idx           ON inv.onu (tenant_id, loid)            WHERE loid IS NOT NULL;
CREATE INDEX onu_olt_state_idx      ON inv.onu (olt_id, oper_state)         WHERE deleted_at IS NULL;
CREATE INDEX onu_tenant_state_idx   ON inv.onu (tenant_id, oper_state)      WHERE deleted_at IS NULL;
CREATE INDEX onu_delegate_idx       ON inv.onu (delegate_tenant_id)         WHERE delegate_tenant_id IS NOT NULL;
CREATE INDEX onu_model_idx          ON inv.onu (model_id);
-- Fuzzy search and tag filters: see 110_search.sql (non-leakproof operators
-- cannot use indexes under RLS, so they run on the inv.search_doc projection).
SELECT fc.track_updates('inv.onu');
SELECT fc.enable_tenant_rls('inv.onu', true);

CREATE TABLE inv.onu_state_history (
  changed_at   timestamptz NOT NULL,
  tenant_id    uuid NOT NULL,
  onu_id       uuid NOT NULL,
  olt_id       uuid NOT NULL,
  pon_port_id  uuid NOT NULL,
  from_state   text,
  to_state     text NOT NULL,
  cause        text,
  source       text NOT NULL CHECK (source IN ('trap', 'poll', 'syslog', 'api', 'engine'))
) PARTITION BY RANGE (changed_at);
CREATE INDEX onu_state_history_onu_idx ON inv.onu_state_history (onu_id, changed_at DESC);
CREATE INDEX onu_state_history_pon_idx ON inv.onu_state_history (pon_port_id, changed_at DESC);
SELECT fc.enable_tenant_rls('inv.onu_state_history');

-- ---------------------------------------------------------------------------
-- Stock, technicians, asset history (R2/R3)
-- ---------------------------------------------------------------------------
CREATE TABLE inv.technician (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  user_id     uuid,
  name        text NOT NULL,
  phone       text,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE SET NULL (user_id)
);
SELECT fc.enable_tenant_rls('inv.technician');

CREATE TABLE inv.warehouse (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  site_id     uuid,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES inv.site (tenant_id, id) ON DELETE SET NULL (site_id)
);
SELECT fc.enable_tenant_rls('inv.warehouse');

-- Serialized items have serial_number + quantity 1; bulk items have quantity.
CREATE TABLE inv.stock_item (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  item_type      text NOT NULL CHECK (item_type IN ('onu', 'sfp', 'splitter', 'cable', 'connector', 'other')),
  sku            text NOT NULL,
  onu_model_id   uuid REFERENCES inv.onu_model(id) ON DELETE SET NULL,
  serial_number  text,
  quantity       integer NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  status         text NOT NULL DEFAULT 'in_stock'
                 CHECK (status IN ('in_stock', 'issued', 'installed', 'rma', 'scrapped')),
  warehouse_id   uuid,
  technician_id  uuid,
  installed_ref  uuid,                -- e.g. inv.onu.id once installed
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, warehouse_id)  REFERENCES inv.warehouse (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, technician_id) REFERENCES inv.technician (tenant_id, id) ON DELETE RESTRICT,
  CHECK (serial_number IS NULL OR quantity = 1)
);
CREATE UNIQUE INDEX stock_serial_uq ON inv.stock_item (tenant_id, item_type, serial_number)
  WHERE serial_number IS NOT NULL AND status <> 'scrapped';
SELECT fc.track_updates('inv.stock_item');
SELECT fc.enable_tenant_rls('inv.stock_item');

-- Immutable lifecycle history for any asset (OLT, board, SFP, ONU, splitter, stock item).
CREATE TABLE inv.asset_event (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  asset_type   text NOT NULL,
  asset_id     uuid NOT NULL,
  event        text NOT NULL,        -- created, received, issued, installed, replaced, removed, rma, ...
  details      jsonb NOT NULL DEFAULT '{}',
  actor_type   text NOT NULL,
  actor_id     uuid,
  occurred_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_event_asset_idx ON inv.asset_event (asset_type, asset_id, occurred_at DESC);
SELECT fc.enable_tenant_rls('inv.asset_event');
CREATE TRIGGER trg_asset_event_guard BEFORE UPDATE ON inv.asset_event
  FOR EACH ROW EXECUTE FUNCTION fc.trg_immutable();
