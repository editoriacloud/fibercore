-- =============================================================================
-- 090_faults.sql : canonical events, alarms, incidents, correlation rules,
--                  maintenance windows, comments
-- =============================================================================

-- Canonical events (high volume, daily partitions, 90-day default retention).
CREATE TABLE flt.event (
  id           uuid NOT NULL DEFAULT fc.uuid_v7(),
  received_at  timestamptz NOT NULL DEFAULT now(),
  device_ts    timestamptz,
  tenant_id    uuid NOT NULL,
  type         text NOT NULL,             -- canonical type, e.g. "onu.los" (SRS Appendix A)
  severity     text NOT NULL CHECK (severity IN ('critical', 'major', 'minor', 'warning', 'info', 'cleared')),
  source       text NOT NULL CHECK (source IN ('trap', 'syslog', 'poll', 'threshold', 'driver', 'engine', 'collector', 'api')),
  olt_id       uuid,
  pon_port_id  uuid,
  onu_id       uuid,
  object_type  text NOT NULL,             -- onu | pon_port | olt | board | uplink | collector | ...
  object_id    uuid,
  dedup_key    text NOT NULL,             -- "<type-family>:<object_type>:<object_id>"
  attributes   jsonb NOT NULL DEFAULT '{}',
  raw          jsonb,                     -- truncated vendor payload (trap varbinds / syslog line)
  alarm_id     uuid,
  PRIMARY KEY (id, received_at)
) PARTITION BY RANGE (received_at);
CREATE INDEX event_tenant_time_idx ON flt.event (tenant_id, received_at DESC);
CREATE INDEX event_object_idx      ON flt.event (object_type, object_id, received_at DESC);
CREATE INDEX event_olt_idx         ON flt.event (olt_id, received_at DESC);
CREATE INDEX event_pon_idx         ON flt.event (pon_port_id, received_at DESC) WHERE pon_port_id IS NOT NULL;
SELECT fc.enable_tenant_rls('flt.event');

CREATE TABLE flt.correlation_rule (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid REFERENCES iam.tenant(id) ON DELETE CASCADE,   -- NULL = built-in default
  key         text NOT NULL,              -- "odn.common_ancestor", "pon.mass_los", "olt.unreachable", "area.power"
  version_no  integer NOT NULL DEFAULT 1,
  enabled     boolean NOT NULL DEFAULT true,
  params      jsonb NOT NULL,             -- window_s, min_onus, min_ratio, ...
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);
CREATE UNIQUE INDEX correlation_rule_uq ON flt.correlation_rule (tenant_id, key) NULLS NOT DISTINCT;
ALTER TABLE flt.correlation_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE flt.correlation_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON flt.correlation_rule FOR SELECT
  USING (fc.is_system() OR tenant_id IS NULL OR tenant_id = fc.current_tenant());
CREATE POLICY tenant_write ON flt.correlation_rule FOR ALL
  USING (fc.is_system() OR tenant_id = fc.current_tenant())
  WITH CHECK (fc.is_system() OR tenant_id = fc.current_tenant());

CREATE TABLE flt.incident (
  id                   uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  ref_no               bigint GENERATED ALWAYS AS IDENTITY UNIQUE,   -- human ref "INC-<ref_no>"
  tenant_id            uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  kind                 text NOT NULL CHECK (kind IN ('fiber_fault', 'power_outage', 'pon_outage', 'olt_outage',
                                                     'uplink_outage', 'degradation', 'mass_outage', 'other')),
  status               text NOT NULL DEFAULT 'open'
                       CHECK (status IN ('open', 'acknowledged', 'resolved', 'closed')),
  severity             text NOT NULL CHECK (severity IN ('critical', 'major', 'minor', 'warning')),
  title                text NOT NULL,
  probable_cause       text,
  confidence           numeric(3,2) CHECK (confidence BETWEEN 0 AND 1),
  location_type        text CHECK (location_type IN ('tree_node', 'pon_port', 'olt', 'site', 'area')),
  location_id          uuid,
  lat                  numeric(9,6),
  lng                  numeric(9,6),
  olt_id               uuid,
  pon_port_id          uuid,
  affected_onu_count   integer NOT NULL DEFAULT 0,
  recovered_onu_count  integer NOT NULL DEFAULT 0,
  descendant_onu_count integer,              -- denominator at detection time
  rule_key             text,
  rule_version         integer,
  details              jsonb NOT NULL DEFAULT '{}',
  in_maintenance       boolean NOT NULL DEFAULT false,
  assignee_user_id     uuid,
  external_ticket_ref  text,
  started_at           timestamptz NOT NULL,
  acknowledged_at      timestamptz,
  acknowledged_by      uuid,
  resolved_at          timestamptz,
  closed_at            timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE INDEX incident_open_idx ON flt.incident (tenant_id, started_at DESC) WHERE status IN ('open', 'acknowledged');
CREATE INDEX incident_time_idx ON flt.incident (tenant_id, started_at DESC);
CREATE INDEX incident_loc_idx  ON flt.incident (location_type, location_id);
SELECT fc.track_updates('flt.incident');
SELECT fc.enable_tenant_rls('flt.incident');

CREATE TABLE flt.incident_onu (
  tenant_id     uuid NOT NULL,
  incident_id   uuid NOT NULL,
  onu_id        uuid NOT NULL,
  cause         text,                       -- los | lofi | dying_gasp | ...
  failed_at     timestamptz NOT NULL,
  recovered_at  timestamptz,
  PRIMARY KEY (incident_id, onu_id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES flt.incident (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX incident_onu_onu_idx ON flt.incident_onu (onu_id);
SELECT fc.enable_tenant_rls('flt.incident_onu');

CREATE TABLE flt.alarm (
  id                   uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id            uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  type                 text NOT NULL,
  severity             text NOT NULL CHECK (severity IN ('critical', 'major', 'minor', 'warning', 'info')),
  status               text NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active', 'acknowledged', 'cleared', 'closed')),
  object_type          text NOT NULL,
  object_id            uuid,
  olt_id               uuid,
  pon_port_id          uuid,
  onu_id               uuid,
  dedup_key            text NOT NULL,
  summary              text NOT NULL,
  details              jsonb NOT NULL DEFAULT '{}',
  occurrence_count     integer NOT NULL DEFAULT 1,
  first_seen_at        timestamptz NOT NULL,
  last_seen_at         timestamptz NOT NULL,
  acknowledged_at      timestamptz,
  acknowledged_by      uuid,
  cleared_at           timestamptz,
  cleared_by_type      text CHECK (cleared_by_type IN ('auto', 'user', 'api', 'system')),
  cleared_by_id        uuid,
  closed_at            timestamptz,
  incident_id          uuid,
  suppressed           boolean NOT NULL DEFAULT false,
  suppressed_reason    text CHECK (suppressed_reason IN ('incident', 'maintenance', 'flapping', 'parent_down')),
  assignee_user_id     uuid,
  external_ticket_ref  text,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES flt.incident (tenant_id, id) ON DELETE SET NULL (incident_id)
);
-- At most one open alarm per dedup key: the deduplication anchor.
CREATE UNIQUE INDEX alarm_open_dedup_uq ON flt.alarm (tenant_id, dedup_key)
  WHERE status IN ('active', 'acknowledged');
CREATE INDEX alarm_open_list_idx ON flt.alarm (tenant_id, severity, last_seen_at DESC)
  WHERE status IN ('active', 'acknowledged');
CREATE INDEX alarm_onu_idx       ON flt.alarm (onu_id, first_seen_at DESC) WHERE onu_id IS NOT NULL;
CREATE INDEX alarm_olt_idx       ON flt.alarm (olt_id, first_seen_at DESC);
CREATE INDEX alarm_incident_idx  ON flt.alarm (incident_id) WHERE incident_id IS NOT NULL;
CREATE INDEX alarm_history_idx   ON flt.alarm (tenant_id, first_seen_at DESC);
SELECT fc.track_updates('flt.alarm');
SELECT fc.enable_tenant_rls('flt.alarm');

CREATE TABLE flt.alarm_transition (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL,
  alarm_id     uuid NOT NULL,
  from_status  text,
  to_status    text NOT NULL,
  actor_type   text NOT NULL,
  actor_id     uuid,
  note         text,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, alarm_id) REFERENCES flt.alarm (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX alarm_transition_alarm_idx ON flt.alarm_transition (alarm_id, occurred_at);
SELECT fc.enable_tenant_rls('flt.alarm_transition');

CREATE TABLE flt.comment (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  subject_type  text NOT NULL CHECK (subject_type IN ('alarm', 'incident')),
  subject_id    uuid NOT NULL,
  author_id     uuid NOT NULL,
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  edited_at     timestamptz
);
CREATE INDEX comment_subject_idx ON flt.comment (subject_type, subject_id, created_at);
SELECT fc.enable_tenant_rls('flt.comment');

CREATE TABLE flt.maintenance_window (
  id                      uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id               uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  name                    text NOT NULL,
  scope_type              text NOT NULL CHECK (scope_type IN ('olt', 'pon_port', 'site', 'tree_node')),
  scope_ids               uuid[] NOT NULL CHECK (cardinality(scope_ids) >= 1),
  starts_at               timestamptz NOT NULL,
  ends_at                 timestamptz NOT NULL,
  recurrence_rule         text,            -- RFC 5545 RRULE; occurrences expanded by the app
  suppress_notifications  boolean NOT NULL DEFAULT true,
  suppress_webhooks       boolean NOT NULL DEFAULT false,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX maintenance_window_active_idx ON flt.maintenance_window USING gist (tstzrange(starts_at, ends_at));
SELECT fc.enable_tenant_rls('flt.maintenance_window');
