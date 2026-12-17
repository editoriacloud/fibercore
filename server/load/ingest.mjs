#!/usr/bin/env node
/**
 * Telemetry ingestion capacity (NFR-PERF-006, FC-P10-006). Writes optical
 * readings with the statements the optical poll uses (one batch per OLT poll:
 * the time-series row and the latest-value upsert, set-based) from several
 * connections at once, as the tenant (row-level security on), and reports
 * rows per second. It measures the storage side only: the device side is
 * measured by run.mjs. Needs ONUs in the database (run.mjs onboards a fleet).
 *
 *   node load/ingest.mjs --database-url URL [--seconds 60] [--connections 8] [--batch 200]
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pg = createRequire(join(here, '..', 'package.json'))('pg');
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const url = arg('database-url', process.env.DATABASE_URL);
const seconds = Number(arg('seconds', 60)); const connections = Number(arg('connections', 8)); const batch = Number(arg('batch', 200));
if (!url) { console.error('--database-url is required'); process.exit(64); }

const db = new pg.Pool({ connectionString: url, max: connections + 1, application_name: 'fibercore-ingest' });
const sys = async (text, params) => { const c = await db.connect(); try { await c.query('BEGIN'); await c.query("SELECT set_config('fc.system', 'on', true)"); const r = await c.query(text, params); await c.query('COMMIT'); return r.rows; } finally { c.release(); } };
const onus = await sys('SELECT id::text AS onu_id, pon_port_id::text, olt_id::text, tenant_id::text FROM inv.onu WHERE deleted_at IS NULL ORDER BY olt_id, id LIMIT 200000');
if (onus.length < batch) { console.error(`only ${onus.length} ONUs: onboard a fleet first (run.mjs)`); process.exit(1); }
const batches = [];
for (let i = 0; i + batch <= onus.length; i += batch) batches.push(onus.slice(i, i + batch));

const INSERT = `INSERT INTO tel.onu_optical (ts, tenant_id, olt_id, pon_port_id, onu_id, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm, temperature_c, voltage_v, bias_ma)
  SELECT $1, $2, $3, r.pon_port_id, r.onu_id, r.onu_rx_dbm, r.onu_tx_dbm, r.olt_rx_dbm, r.temperature_c, r.voltage_v, r.bias_ma
    FROM jsonb_to_recordset($4::jsonb) AS r(onu_id uuid, pon_port_id uuid, onu_rx_dbm float8, onu_tx_dbm float8, olt_rx_dbm float8, temperature_c float8, voltage_v float8, bias_ma float8)
  ON CONFLICT DO NOTHING`;
const LATEST = `INSERT INTO tel.onu_latest (onu_id, tenant_id, olt_id, pon_port_id, optical_ts, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm, temperature_c, voltage_v, bias_ma, signal_level)
  SELECT r.onu_id, $2, $3, r.pon_port_id, $1, r.onu_rx_dbm, r.onu_tx_dbm, r.olt_rx_dbm, r.temperature_c, r.voltage_v, r.bias_ma, 'ok'
    FROM jsonb_to_recordset($4::jsonb) AS r(onu_id uuid, pon_port_id uuid, onu_rx_dbm float8, onu_tx_dbm float8, olt_rx_dbm float8, temperature_c float8, voltage_v float8, bias_ma float8)
  ON CONFLICT (onu_id) DO UPDATE SET optical_ts = excluded.optical_ts, onu_rx_dbm = excluded.onu_rx_dbm, onu_tx_dbm = excluded.onu_tx_dbm, olt_rx_dbm = excluded.olt_rx_dbm,
    temperature_c = excluded.temperature_c, voltage_v = excluded.voltage_v, bias_ma = excluded.bias_ma`;

let rows = 0; let k = 0; let tick = Date.now();
const end = Date.now() + seconds * 1000;
await Promise.all(Array.from({ length: connections }, async () => {
  const c = await db.connect();
  try {
    while (Date.now() < end) {
      const b = batches[k++ % batches.length];
      // Distinct timestamps per write, so every row is new (the series key is the ONU and the time).
      const at = new Date(tick++);
      const data = JSON.stringify(b.map((o) => ({ onu_id: o.onu_id, pon_port_id: o.pon_port_id, onu_rx_dbm: -14 - Math.random() * 12, onu_tx_dbm: 2.1, olt_rx_dbm: -22.5, temperature_c: 41, voltage_v: 3.3, bias_ma: 9.5 })));
      await c.query('BEGIN');
      await c.query("SELECT set_config('fc.tenant_id', $1, true)", [b[0].tenant_id]);
      await c.query(INSERT, [at, b[0].tenant_id, b[0].olt_id, data]);
      await c.query(LATEST, [at, b[0].tenant_id, b[0].olt_id, data]);
      await c.query('COMMIT');
      rows += b.length;
    }
  } finally { c.release(); }
}));
console.log(JSON.stringify({ seconds, connections, batch, rows, rows_per_second: Math.round(rows / seconds) }));
await db.end();
