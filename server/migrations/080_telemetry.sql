-- =============================================================================
-- 080_telemetry.sql : thresholds, latest-value tables, partitioned raw
--                     samples, hourly/daily rollups
--
-- Native partitioning layout (default; TimescaleDB variant in 900_*.sql):
--   raw samples   : daily partitions   (retention: drop partitions > 7 d)
--   hourly rollup : monthly partitions (retention: 13 months)
--   daily rollup  : yearly partitions  (retention: 5 years)
-- No foreign keys on sample tables (ingest speed; history survives deletes).
-- No default partition: the maintainer pre-creates partitions 7 days ahead;
-- ingestion that hits a missing partition triggers ensure_partitions + retry.
-- =============================================================================

CREATE TABLE tel.threshold (
  id              uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id       uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  metric          text NOT NULL,          -- "onu.rx_dbm", "onu.olt_rx_dbm", "olt.cpu_pct", "pon.util_pct", ...
  scope_type      text NOT NULL DEFAULT 'tenant'
                  CHECK (scope_type IN ('tenant', 'site', 'olt', 'pon_port', 'onu_model', 'service_template', 'onu')),
  scope_id        uuid,
  direction       text NOT NULL CHECK (direction IN ('below', 'above')),
  warning_value   double precision,
  critical_value  double precision,
  hysteresis      double precision NOT NULL DEFAULT 0 CHECK (hysteresis >= 0),
  min_duration_s  integer NOT NULL DEFAULT 0,      -- must persist this long before raising
  enabled         boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  CHECK ((scope_type = 'tenant') = (scope_id IS NULL)),
  CHECK (warning_value IS NOT NULL OR critical_value IS NOT NULL)
);
CREATE UNIQUE INDEX threshold_scope_uq ON tel.threshold (tenant_id, metric, scope_type, scope_id) NULLS NOT DISTINCT;
SELECT fc.track_updates('tel.threshold');
SELECT fc.enable_tenant_rls('tel.threshold');

-- ---------------------------------------------------------------------------
-- Latest values (one row per object; upserted on ingest). Serves list views
-- such as "ONUs sorted by Rx" without touching time-series tables.
-- ---------------------------------------------------------------------------
CREATE TABLE tel.onu_latest (
  onu_id         uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  olt_id         uuid NOT NULL,
  pon_port_id    uuid NOT NULL,
  optical_ts     timestamptz,
  onu_rx_dbm     real,
  onu_tx_dbm     real,
  olt_rx_dbm     real,
  temperature_c  real,
  voltage_v      real,
  bias_ma        real,
  traffic_ts     timestamptz,
  in_bps         bigint,
  out_bps        bigint,
  distance_m     integer,
  uptime_s       bigint,
  signal_level   text CHECK (signal_level IN ('ok', 'warning', 'critical', 'overload', 'unknown')),
  FOREIGN KEY (tenant_id, onu_id) REFERENCES inv.onu (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX onu_latest_rx_idx     ON tel.onu_latest (tenant_id, onu_rx_dbm);
CREATE INDEX onu_latest_signal_idx ON tel.onu_latest (tenant_id, signal_level) WHERE signal_level IN ('warning', 'critical', 'overload');
CREATE INDEX onu_latest_pon_idx    ON tel.onu_latest (pon_port_id);
SELECT fc.enable_tenant_rls('tel.onu_latest');

CREATE TABLE tel.pon_port_latest (
  pon_port_id          uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL,
  olt_id               uuid NOT NULL,
  ts                   timestamptz NOT NULL,
  in_bps               bigint,
  out_bps              bigint,
  utilization_in_pct   real,
  utilization_out_pct  real,
  onu_total            smallint,
  onu_online           smallint,
  tx_dbm               real,
  temperature_c        real,
  FOREIGN KEY (tenant_id, pon_port_id) REFERENCES inv.olt_port (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX pon_port_latest_util_idx ON tel.pon_port_latest (tenant_id, utilization_in_pct DESC);
SELECT fc.enable_tenant_rls('tel.pon_port_latest');

CREATE TABLE tel.olt_latest (
  olt_id         uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  ts             timestamptz NOT NULL,
  cpu_pct        real,
  memory_pct     real,
  temperature_c  real,
  uptime_s       bigint,
  components     jsonb NOT NULL DEFAULT '{}',  -- per board/fan/PSU snapshot
  FOREIGN KEY (tenant_id, olt_id) REFERENCES inv.olt (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('tel.olt_latest');

-- ---------------------------------------------------------------------------
-- Raw samples (daily partitions)
-- ---------------------------------------------------------------------------
CREATE TABLE tel.onu_optical (
  ts             timestamptz NOT NULL,
  tenant_id      uuid NOT NULL,
  olt_id         uuid NOT NULL,
  pon_port_id    uuid NOT NULL,
  onu_id         uuid NOT NULL,
  onu_rx_dbm     real,
  onu_tx_dbm     real,
  olt_rx_dbm     real,
  temperature_c  real,
  voltage_v      real,
  bias_ma        real
) PARTITION BY RANGE (ts);
CREATE UNIQUE INDEX onu_optical_onu_ts_uq ON tel.onu_optical (onu_id, ts);
CREATE INDEX onu_optical_pon_ts_idx       ON tel.onu_optical (pon_port_id, ts);
SELECT fc.enable_tenant_rls('tel.onu_optical');

CREATE TABLE tel.onu_traffic (
  ts           timestamptz NOT NULL,
  tenant_id    uuid NOT NULL,
  olt_id       uuid NOT NULL,
  pon_port_id  uuid NOT NULL,
  onu_id       uuid NOT NULL,
  in_octets    bigint,          -- raw counters (for audit/recompute)
  out_octets   bigint,
  in_bps       bigint,          -- rate since previous sample (wrap/reset handled at ingest)
  out_bps      bigint,
  in_errors    bigint,
  out_errors   bigint
) PARTITION BY RANGE (ts);
CREATE UNIQUE INDEX onu_traffic_onu_ts_uq ON tel.onu_traffic (onu_id, ts);
SELECT fc.enable_tenant_rls('tel.onu_traffic');

CREATE TABLE tel.pon_port_stats (
  ts                   timestamptz NOT NULL,
  tenant_id            uuid NOT NULL,
  olt_id               uuid NOT NULL,
  pon_port_id          uuid NOT NULL,
  in_bps               bigint,
  out_bps              bigint,
  utilization_in_pct   real,
  utilization_out_pct  real,
  onu_total            smallint,
  onu_online           smallint,
  tx_dbm               real,
  temperature_c        real
) PARTITION BY RANGE (ts);
CREATE UNIQUE INDEX pon_port_stats_uq ON tel.pon_port_stats (pon_port_id, ts);
SELECT fc.enable_tenant_rls('tel.pon_port_stats');

CREATE TABLE tel.olt_health (
  ts             timestamptz NOT NULL,
  tenant_id      uuid NOT NULL,
  olt_id         uuid NOT NULL,
  component      text NOT NULL DEFAULT 'chassis',   -- "chassis", "board:0/0/9", "psu:1", ...
  cpu_pct        real,
  memory_pct     real,
  temperature_c  real
) PARTITION BY RANGE (ts);
CREATE UNIQUE INDEX olt_health_uq ON tel.olt_health (olt_id, component, ts);
SELECT fc.enable_tenant_rls('tel.olt_health');

CREATE TABLE tel.uplink_stats (
  ts          timestamptz NOT NULL,
  tenant_id   uuid NOT NULL,
  olt_id      uuid NOT NULL,
  port_id     uuid NOT NULL,
  in_bps      bigint,
  out_bps     bigint,
  in_errors   bigint,
  out_errors  bigint
) PARTITION BY RANGE (ts);
CREATE UNIQUE INDEX uplink_stats_uq ON tel.uplink_stats (port_id, ts);
SELECT fc.enable_tenant_rls('tel.uplink_stats');

-- ---------------------------------------------------------------------------
-- Rollups (hourly: monthly partitions; daily: yearly partitions)
-- ---------------------------------------------------------------------------
CREATE TABLE tel.onu_optical_1h (
  bucket          timestamptz NOT NULL,
  tenant_id       uuid NOT NULL,
  olt_id          uuid NOT NULL,
  pon_port_id     uuid NOT NULL,
  onu_id          uuid NOT NULL,
  samples         smallint NOT NULL,
  onu_rx_min      real, onu_rx_avg real, onu_rx_max real, onu_rx_last real,
  onu_tx_avg      real,
  olt_rx_min      real, olt_rx_avg real, olt_rx_max real,
  temperature_avg real, temperature_max real
) PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX onu_optical_1h_uq ON tel.onu_optical_1h (onu_id, bucket);
CREATE INDEX onu_optical_1h_pon_idx   ON tel.onu_optical_1h (pon_port_id, bucket);
SELECT fc.enable_tenant_rls('tel.onu_optical_1h');

CREATE TABLE tel.onu_optical_1d (LIKE tel.onu_optical_1h INCLUDING DEFAULTS INCLUDING CONSTRAINTS)
  PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX onu_optical_1d_uq ON tel.onu_optical_1d (onu_id, bucket);
CREATE INDEX onu_optical_1d_pon_idx   ON tel.onu_optical_1d (pon_port_id, bucket);
SELECT fc.enable_tenant_rls('tel.onu_optical_1d');

CREATE TABLE tel.onu_traffic_1h (
  bucket       timestamptz NOT NULL,
  tenant_id    uuid NOT NULL,
  olt_id       uuid NOT NULL,
  pon_port_id  uuid NOT NULL,
  onu_id       uuid NOT NULL,
  samples      smallint NOT NULL,
  in_bytes     bigint, out_bytes bigint,          -- volume in bucket
  in_bps_avg   bigint, in_bps_max bigint, in_bps_p95 bigint,
  out_bps_avg  bigint, out_bps_max bigint, out_bps_p95 bigint
) PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX onu_traffic_1h_uq ON tel.onu_traffic_1h (onu_id, bucket);
SELECT fc.enable_tenant_rls('tel.onu_traffic_1h');

CREATE TABLE tel.onu_traffic_1d (LIKE tel.onu_traffic_1h INCLUDING DEFAULTS INCLUDING CONSTRAINTS)
  PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX onu_traffic_1d_uq ON tel.onu_traffic_1d (onu_id, bucket);
SELECT fc.enable_tenant_rls('tel.onu_traffic_1d');

CREATE TABLE tel.pon_port_stats_1h (
  bucket                   timestamptz NOT NULL,
  tenant_id                uuid NOT NULL,
  olt_id                   uuid NOT NULL,
  pon_port_id              uuid NOT NULL,
  samples                  smallint NOT NULL,
  in_bps_avg bigint, in_bps_max bigint, in_bps_p95 bigint,
  out_bps_avg bigint, out_bps_max bigint, out_bps_p95 bigint,
  utilization_in_p95_pct   real,
  utilization_out_p95_pct  real,
  onu_online_min           smallint,
  onu_total_max            smallint,
  tx_dbm_avg               real
) PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX pon_port_stats_1h_uq ON tel.pon_port_stats_1h (pon_port_id, bucket);
SELECT fc.enable_tenant_rls('tel.pon_port_stats_1h');

CREATE TABLE tel.pon_port_stats_1d (LIKE tel.pon_port_stats_1h INCLUDING DEFAULTS INCLUDING CONSTRAINTS)
  PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX pon_port_stats_1d_uq ON tel.pon_port_stats_1d (pon_port_id, bucket);
SELECT fc.enable_tenant_rls('tel.pon_port_stats_1d');

CREATE TABLE tel.olt_health_1h (
  bucket           timestamptz NOT NULL,
  tenant_id        uuid NOT NULL,
  olt_id           uuid NOT NULL,
  component        text NOT NULL,
  samples          smallint NOT NULL,
  cpu_avg real, cpu_max real,
  memory_avg real, memory_max real,
  temperature_avg real, temperature_max real
) PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX olt_health_1h_uq ON tel.olt_health_1h (olt_id, component, bucket);
SELECT fc.enable_tenant_rls('tel.olt_health_1h');

CREATE TABLE tel.olt_health_1d (LIKE tel.olt_health_1h INCLUDING DEFAULTS INCLUDING CONSTRAINTS)
  PARTITION BY RANGE (bucket);
CREATE UNIQUE INDEX olt_health_1d_uq ON tel.olt_health_1d (olt_id, component, bucket);
SELECT fc.enable_tenant_rls('tel.olt_health_1d');

-- Reference rollup (pattern used by every *_1h / *_1d table; the telemetry
-- module generates the others the same way). Idempotent: safe to re-run for
-- late-arriving samples.
CREATE OR REPLACE FUNCTION tel.rollup_onu_optical_1h(p_bucket timestamptz)
RETURNS bigint
LANGUAGE sql
AS $$
  WITH ins AS (
    INSERT INTO tel.onu_optical_1h AS r
      (bucket, tenant_id, olt_id, pon_port_id, onu_id, samples,
       onu_rx_min, onu_rx_avg, onu_rx_max, onu_rx_last, onu_tx_avg,
       olt_rx_min, olt_rx_avg, olt_rx_max, temperature_avg, temperature_max)
    SELECT date_trunc('hour', p_bucket, 'UTC'), tenant_id,
           (array_agg(olt_id ORDER BY ts DESC))[1],
           (array_agg(pon_port_id ORDER BY ts DESC))[1],
           onu_id, count(*),
           min(onu_rx_dbm), avg(onu_rx_dbm), max(onu_rx_dbm),
           (array_agg(onu_rx_dbm ORDER BY ts DESC))[1],
           avg(onu_tx_dbm),
           min(olt_rx_dbm), avg(olt_rx_dbm), max(olt_rx_dbm),
           avg(temperature_c), max(temperature_c)
      FROM tel.onu_optical
     WHERE ts >= date_trunc('hour', p_bucket, 'UTC')
       AND ts <  date_trunc('hour', p_bucket, 'UTC') + interval '1 hour'
     GROUP BY tenant_id, onu_id
    ON CONFLICT (onu_id, bucket) DO UPDATE SET
       olt_id = EXCLUDED.olt_id, pon_port_id = EXCLUDED.pon_port_id, samples = EXCLUDED.samples,
       onu_rx_min = EXCLUDED.onu_rx_min, onu_rx_avg = EXCLUDED.onu_rx_avg,
       onu_rx_max = EXCLUDED.onu_rx_max, onu_rx_last = EXCLUDED.onu_rx_last,
       onu_tx_avg = EXCLUDED.onu_tx_avg, olt_rx_min = EXCLUDED.olt_rx_min,
       olt_rx_avg = EXCLUDED.olt_rx_avg, olt_rx_max = EXCLUDED.olt_rx_max,
       temperature_avg = EXCLUDED.temperature_avg, temperature_max = EXCLUDED.temperature_max
    RETURNING 1)
  SELECT count(*) FROM ins;
$$;
