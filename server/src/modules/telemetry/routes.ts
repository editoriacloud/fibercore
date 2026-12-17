/** Telemetry API: ONU and OLT time series, thresholds (FC-P4-001 Telemetry). */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, type JobRow } from '../../platform/jobs.ts';
import { sendJob } from '../jobs/index.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import { idParams, UUID } from '../iam/http.ts';
import { loadOnu } from '../inventory/index.ts';
import { loadOlt } from '../inventory/olts.ts';
import { assertTenantWide } from '../inventory/scope.ts';
import { DEFAULT_THRESHOLDS, effective, thresholdsOf } from './poller.ts';

const RANGE = { from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, resolution: { type: 'string', enum: ['auto', 'raw', '1h', '1d'], default: 'auto' }, max_points: { type: 'integer', minimum: 10, maximum: 5000, default: 1000 } } as const;
type Range = { from?: string; to?: string; resolution: 'auto' | 'raw' | '1h' | '1d'; max_points: number };

function window(q: Range) {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 24 * 3600_000);
  if (!(from < to)) throw new Problem('validation_failed', 'from must be before to.');
  const hours = (to.getTime() - from.getTime()) / 3600_000;
  const res = q.resolution !== 'auto' ? q.resolution : hours <= 48 ? 'raw' : hours <= 24 * 90 ? '1h' : '1d';
  // Raw points are averaged into buckets when the range holds more than max_points samples.
  const bucketS = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 1000 / q.max_points));
  return { from, to, res, bucketS };
}

const points = (rows: Record<string, unknown>[], col: string) => rows.map((r) => [Number(r.t), r[col] === null || r[col] === undefined ? null : Math.round(Number(r[col]) * 100) / 100]);

export function telemetryRoutes(db: Database) {
  return async (api: FastifyInstance) => {
    /**
     * A fresh optical reading for an ONU now (FC-P9-004 §4: the technician's
     * "read again" after cleaning a connector). It queues one optical poll of
     * the ONU's OLT; a poll already queued or running, or one that finished in
     * the last 20 seconds, is returned instead, so repeated taps never load the device.
     */
    api.post('/onus/:id/read-optical', {
      config: { permission: 'onu:read' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { wait: { type: 'integer', minimum: 0, maximum: 60, default: 0 } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const job = await db.tenant(p.tenantId, async (tx) => {
        const onu = await loadOnu(tx, p, (req.params as { id: string }).id);
        const caps = (await sql<{ c: Record<string, { support: string }> }>`SELECT capabilities AS c FROM inv.olt WHERE id = ${onu.olt_id}`.execute(tx)).rows[0]!.c;
        if (!caps['onu.optical.read'] || caps['onu.optical.read'].support === 'none') throw new Problem('capability_not_supported', 'The OLT\'s driver cannot read optical levels.', { capability: 'onu.optical.read' });
        const recent = (await sql<JobRow>`SELECT * FROM ops.job WHERE olt_id = ${onu.olt_id} AND kind = 'olt.poll_optical'
            AND (status IN ('queued', 'running') OR finished_at > now() - interval '20 seconds') ORDER BY queued_at DESC LIMIT 1`.execute(tx)).rows[0];
        return recent ?? enqueue(tx, { tenantId: p.tenantId, kind: 'olt.poll_optical', oltId: onu.olt_id, target: { type: 'olt', id: onu.olt_id }, priority: 1, maxAttempts: 1,
          requestedBy: { type: p.type, id: p.id } as { type: JobRow['requested_by_type']; id: string }, requestId: String(req.id), input: { reason: 'read-optical', onu_id: onu.id } });
      });
      return sendJob(db, p.tenantId, reply, job, (req.query as { wait: number }).wait);
    });

    api.get('/onus/:id/metrics', {
      config: { permission: 'onu:read' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, required: ['family'], properties: { family: { type: 'string', enum: ['optical', 'traffic'] }, ...RANGE } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as Range & { family: 'optical' | 'traffic' };
      const w = window(q);
      return db.tenant(p.tenantId, async (tx) => {
        const onu = await loadOnu(tx, p, (req.params as { id: string }).id);
        const id = onu.id;
        if (q.family === 'traffic') {
          const rows = (await sql<Record<string, unknown>>`SELECT (extract(epoch FROM date_bin(make_interval(secs => ${w.bucketS}), ts, ${w.from}::timestamptz)) * 1000)::bigint AS t, avg(in_bps) AS in_bps, avg(out_bps) AS out_bps
            FROM tel.onu_traffic WHERE onu_id = ${id} AND ts >= ${w.from} AND ts < ${w.to} GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
          return { resolution: 'raw', from: w.from, to: w.to, series: [{ metric: 'in_bps', unit: 'bps', aggregation: 'avg', points: points(rows, 'in_bps') }, { metric: 'out_bps', unit: 'bps', aggregation: 'avg', points: points(rows, 'out_bps') }] };
        }
        let rows: Record<string, unknown>[];
        if (w.res === 'raw') {
          rows = (await sql<Record<string, unknown>>`SELECT (extract(epoch FROM date_bin(make_interval(secs => ${w.bucketS}), ts, ${w.from}::timestamptz)) * 1000)::bigint AS t,
              avg(onu_rx_dbm) AS rx, min(onu_rx_dbm) AS rx_min, avg(onu_tx_dbm) AS tx, avg(olt_rx_dbm) AS olt_rx, avg(temperature_c) AS temp
            FROM tel.onu_optical WHERE onu_id = ${id} AND ts >= ${w.from} AND ts < ${w.to} GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
        } else {
          const table = w.res === '1h' ? sql`tel.onu_optical_1h` : sql`tel.onu_optical_1d`;
          rows = (await sql<Record<string, unknown>>`SELECT (extract(epoch FROM bucket) * 1000)::bigint AS t, onu_rx_avg AS rx, onu_rx_min AS rx_min, onu_tx_avg AS tx, olt_rx_avg AS olt_rx, temperature_avg AS temp
            FROM ${table} WHERE onu_id = ${id} AND bucket >= ${w.from} AND bucket < ${w.to} ORDER BY bucket LIMIT ${q.max_points}`.execute(tx)).rows;
        }
        const scope = { id, pon_port_id: onu.pon_port_id as string, model_id: (onu.model as { id: string } | null)?.id ?? null, olt_id: onu.olt_id, site_id: onu.site_id };
        const all = await thresholdsOf(tx);
        const low = effective(all, 'onu.rx_dbm', scope);
        const over = effective(all, 'onu.rx_overload_dbm', scope);
        const agg = 'avg';
        return {
          resolution: w.res, from: w.from, to: w.to,
          series: [
            { metric: 'onu_rx_dbm', unit: 'dBm', aggregation: agg, points: points(rows, 'rx') },
            { metric: 'onu_rx_dbm', unit: 'dBm', aggregation: 'min', points: points(rows, 'rx_min') },
            { metric: 'onu_tx_dbm', unit: 'dBm', aggregation: agg, points: points(rows, 'tx') },
            { metric: 'olt_rx_dbm', unit: 'dBm', aggregation: agg, points: points(rows, 'olt_rx') },
            { metric: 'temperature_c', unit: '°C', aggregation: agg, points: points(rows, 'temp') },
          ],
          thresholds: { onu_rx_dbm: { warning: low?.warning_value ?? null, critical: low?.critical_value ?? null }, onu_rx_overload_dbm: { warning: over?.warning_value ?? null, critical: over?.critical_value ?? null } },
        };
      });
    });

    api.get('/olts/:id/metrics', { config: { permission: 'olt:read' }, schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: RANGE } } }, async (req) => {
      const p = principalOf(req);
      const w = window(req.query as Range);
      return db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id);
        const rows = (await sql<Record<string, unknown>>`SELECT (extract(epoch FROM date_bin(make_interval(secs => ${w.bucketS}), ts, ${w.from}::timestamptz)) * 1000)::bigint AS t, avg(cpu_pct) AS cpu, avg(memory_pct) AS mem, avg(temperature_c) AS temp
          FROM tel.olt_health WHERE olt_id = ${o.id} AND component = 'chassis' AND ts >= ${w.from} AND ts < ${w.to} GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
        const pons = (await sql<Record<string, unknown>>`SELECT (extract(epoch FROM date_bin(make_interval(secs => ${w.bucketS}), ts, ${w.from}::timestamptz)) * 1000)::bigint AS t, sum(onu_online) AS online, sum(onu_total) AS total
          FROM (SELECT date_trunc('minute', ts) AS ts, pon_port_id, max(onu_online) AS onu_online, max(onu_total) AS onu_total FROM tel.pon_port_stats WHERE olt_id = ${o.id} AND ts >= ${w.from} AND ts < ${w.to} GROUP BY 1, 2) s GROUP BY 1 ORDER BY 1`.execute(tx)).rows;
        return {
          resolution: 'raw', from: w.from, to: w.to,
          series: [
            { metric: 'cpu_pct', unit: '%', aggregation: 'avg', points: points(rows, 'cpu') },
            { metric: 'memory_pct', unit: '%', aggregation: 'avg', points: points(rows, 'mem') },
            { metric: 'temperature_c', unit: '°C', aggregation: 'avg', points: points(rows, 'temp') },
            { metric: 'onus_online', unit: 'ONUs', aggregation: 'last', points: points(pons, 'online') },
            { metric: 'onus_total', unit: 'ONUs', aggregation: 'last', points: points(pons, 'total') },
          ],
        };
      });
    });

    api.get('/olts/:id/pon-ports/latest', { config: { permission: 'olt:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id);
        const data = (await sql`SELECT p.id AS pon_port_id, p.name, l.ts, l.onu_total, l.onu_online,
            (SELECT count(*)::int FROM tel.onu_latest t WHERE t.pon_port_id = p.id AND t.signal_level IN ('warning', 'critical', 'overload')) AS onus_bad_signal,
            (SELECT round(avg(t.onu_rx_dbm)::numeric, 2)::float8 FROM tel.onu_latest t WHERE t.pon_port_id = p.id) AS avg_onu_rx_dbm
          FROM inv.olt_port p LEFT JOIN tel.pon_port_latest l ON l.pon_port_id = p.id WHERE p.olt_id = ${o.id} AND p.kind = 'pon' AND p.removed_at IS NULL ORDER BY p.shelf, p.slot, p.port`.execute(tx)).rows;
        return { data };
      });
    });

    // ---- Thresholds (P4 §… "/thresholds") ----
    const T_COLS = sql`id, metric, scope_type, scope_id, direction, warning_value, critical_value, hysteresis, min_duration_s, enabled, created_at, updated_at, version`;
    const T_BODY = {
      metric: { type: 'string', enum: ['onu.rx_dbm', 'onu.rx_overload_dbm'] }, scope_type: { type: 'string', enum: ['tenant', 'site', 'olt', 'pon_port', 'onu_model', 'onu'] }, scope_id: { type: ['string', 'null'], pattern: UUID.pattern },
      direction: { type: 'string', enum: ['below', 'above'] }, warning_value: { type: ['number', 'null'], minimum: -60, maximum: 20 }, critical_value: { type: ['number', 'null'], minimum: -60, maximum: 20 },
      hysteresis: { type: 'number', minimum: 0, maximum: 10 }, enabled: { type: 'boolean' },
    } as const;
    type TIn = { metric: string; scope_type?: string; scope_id?: string | null; direction?: string; warning_value?: number | null; critical_value?: number | null; hysteresis?: number; enabled?: boolean };
    const check = (t: { metric: string; direction: string; warning_value: number | null; critical_value: number | null; scope_type: string; scope_id: string | null }) => {
      const want = t.metric === 'onu.rx_dbm' ? 'below' : 'above';
      if (t.direction !== want) throw new Problem('validation_failed', `${t.metric} thresholds are "${want}".`, { errors: [{ path: '/direction', code: 'invalid', message: want }] });
      if (t.warning_value === null && t.critical_value === null) throw new Problem('validation_failed', 'Give a warning or a critical value.');
      if (t.warning_value !== null && t.critical_value !== null && (want === 'below' ? t.critical_value > t.warning_value : t.critical_value < t.warning_value)) throw new Problem('validation_failed', 'The critical value must be beyond the warning value.');
      if ((t.scope_type === 'tenant') !== (t.scope_id === null)) throw new Problem('validation_failed', 'scope_id is required except for the tenant scope.', { errors: [{ path: '/scope_id', code: 'invalid', message: 'id for non-tenant scopes only' }] });
    };

    api.get('/thresholds', { config: { permission: 'alarm:read' } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => ({
        data: (await sql`SELECT ${T_COLS} FROM tel.threshold ORDER BY metric, scope_type, created_at`.execute(tx)).rows,
        defaults: DEFAULT_THRESHOLDS,
      }));
    });

    api.post('/thresholds', { config: { permission: 'alarm:clear' }, schema: { body: { type: 'object', additionalProperties: false, required: ['metric'], properties: T_BODY } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'alarm:clear');
      const b = req.body as TIn;
      const t = { metric: b.metric, scope_type: b.scope_type ?? 'tenant', scope_id: b.scope_id ?? null, direction: b.direction ?? (b.metric === 'onu.rx_dbm' ? 'below' : 'above'), warning_value: b.warning_value ?? null, critical_value: b.critical_value ?? null, hysteresis: b.hysteresis ?? 0.5, enabled: b.enabled ?? true };
      check(t);
      const r = await db.tenant(p.tenantId, async (tx) => {
        try {
          const row = (await sql<{ id: string }>`INSERT INTO tel.threshold (tenant_id, metric, scope_type, scope_id, direction, warning_value, critical_value, hysteresis, enabled)
            VALUES (${p.tenantId}, ${t.metric}, ${t.scope_type}, ${t.scope_id}, ${t.direction}, ${t.warning_value}, ${t.critical_value}, ${t.hysteresis}, ${t.enabled}) RETURNING ${T_COLS}`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { action: 'threshold.create', targetType: 'threshold', targetId: row.id, metadata: t });
          return row;
        } catch (e) { if (isUniqueViolation(e)) throw new Problem('conflict', 'A threshold for this metric and scope exists; change it instead.'); throw e; }
      });
      return reply.code(201).send(r);
    });

    api.patch('/thresholds/:id', { config: { permission: 'alarm:clear' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { warning_value: T_BODY.warning_value, critical_value: T_BODY.critical_value, hysteresis: T_BODY.hysteresis, enabled: T_BODY.enabled } } } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'alarm:clear');
      const b = req.body as TIn;
      return db.tenant(p.tenantId, async (tx) => {
        const cur = (await sql<{ metric: string; direction: string; warning_value: number | null; critical_value: number | null; scope_type: string; scope_id: string | null; hysteresis: number; enabled: boolean }>`SELECT * FROM tel.threshold WHERE id = ${(req.params as { id: string }).id} FOR UPDATE`.execute(tx)).rows[0];
        if (!cur) throw new Problem('not_found', 'No such threshold.');
        const t = { ...cur, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) } as typeof cur;
        check(t);
        const row = (await sql<{ id: string }>`UPDATE tel.threshold SET warning_value = ${t.warning_value}, critical_value = ${t.critical_value}, hysteresis = ${t.hysteresis}, enabled = ${t.enabled}, updated_at = now(), version = version + 1
          WHERE id = ${(req.params as { id: string }).id} RETURNING ${T_COLS}`.execute(tx)).rows[0]!;
        await auditInTx(req, tx, { action: 'threshold.update', targetType: 'threshold', targetId: row.id, metadata: b });
        return row;
      });
    });

    api.delete('/thresholds/:id', { config: { permission: 'alarm:clear' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'alarm:clear');
      await db.tenant(p.tenantId, async (tx) => {
        const r = (await sql`DELETE FROM tel.threshold WHERE id = ${(req.params as { id: string }).id} RETURNING id`.execute(tx)).rows[0];
        if (!r) throw new Problem('not_found', 'No such threshold.');
        await auditInTx(req, tx, { action: 'threshold.delete', targetType: 'threshold', targetId: (req.params as { id: string }).id, metadata: {} });
      });
      return reply.code(204).send();
    });
  };
}
