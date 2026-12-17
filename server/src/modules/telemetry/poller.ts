/**
 * Telemetry (FR-TEL-001…008): scheduled ONU status and optical polls through
 * the OLT's driver. Status changes update the inventory (setOnuOperState),
 * raise or clear ONU alarms and feed PON correlation; optical levels are
 * stored as time series, judged against thresholds and alarmed on.
 */
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, JobOutcome, type JobContext } from '../../platform/jobs.ts';
import { emit } from '../../platform/outbox.ts';
import { connect, connectionError } from '../drivers/runtime.ts';
import { driverProblem, oltTarget, setReachability, type ServiceDeps } from '../drivers/service.ts';
import { DriverError, type OnuStatusSample, type OpticalSample } from '../drivers/sdk.ts';
import { setOnuOperState, type OperState } from '../inventory/index.ts';
import { clear, correlatePon, keyOf, oltOutage, openAlarms, raise } from '../faults/engine.ts';

type OnuRow = { id: string; tenant_id: string; pon_port_id: string; key: string; oper_state: OperState; admin_state: string; serial_number: string | null; model_id: string | null; site_id: string | null; name: string };

async function onusOf(tx: Tx, oltId: string): Promise<Map<string, OnuRow>> {
  const rows = (await sql<OnuRow>`SELECT u.id, u.tenant_id, u.pon_port_id, p.shelf || '/' || p.slot || '/' || p.port || ':' || u.onu_index AS key, u.oper_state, u.admin_state,
      u.serial_number, u.model_id, o.site_id, coalesce(u.external_ref, u.serial_number, u.id::text) AS name
    FROM inv.onu u JOIN inv.olt_port p ON p.id = u.pon_port_id JOIN inv.olt o ON o.id = u.olt_id
    WHERE u.olt_id = ${oltId} AND u.deleted_at IS NULL AND u.provisioning_status IN ('provisioned', 'drift', 'failed')`.execute(tx)).rows;
  return new Map(rows.map((r) => [r.key, r]));
}
const keyOfTarget = (t: { pon: { frame: number; slot: number; port: number }; onu_id: number }) => `${t.pon.frame}/${t.pon.slot}/${t.pon.port}:${t.onu_id}`;

/** ONU state → alarm (SRS Appendix A). Online and disabled ONUs have none. */
const DOWN_ALARM: Partial<Record<OperState, { type: string; severity: 'major' | 'minor' | 'warning'; text: string }>> = {
  los: { type: 'onu.los', severity: 'major', text: 'loss of signal (fibre)' },
  dying_gasp: { type: 'onu.dying_gasp', severity: 'warning', text: 'dying gasp (power lost at the customer)' },
  power_off: { type: 'onu.dying_gasp', severity: 'warning', text: 'powered off' },
  offline: { type: 'onu.status.offline', severity: 'minor', text: 'offline' },
};

async function session(deps: ServiceDeps, ctx: JobContext) {
  const { olt, target } = await ctx.tx((tx) => oltTarget(tx, deps.master, ctx.job.olt_id!, ctx.job.id));
  const conn = await connect(deps, { ...target, auditReads: false }, ctx.signal);
  return { olt, conn };
}

/** The OLT did not answer: unreachable, an alarm and an OLT-outage incident. */
async function unreachable(ctx: JobContext, olt: { id: string; tenant_id: string; name: string; reachability: string }, err: DriverError) {
  const hard = err.code === 'device_unreachable' || err.code === 'timeout' || err.code === 'auth_failed';
  if (hard) {
    await ctx.tx(async (tx) => {
      await setReachability(tx, olt, 'unreachable', err.message);
      await raise(tx, { tenantId: olt.tenant_id, objectType: 'olt', objectId: olt.id, oltId: olt.id, type: 'olt.unreachable', family: 'olt.down', severity: 'critical', source: 'poll',
        summary: `OLT ${olt.name} is not answering (${err.code})`, details: { reason: err.message, ...(err.detail?.reason ? { cause: err.detail.reason } : {}) } });
      await oltOutage(tx, olt, true, err.code);
    });
  }
  return new JobOutcome('failed', { reachable: false }, driverProblem(err) as Problem);
}

async function reachable(tx: Tx, olt: { id: string; tenant_id: string; name: string; reachability: string }) {
  await setReachability(tx, olt, 'reachable');
  if (await clear(tx, { tenantId: olt.tenant_id, objectType: 'olt', objectId: olt.id, oltId: olt.id, family: 'olt.down', type: 'olt.reachable', source: 'poll' })) await oltOutage(tx, olt, false);
}

export async function pollStatus(deps: ServiceDeps, ctx: JobContext) {
  const { olt, conn } = await session(deps, ctx);
  try {
    if (!conn.session) return await unreachable(ctx, olt, connectionError(conn));
    const tel = conn.session.telemetry;
    if (!tel?.readOnuStatus) throw new Problem('capability_not_supported', 'The OLT\'s driver cannot read ONU status.', { capability: 'onu.status.read' });
    const samples: OnuStatusSample[] = [];
    try { for await (const s of tel.readOnuStatus()) samples.push(s); } catch (e) { throw e instanceof DriverError ? driverProblem(e) : e; }
    const at = new Date();
    return await ctx.tx(async (tx) => {
      await reachable(tx, olt);
      const onus = await onusOf(tx, olt.id);
      const alarms = await openAlarms(tx, olt.id);
      const touched = new Set<string>();
      const ports = new Map<string, { total: number; online: number }>();
      let changed = 0; let raised = 0; let cleared = 0;
      for (const s of samples) {
        const onu = onus.get(keyOfTarget(s.target));
        if (!onu) continue; // not managed (yet): discovery and import handle it
        const st = ports.get(onu.pon_port_id) ?? { total: 0, online: 0 };
        st.total++; if (s.state === 'online') st.online++;
        ports.set(onu.pon_port_id, st);
        const state = s.state as OperState;
        const obj = { tenantId: onu.tenant_id, objectType: 'onu' as const, objectId: onu.id, oltId: olt.id, ponPortId: onu.pon_port_id, onuId: onu.id };
        const hasAlarm = alarms.has(keyOf('onu.down', obj));
        if (state !== onu.oper_state) {
          if (await setOnuOperState(tx, { onuId: onu.id, state, cause: s.last_down_cause ?? (state === 'online' ? null : state), source: 'poll', at })) {
            changed++; touched.add(onu.pon_port_id);
            if (state === 'online' || onu.oper_state === 'online') await emit(tx, { tenantId: onu.tenant_id, type: state === 'online' ? 'onu.online' : 'onu.offline', subjectType: 'onu', subjectId: onu.id, data: { onu_id: onu.id, olt_id: olt.id, pon_port_id: onu.pon_port_id, serial_number: onu.serial_number, state, cause: s.last_down_cause ?? null, at: at.toISOString() } });
          }
        }
        const down = DOWN_ALARM[state];
        if (down && onu.admin_state === 'enabled' && (state !== onu.oper_state || !hasAlarm)) {
          await raise(tx, { ...obj, type: down.type, family: 'onu.down', severity: down.severity, source: 'poll', summary: `ONU ${onu.name}: ${down.text}`, details: { state, ...(s.last_down_cause ? { cause: s.last_down_cause } : {}) }, at });
          raised++; touched.add(onu.pon_port_id);
        } else if ((!down || onu.admin_state !== 'enabled') && hasAlarm) {
          await clear(tx, { ...obj, family: 'onu.down', type: state === 'online' ? 'onu.status.online' : `onu.${state}`, source: 'poll', at });
          cleared++; touched.add(onu.pon_port_id);
        }
      }
      if (ports.size) {
        // One statement per table for all PON ports (set-based: a statement per port costs a round trip each).
        const rows = JSON.stringify([...ports].map(([pon_port_id, st]) => ({ pon_port_id, onu_total: st.total, onu_online: st.online })));
        const ROWS = sql`jsonb_to_recordset(${rows}::jsonb) AS r(pon_port_id uuid, onu_total int, onu_online int)`;
        await sql`INSERT INTO tel.pon_port_latest (pon_port_id, tenant_id, olt_id, ts, onu_total, onu_online) SELECT r.pon_port_id, ${olt.tenant_id}, ${olt.id}, ${at}, r.onu_total, r.onu_online FROM ${ROWS}
          ON CONFLICT (pon_port_id) DO UPDATE SET ts = excluded.ts, onu_total = excluded.onu_total, onu_online = excluded.onu_online`.execute(tx);
        await sql`INSERT INTO tel.pon_port_stats (ts, tenant_id, olt_id, pon_port_id, onu_total, onu_online) SELECT ${at}, ${olt.tenant_id}, ${olt.id}, r.pon_port_id, r.onu_total, r.onu_online FROM ${ROWS} ON CONFLICT DO NOTHING`.execute(tx);
      }
      // Ports with an open incident are re-evaluated too, so recoveries resolve it.
      for (const r of (await sql<{ pon_port_id: string }>`SELECT DISTINCT pon_port_id FROM flt.incident WHERE olt_id = ${olt.id} AND location_type = 'pon_port' AND status IN ('open', 'acknowledged')`.execute(tx)).rows) touched.add(r.pon_port_id);
      const incidents: string[] = [];
      for (const p of touched) { const i = await correlatePon(tx, olt.tenant_id, p); if (i) incidents.push(i.id); }
      return { reachable: true, onus_seen: samples.length, onus_managed: onus.size, changed, alarms_raised: raised, alarms_cleared: cleared, incidents };
    });
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// Optical levels and thresholds
// ---------------------------------------------------------------------------

export type Level = 'ok' | 'warning' | 'critical' | 'overload' | 'unknown';
interface Threshold { metric: string; scope_type: string; scope_id: string | null; direction: 'below' | 'above'; warning_value: number | null; critical_value: number | null; hysteresis: number }
/** Built-in defaults (GPON class B+/C+ practice): below −25 dBm is low, below −27 critical, above −8 overload. */
export const DEFAULT_THRESHOLDS: Threshold[] = [
  { metric: 'onu.rx_dbm', scope_type: 'tenant', scope_id: null, direction: 'below', warning_value: -25, critical_value: -27, hysteresis: 0.5 },
  { metric: 'onu.rx_overload_dbm', scope_type: 'tenant', scope_id: null, direction: 'above', warning_value: -8, critical_value: null, hysteresis: 0.5 },
];
const SPECIFICITY = ['onu', 'pon_port', 'onu_model', 'olt', 'site', 'tenant'];

export async function thresholdsOf(tx: Tx): Promise<Threshold[]> {
  return (await sql<Threshold>`SELECT metric, scope_type, scope_id, direction, warning_value, critical_value, hysteresis FROM tel.threshold WHERE enabled`.execute(tx)).rows;
}

/** The most specific threshold of a metric for an ONU: ONU, PON port, model, OLT, site, then tenant, then built-in. */
export function effective(all: readonly Threshold[], metric: string, o: { id: string; pon_port_id: string; model_id: string | null; olt_id: string; site_id: string | null }): Threshold | undefined {
  const ids: Record<string, string | null> = { onu: o.id, pon_port: o.pon_port_id, onu_model: o.model_id, olt: o.olt_id, site: o.site_id, tenant: null };
  for (const scope of SPECIFICITY) {
    const t = all.find((x) => x.metric === metric && x.scope_type === scope && x.scope_id === ids[scope]);
    if (t) return t;
  }
  return DEFAULT_THRESHOLDS.find((t) => t.metric === metric);
}

/** Signal level of an ONU Rx value; a current alarm level holds until the value is back past the threshold by the hysteresis. */
export function levelOf(rx: number | null, low: Threshold | undefined, over: Threshold | undefined, current: Level = 'ok'): Level {
  if (rx === null) return 'unknown';
  const h = (t: Threshold | undefined) => t?.hysteresis ?? 0;
  if (over?.warning_value != null && rx > over.warning_value - (current === 'overload' ? h(over) : 0)) return 'overload';
  if (low?.critical_value != null && rx < low.critical_value + (current === 'critical' ? h(low) : 0)) return 'critical';
  if (low?.warning_value != null && rx < low.warning_value + (current === 'critical' || current === 'warning' ? h(low) : 0)) return 'warning';
  return 'ok';
}

const SIGNAL_ALARM: Record<'warning' | 'critical' | 'overload', { type: string; severity: 'warning' | 'major' | 'minor'; event: string }> = {
  warning: { type: 'onu.signal.low', severity: 'warning', event: 'onu.signal.warning' },
  critical: { type: 'onu.signal.critical', severity: 'major', event: 'onu.signal.critical' },
  overload: { type: 'onu.signal.overload', severity: 'minor', event: 'onu.signal.overload' },
};

export async function pollOptical(deps: ServiceDeps, ctx: JobContext) {
  const { olt, conn } = await session(deps, ctx);
  try {
    if (!conn.session) return await unreachable(ctx, olt, connectionError(conn));
    const tel = conn.session.telemetry;
    if (!tel?.readOptical) throw new Problem('capability_not_supported', 'The OLT\'s driver cannot read optical levels.', { capability: 'onu.optical.read' });
    const samples: OpticalSample[] = [];
    try { for await (const s of tel.readOptical()) samples.push(s); } catch (e) { throw e instanceof DriverError ? driverProblem(e) : e; }
    const health = tel.readOltHealth ? await tel.readOltHealth().catch(() => null) : null;
    const at = new Date();
    return await ctx.tx(async (tx) => {
      await reachable(tx, olt);
      const onus = await onusOf(tx, olt.id);
      const all = await thresholdsOf(tx);
      const prev = new Map((await sql<{ onu_id: string; signal_level: Level | null }>`SELECT onu_id, signal_level FROM tel.onu_latest WHERE olt_id = ${olt.id}`.execute(tx)).rows.map((r) => [r.onu_id, r.signal_level ?? 'unknown']));
      const alarms = await openAlarms(tx, olt.id);
      const levels: Record<Level, number> = { ok: 0, warning: 0, critical: 0, overload: 0, unknown: 0 };
      const readings = new Map<string, Record<string, unknown>>(); // one per ONU, written in two statements after the loop
      for (const s of samples) {
        const onu = onus.get(keyOfTarget(s.target));
        if (!onu) continue;
        const scope = { id: onu.id, pon_port_id: onu.pon_port_id, model_id: onu.model_id, olt_id: olt.id, site_id: onu.site_id };
        const before = prev.get(onu.id) ?? 'unknown';
        const rx = s.onu_rx_dbm;
        // An ONU without a reading (offline) keeps its last level; its state alarm covers it.
        const level = rx === null ? before : levelOf(rx, effective(all, 'onu.rx_dbm', scope), effective(all, 'onu.rx_overload_dbm', scope), before);
        levels[level]++;
        if (rx !== null) readings.set(onu.id, { onu_id: onu.id, pon_port_id: onu.pon_port_id, onu_rx_dbm: rx, onu_tx_dbm: s.onu_tx_dbm ?? null, olt_rx_dbm: s.olt_rx_dbm ?? null,
          temperature_c: s.temperature_c ?? null, voltage_v: s.voltage_v ?? null, bias_ma: s.bias_ma ?? null, distance_m: s.distance_m ?? null, signal_level: level });
        const obj = { tenantId: onu.tenant_id, objectType: 'onu' as const, objectId: onu.id, oltId: olt.id, ponPortId: onu.pon_port_id, onuId: onu.id };
        const open = alarms.get(keyOf('onu.signal', obj));
        if (level === 'warning' || level === 'critical' || level === 'overload') {
          const a = SIGNAL_ALARM[level];
          if (!open || open.type !== a.type) {
            await raise(tx, { ...obj, type: a.type, family: 'onu.signal', severity: a.severity, source: 'threshold', summary: `ONU ${onu.name}: receive level ${rx} dBm (${level})`, details: { onu_rx_dbm: rx, level }, at });
            await emit(tx, { tenantId: onu.tenant_id, type: a.event, subjectType: 'onu', subjectId: onu.id, data: { onu_id: onu.id, olt_id: olt.id, serial_number: onu.serial_number, onu_rx_dbm: rx, level, previous: before } });
          }
        } else if (level === 'ok' && open) {
          await clear(tx, { ...obj, family: 'onu.signal', type: 'onu.signal.ok', source: 'threshold', at });
        }
      }
      if (readings.size) {
        // Set-based: a statement per ONU costs a round trip each, which dominates a poll under load.
        const ROWS = sql`jsonb_to_recordset(${JSON.stringify([...readings.values()])}::jsonb) AS r(onu_id uuid, pon_port_id uuid, onu_rx_dbm float8, onu_tx_dbm float8, olt_rx_dbm float8,
          temperature_c float8, voltage_v float8, bias_ma float8, distance_m numeric, signal_level text)`;
        await sql`INSERT INTO tel.onu_optical (ts, tenant_id, olt_id, pon_port_id, onu_id, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm, temperature_c, voltage_v, bias_ma)
          SELECT ${at}, ${olt.tenant_id}, ${olt.id}, r.pon_port_id, r.onu_id, r.onu_rx_dbm, r.onu_tx_dbm, r.olt_rx_dbm, r.temperature_c, r.voltage_v, r.bias_ma FROM ${ROWS}
          ON CONFLICT DO NOTHING`.execute(tx);
        await sql`INSERT INTO tel.onu_latest (onu_id, tenant_id, olt_id, pon_port_id, optical_ts, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm, temperature_c, voltage_v, bias_ma, distance_m, signal_level)
          SELECT r.onu_id, ${olt.tenant_id}, ${olt.id}, r.pon_port_id, ${at}, r.onu_rx_dbm, r.onu_tx_dbm, r.olt_rx_dbm, r.temperature_c, r.voltage_v, r.bias_ma, round(r.distance_m)::int, r.signal_level FROM ${ROWS}
          ON CONFLICT (onu_id) DO UPDATE SET olt_id = excluded.olt_id, pon_port_id = excluded.pon_port_id, optical_ts = excluded.optical_ts, onu_rx_dbm = excluded.onu_rx_dbm,
            onu_tx_dbm = excluded.onu_tx_dbm, olt_rx_dbm = excluded.olt_rx_dbm, temperature_c = excluded.temperature_c, voltage_v = excluded.voltage_v, bias_ma = excluded.bias_ma,
            distance_m = coalesce(excluded.distance_m, tel.onu_latest.distance_m), signal_level = excluded.signal_level`.execute(tx);
      }
      if (health && (health.cpu_percent !== undefined || health.memory_percent !== undefined || health.temperature_c !== undefined || health.uptime_s !== undefined)) {
        await sql`INSERT INTO tel.olt_latest (olt_id, tenant_id, ts, cpu_pct, memory_pct, temperature_c, uptime_s) VALUES (${olt.id}, ${olt.tenant_id}, ${at}, ${health.cpu_percent ?? null}, ${health.memory_percent ?? null}, ${health.temperature_c ?? null}, ${health.uptime_s ?? null})
          ON CONFLICT (olt_id) DO UPDATE SET ts = excluded.ts, cpu_pct = excluded.cpu_pct, memory_pct = excluded.memory_pct, temperature_c = excluded.temperature_c, uptime_s = excluded.uptime_s`.execute(tx);
        if (health.cpu_percent !== undefined || health.memory_percent !== undefined || health.temperature_c !== undefined) await sql`INSERT INTO tel.olt_health (ts, tenant_id, olt_id, cpu_pct, memory_pct, temperature_c) VALUES (${at}, ${olt.tenant_id}, ${olt.id}, ${health.cpu_percent ?? null}, ${health.memory_percent ?? null}, ${health.temperature_c ?? null}) ON CONFLICT DO NOTHING`.execute(tx);
      }
      return { reachable: true, samples: samples.length, stored: readings.size, levels };
    });
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// Scheduling and roll-ups
// ---------------------------------------------------------------------------

/** Queues due polls: status every `status_interval_s` (default 120 s), optical every `optical_interval_s` (default 900 s). */
export async function schedulePolls(db: Database): Promise<number> {
  return db.system(async (tx) => {
    const due = (await sql<{ id: string; tenant_id: string; kind: string }>`
      WITH k(kind, cap, setting, def, floor) AS (VALUES ('olt.poll_status', 'onu.status.read', 'status_interval_s', 120, 30), ('olt.poll_optical', 'onu.optical.read', 'optical_interval_s', 900, 60))
      SELECT o.id, o.tenant_id, k.kind FROM inv.olt o CROSS JOIN k
       WHERE o.deleted_at IS NULL AND o.lifecycle IN ('staging', 'active', 'maintenance')
         AND coalesce(o.capabilities->k.cap->>'support', 'none') <> 'none'
         AND NOT EXISTS (SELECT 1 FROM ops.job j WHERE j.olt_id = o.id AND j.kind = k.kind
               AND (j.status IN ('queued', 'running') OR j.queued_at > now() - make_interval(secs => greatest(k.floor, coalesce((o.driver_settings->>k.setting)::int, k.def)))))
       LIMIT 1000`.execute(tx)).rows;
    for (const d of due) await enqueue(tx, { tenantId: d.tenant_id, kind: d.kind, oltId: d.id, target: { type: 'olt', id: d.id }, priority: 8, maxAttempts: 1, requestedBy: { type: 'system' }, input: { scheduled: true } });
    return due.length;
  });
}

/** Hourly and daily optical roll-ups and PON hourly stats for the previous and current buckets (idempotent). */
export async function rollUp(db: Database): Promise<void> {
  await db.system(async (tx) => {
    for (const h of [1, 0]) await sql`SELECT tel.rollup_onu_optical_1h(now() - make_interval(hours => ${h}))`.execute(tx);
    await sql`INSERT INTO tel.pon_port_stats_1h (bucket, tenant_id, olt_id, pon_port_id, samples, onu_online_min, onu_total_max)
      SELECT date_trunc('hour', ts, 'UTC'), tenant_id, (array_agg(olt_id))[1], pon_port_id, count(*), min(onu_online), max(onu_total)
        FROM tel.pon_port_stats WHERE ts >= date_trunc('hour', now() - interval '1 hour', 'UTC') GROUP BY 1, tenant_id, pon_port_id
      ON CONFLICT (pon_port_id, bucket) DO UPDATE SET samples = excluded.samples, onu_online_min = excluded.onu_online_min, onu_total_max = excluded.onu_total_max`.execute(tx);
    await sql`INSERT INTO tel.onu_optical_1d (bucket, tenant_id, olt_id, pon_port_id, onu_id, samples, onu_rx_min, onu_rx_avg, onu_rx_max, onu_rx_last, onu_tx_avg, olt_rx_min, olt_rx_avg, olt_rx_max, temperature_avg, temperature_max)
      SELECT date_trunc('day', bucket, 'UTC'), tenant_id, (array_agg(olt_id ORDER BY bucket DESC))[1], (array_agg(pon_port_id ORDER BY bucket DESC))[1], onu_id, sum(samples),
             min(onu_rx_min), sum(onu_rx_avg * samples) / nullif(sum(samples), 0), max(onu_rx_max), (array_agg(onu_rx_last ORDER BY bucket DESC))[1], avg(onu_tx_avg),
             min(olt_rx_min), avg(olt_rx_avg), max(olt_rx_max), avg(temperature_avg), max(temperature_max)
        FROM tel.onu_optical_1h WHERE bucket >= date_trunc('day', now() - interval '1 day', 'UTC') GROUP BY 1, tenant_id, onu_id
      ON CONFLICT (onu_id, bucket) DO UPDATE SET samples = excluded.samples, onu_rx_min = excluded.onu_rx_min, onu_rx_avg = excluded.onu_rx_avg, onu_rx_max = excluded.onu_rx_max,
        onu_rx_last = excluded.onu_rx_last, onu_tx_avg = excluded.onu_tx_avg, olt_rx_min = excluded.olt_rx_min, olt_rx_avg = excluded.olt_rx_avg, olt_rx_max = excluded.olt_rx_max,
        temperature_avg = excluded.temperature_avg, temperature_max = excluded.temperature_max`.execute(tx);
  });
}
