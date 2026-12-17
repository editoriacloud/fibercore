/**
 * Fault engine (FR-FLT-001…010): every observation becomes an event
 * (flt.event); events raise, update or clear alarms deduplicated by
 * "<family>:<object type>:<object id>"; many ONUs failing together on one
 * PON become one incident, and an unreachable OLT becomes an OLT outage.
 * Maintenance windows suppress (but still record) what happens inside them.
 */
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';
import { emit } from '../../platform/outbox.ts';

export type Severity = 'critical' | 'major' | 'minor' | 'warning' | 'info';
export type ObjectType = 'onu' | 'pon_port' | 'olt' | 'board' | 'uplink' | 'collector';
type Source = 'trap' | 'syslog' | 'poll' | 'threshold' | 'driver' | 'engine' | 'collector' | 'api';

export interface FaultObject { tenantId: string; objectType: ObjectType; objectId: string; oltId?: string | null; ponPortId?: string | null; onuId?: string | null }
export interface RaiseInput extends FaultObject {
  /** Alarm type, e.g. onu.los (SRS Appendix A). */
  type: string;
  /** Dedup family: types that replace each other on one object (onu.los → onu.dying_gasp) share it. */
  family: string;
  severity: Severity; source: Source; summary: string; details?: Record<string, unknown>; raw?: unknown; at?: Date;
}

const dedupOf = (family: string, o: FaultObject) => `${family}:${o.objectType}:${o.objectId}`;

/** Records an event without an alarm (traps, informational changes). */
export async function recordEvent(tx: Tx, e: FaultObject & { type: string; severity: Severity | 'cleared'; source: Source; family?: string; attributes?: Record<string, unknown>; raw?: unknown; alarmId?: string | null; at?: Date }) {
  await sql`INSERT INTO flt.event (tenant_id, device_ts, type, severity, source, olt_id, pon_port_id, onu_id, object_type, object_id, dedup_key, attributes, raw, alarm_id)
    VALUES (${e.tenantId}, ${e.at ?? null}, ${e.type}, ${e.severity}, ${e.source}, ${e.oltId ?? null}, ${e.ponPortId ?? null}, ${e.onuId ?? null}, ${e.objectType}, ${e.objectId},
            ${dedupOf(e.family ?? e.type, e)}, ${JSON.stringify(e.attributes ?? {})}::jsonb, ${e.raw === undefined ? null : JSON.stringify(e.raw).slice(0, 4000)}::jsonb, ${e.alarmId ?? null})`.execute(tx);
}

/** Why an object's alarms are suppressed right now, if they are: a maintenance window over its OLT, PON port or site. */
export async function maintenanceOf(tx: Tx, o: FaultObject): Promise<string | null> {
  if (!o.oltId && !o.ponPortId) return null;
  const r = (await sql<{ id: string }>`SELECT w.id FROM flt.maintenance_window w
     WHERE now() >= w.starts_at AND now() < w.ends_at
       AND ((w.scope_type = 'olt' AND ${o.oltId ?? null}::uuid = ANY(w.scope_ids))
         OR (w.scope_type = 'pon_port' AND ${o.ponPortId ?? null}::uuid = ANY(w.scope_ids))
         OR (w.scope_type = 'site' AND (SELECT site_id FROM inv.olt WHERE id = ${o.oltId ?? null}::uuid) = ANY(w.scope_ids)))
     LIMIT 1`.execute(tx)).rows[0];
  return r?.id ?? null;
}

const alarmData = (a: { id: string; type: string; severity: string; status: string; object_type: string; object_id: string | null; olt_id: string | null; onu_id: string | null; summary: string; suppressed: boolean; incident_id: string | null }) =>
  ({ alarm_id: a.id, type: a.type, severity: a.severity, status: a.status, object: { type: a.object_type, id: a.object_id }, olt_id: a.olt_id, onu_id: a.onu_id, summary: a.summary, suppressed: a.suppressed, incident_id: a.incident_id });

type AlarmRow = Parameters<typeof alarmData>[0] & { tenant_id: string };

/**
 * Raises an alarm, or updates the open one of the same family on the same
 * object (type, severity, count). Returns the alarm and whether it is new.
 */
export async function raise(tx: Tx, e: RaiseInput): Promise<{ alarm: AlarmRow; created: boolean }> {
  const dedup = dedupOf(e.family, e);
  const at = e.at ?? new Date();
  const open = (await sql<AlarmRow>`SELECT * FROM flt.alarm WHERE tenant_id = ${e.tenantId} AND dedup_key = ${dedup} AND status IN ('active', 'acknowledged') FOR UPDATE`.execute(tx)).rows[0];
  let alarm: AlarmRow;
  let created = false;
  if (open) {
    alarm = (await sql<AlarmRow>`UPDATE flt.alarm SET type = ${e.type}, severity = ${e.severity}, summary = ${e.summary}, details = details || ${JSON.stringify(e.details ?? {})}::jsonb,
        occurrence_count = occurrence_count + 1, last_seen_at = ${at}, updated_at = now(), version = version + 1 WHERE id = ${open.id} RETURNING *`.execute(tx)).rows[0]!;
    if (open.type !== e.type || open.severity !== e.severity) await emit(tx, { tenantId: e.tenantId, type: 'alarm.updated', subjectType: 'alarm', subjectId: alarm.id, data: alarmData(alarm) });
  } else {
    const mw = await maintenanceOf(tx, e);
    alarm = (await sql<AlarmRow>`INSERT INTO flt.alarm (tenant_id, type, severity, object_type, object_id, olt_id, pon_port_id, onu_id, dedup_key, summary, details, first_seen_at, last_seen_at, suppressed, suppressed_reason)
        VALUES (${e.tenantId}, ${e.type}, ${e.severity}, ${e.objectType}, ${e.objectId}, ${e.oltId ?? null}, ${e.ponPortId ?? null}, ${e.onuId ?? null}, ${dedup}, ${e.summary},
                ${JSON.stringify({ ...(e.details ?? {}), ...(mw ? { maintenance_window_id: mw } : {}) })}::jsonb, ${at}, ${at}, ${mw !== null}, ${mw ? 'maintenance' : null}) RETURNING *`.execute(tx)).rows[0]!;
    await sql`INSERT INTO flt.alarm_transition (tenant_id, alarm_id, from_status, to_status, actor_type) VALUES (${e.tenantId}, ${alarm.id}, NULL, 'active', 'system')`.execute(tx);
    await emit(tx, { tenantId: e.tenantId, type: 'alarm.created', subjectType: 'alarm', subjectId: alarm.id, data: alarmData(alarm) });
    created = true;
  }
  await recordEvent(tx, { ...e, attributes: e.details ?? {}, alarmId: alarm.id, at });
  return { alarm, created };
}

/** Clears the open alarm of a family on an object (if any). */
export async function clear(tx: Tx, o: FaultObject & { family: string; type: string; source: Source; by?: { type: 'auto' | 'user' | 'api' | 'system'; id?: string | null; note?: string | null }; at?: Date }): Promise<AlarmRow | null> {
  const open = (await sql<AlarmRow>`SELECT * FROM flt.alarm WHERE tenant_id = ${o.tenantId} AND dedup_key = ${dedupOf(o.family, o)} AND status IN ('active', 'acknowledged') FOR UPDATE`.execute(tx)).rows[0];
  await recordEvent(tx, { ...o, severity: 'cleared', ...(open ? { alarmId: open.id } : {}), ...(o.at ? { at: o.at } : {}) });
  if (!open) return null;
  return clearAlarm(tx, open, o.by ?? { type: 'auto' });
}

export async function clearAlarm(tx: Tx, open: AlarmRow, by: { type: 'auto' | 'user' | 'api' | 'system'; id?: string | null; note?: string | null }): Promise<AlarmRow> {
  const a = (await sql<AlarmRow>`UPDATE flt.alarm SET status = 'cleared', cleared_at = now(), cleared_by_type = ${by.type}, cleared_by_id = ${by.id ?? null}, updated_at = now(), version = version + 1
      WHERE id = ${open.id} RETURNING *`.execute(tx)).rows[0]!;
  await sql`INSERT INTO flt.alarm_transition (tenant_id, alarm_id, from_status, to_status, actor_type, actor_id, note) VALUES (${a.tenant_id}, ${a.id}, ${open.status}, 'cleared', ${by.type === 'auto' ? 'system' : by.type}, ${by.id ?? null}, ${by.note ?? null})`.execute(tx);
  await emit(tx, { tenantId: a.tenant_id, type: 'alarm.cleared', subjectType: 'alarm', subjectId: a.id, data: alarmData(a) });
  return a;
}

/** Open alarm families per object for one OLT: "family:onu:id" → severity. */
export async function openAlarms(tx: Tx, oltId: string): Promise<Map<string, { id: string; severity: string; type: string }>> {
  const rows = (await sql<{ dedup_key: string; id: string; severity: string; type: string }>`SELECT dedup_key, id, severity, type FROM flt.alarm WHERE olt_id = ${oltId} AND status IN ('active', 'acknowledged')`.execute(tx)).rows;
  return new Map(rows.map((r) => [r.dedup_key, r]));
}
export const keyOf = dedupOf;

// ---------------------------------------------------------------------------
// Correlation (FR-FLT-005…007)
// ---------------------------------------------------------------------------

export interface MassRule { min_onus: number; min_ratio: number }
const DEFAULT_RULE: MassRule = { min_onus: 4, min_ratio: 0.5 };

async function massRule(tx: Tx): Promise<MassRule> {
  const r = (await sql<{ params: Partial<MassRule>; enabled: boolean }>`SELECT params, enabled FROM flt.correlation_rule WHERE key = 'pon.mass_outage' ORDER BY tenant_id NULLS LAST LIMIT 1`.execute(tx)).rows[0];
  if (r && !r.enabled) return { min_onus: Number.MAX_SAFE_INTEGER, min_ratio: 2 };
  return { ...DEFAULT_RULE, ...(r?.params ?? {}) };
}

type IncidentRow = { id: string; ref_no: string; tenant_id: string; kind: string; status: string; severity: string; title: string; olt_id: string | null; pon_port_id: string | null; affected_onu_count: number; recovered_onu_count: number; in_maintenance: boolean };
const incidentData = (i: IncidentRow) => ({ incident_id: i.id, ref: `INC-${i.ref_no}`, kind: i.kind, status: i.status, severity: i.severity, title: i.title, olt_id: i.olt_id, pon_port_id: i.pon_port_id, affected_onu_count: i.affected_onu_count, recovered_onu_count: i.recovered_onu_count });
const DOWN = ['los', 'dying_gasp', 'power_off', 'offline'];

/**
 * Re-evaluates one PON port: opens a PON incident when enough of its ONUs are
 * down at once, adds and recovers ONUs while it is open, and resolves it
 * when every affected ONU is back. ONU alarms inside are linked and suppressed.
 */
export async function correlatePon(tx: Tx, tenantId: string, ponPortId: string): Promise<IncidentRow | null> {
  const inc = await correlatePonLevel(tx, tenantId, ponPortId);
  await correlateSplitters(tx, tenantId, ponPortId, !inc || inc.status === 'resolved');
  return inc;
}

/**
 * Splitter-level localisation (FR-FLT-006, FC-P8-008): where the PON tree is
 * documented, ONUs that go down together behind one splitter, while the rest
 * of the PON stays up, open an incident located at that splitter. The
 * highest splitter whose subtree qualifies wins; a PON-wide incident takes
 * precedence and no new splitter incident opens while it is open.
 */
export async function correlateSplitters(tx: Tx, tenantId: string, ponPortId: string, allowNew: boolean): Promise<void> {
  const rows = (await sql<{ node_id: string; depth: number; code: string; ratio_out: number; ancestors: string[]; onu_id: string; oper_state: string; changed: Date | null }>`
    SELECT t.id AS node_id, t.depth, s.code, s.ratio_out, (SELECT array_agg(a.ancestor_id) FROM odn.tree_closure a WHERE a.descendant_id = t.id AND a.depth > 0) AS ancestors,
           u.id AS onu_id, u.oper_state, u.oper_state_changed_at AS changed
      FROM odn.tree_node t JOIN odn.splitter s ON s.id = t.splitter_id
      JOIN odn.tree_closure c ON c.ancestor_id = t.id JOIN odn.tree_node d ON d.id = c.descendant_id AND d.kind = 'onu'
      JOIN inv.onu u ON u.id = d.onu_id AND u.deleted_at IS NULL AND u.provisioning_status = 'provisioned' AND u.admin_state = 'enabled'
     WHERE t.root_pon_port_id = ${ponPortId} AND t.kind = 'splitter'`.execute(tx)).rows;
  const open = (await sql<IncidentRow & { location_id: string }>`SELECT * FROM flt.incident WHERE pon_port_id = ${ponPortId} AND location_type = 'tree_node' AND status IN ('open', 'acknowledged') FOR UPDATE`.execute(tx)).rows;
  if (!rows.length && !open.length) return;
  const rule = await massRule(tx);
  const minOnus = Math.max(2, Math.ceil(rule.min_onus / 2)), minRatio = Math.max(0.75, rule.min_ratio);
  type Sub = { node_id: string; depth: number; code: string; ancestors: string[]; watched: typeof rows; down: typeof rows };
  const subs = new Map<string, Sub>();
  for (const r of rows) {
    const s = subs.get(r.node_id) ?? { node_id: r.node_id, depth: r.depth, code: r.code, ancestors: r.ancestors ?? [], watched: [], down: [] };
    s.watched.push(r);
    if (DOWN.includes(r.oper_state)) s.down.push(r);
    subs.set(r.node_id, s);
  }
  const qualifying = new Set<string>();
  for (const s of [...subs.values()].sort((a, b) => a.depth - b.depth)) {
    if (s.ancestors.some((a) => qualifying.has(a))) continue;
    if (s.down.length >= minOnus && s.down.length / s.watched.length >= minRatio) qualifying.add(s.node_id);
  }
  const port = (await sql<{ name: string; olt_id: string; olt_name: string }>`SELECT p.name, p.olt_id, o.name AS olt_name FROM inv.olt_port p JOIN inv.olt o ON o.id = p.olt_id WHERE p.id = ${ponPortId}`.execute(tx)).rows[0];
  if (!port) return;
  const handled = new Set<string>();
  for (const inc0 of open) {
    handled.add(inc0.location_id);
    const s = subs.get(inc0.location_id);
    await syncMembers(tx, tenantId, inc0, s?.down ?? [], (s?.watched ?? []).filter((w) => !DOWN.includes(w.oper_state)).map((w) => w.onu_id));
  }
  if (!allowNew) return;
  for (const id of qualifying) {
    if (handled.has(id)) continue;
    const s = subs.get(id)!;
    const los = s.down.filter((d) => d.oper_state === 'los').length >= s.down.length / 2;
    const ratio = s.down.length / s.watched.length;
    const mw = await maintenanceOf(tx, { tenantId, objectType: 'pon_port', objectId: ponPortId, oltId: port.olt_id, ponPortId });
    const inc = (await sql<IncidentRow>`INSERT INTO flt.incident (tenant_id, kind, severity, title, probable_cause, confidence, location_type, location_id, olt_id, pon_port_id, affected_onu_count, descendant_onu_count, rule_key, rule_version, details, in_maintenance, started_at)
        VALUES (${tenantId}, ${los ? 'fiber_fault' : 'power_outage'}, 'major', ${`Probable ${los ? 'fibre fault' : 'power outage'} at splitter ${s.code} (${port.olt_name} PON ${port.name}): ${s.down.length} of ${s.watched.length} ONUs down`},
                ${los ? 'los' : 'dying_gasp'}, ${Math.min(0.99, Math.round(ratio * 100) / 100)}, 'tree_node', ${id}, ${port.olt_id}, ${ponPortId}, 0, ${s.watched.length}, 'splitter.mass_outage', 1,
                ${JSON.stringify({ min_onus: minOnus, min_ratio: minRatio })}::jsonb, ${mw !== null}, ${new Date(Math.min(...s.down.map((d) => (d.changed ?? new Date()).getTime())))}) RETURNING *`.execute(tx)).rows[0]!;
    await emit(tx, { tenantId, type: 'incident.created', subjectType: 'incident', subjectId: inc.id, data: { ...incidentData(inc), location: { type: 'splitter', tree_node_id: id, code: s.code } } });
    await syncMembers(tx, tenantId, inc, s.down, s.watched.filter((w) => !DOWN.includes(w.oper_state)).map((w) => w.onu_id));
  }
}

/** Incident membership: adds down ONUs, marks recovered ones, links their alarms, resolves when all are back. */
async function syncMembers(tx: Tx, tenantId: string, inc: IncidentRow, down: { onu_id: string; oper_state: string; changed: Date | null }[], up: string[]) {
  for (const d of down) await sql`INSERT INTO flt.incident_onu (tenant_id, incident_id, onu_id, cause, failed_at) VALUES (${tenantId}, ${inc.id}, ${d.onu_id}, ${d.oper_state}, ${d.changed ?? new Date()})
    ON CONFLICT (incident_id, onu_id) DO UPDATE SET recovered_at = NULL, cause = excluded.cause WHERE flt.incident_onu.recovered_at IS NOT NULL`.execute(tx);
  if (up.length) await sql`UPDATE flt.incident_onu SET recovered_at = now() WHERE incident_id = ${inc.id} AND recovered_at IS NULL AND onu_id = ANY(${up}::uuid[])`.execute(tx);
  if (down.length) await sql`UPDATE flt.alarm SET incident_id = ${inc.id}, suppressed = true, suppressed_reason = 'incident', updated_at = now()
     WHERE onu_id = ANY(${down.map((d) => d.onu_id)}::uuid[]) AND object_type = 'onu' AND dedup_key LIKE 'onu.down:%' AND status IN ('active', 'acknowledged') AND incident_id IS NULL`.execute(tx);
  const counts = (await sql<{ affected: number; recovered: number }>`SELECT count(*)::int AS affected, count(recovered_at)::int AS recovered FROM flt.incident_onu WHERE incident_id = ${inc.id}`.execute(tx)).rows[0]!;
  const resolved = counts.affected > 0 && counts.recovered === counts.affected;
  if (counts.affected === inc.affected_onu_count && counts.recovered === inc.recovered_onu_count && !resolved) return;
  const fresh = inc.affected_onu_count === 0;
  const upd = (await sql<IncidentRow>`UPDATE flt.incident SET affected_onu_count = ${counts.affected}, recovered_onu_count = ${counts.recovered},
      status = CASE WHEN ${resolved} THEN 'resolved' ELSE status END, resolved_at = CASE WHEN ${resolved} THEN now() ELSE resolved_at END, updated_at = now(), version = version + 1
      WHERE id = ${inc.id} RETURNING *`.execute(tx)).rows[0]!;
  if (!fresh) await emit(tx, { tenantId, type: resolved ? 'incident.cleared' : 'incident.updated', subjectType: 'incident', subjectId: upd.id, data: incidentData(upd) });
}

async function correlatePonLevel(tx: Tx, tenantId: string, ponPortId: string): Promise<IncidentRow | null> {
  const onus = (await sql<{ id: string; oper_state: string; admin_state: string; changed: Date | null }>`SELECT id, oper_state, admin_state, oper_state_changed_at AS changed FROM inv.onu
     WHERE pon_port_id = ${ponPortId} AND deleted_at IS NULL AND provisioning_status = 'provisioned'`.execute(tx)).rows;
  const watched = onus.filter((o) => o.admin_state === 'enabled');
  const down = watched.filter((o) => DOWN.includes(o.oper_state));
  let inc = (await sql<IncidentRow>`SELECT * FROM flt.incident WHERE pon_port_id = ${ponPortId} AND location_type = 'pon_port' AND status IN ('open', 'acknowledged') ORDER BY started_at DESC LIMIT 1 FOR UPDATE`.execute(tx)).rows[0] ?? null;
  const rule = await massRule(tx);
  const port = (await sql<{ name: string; olt_id: string; olt_name: string }>`SELECT p.name, p.olt_id, o.name AS olt_name FROM inv.olt_port p JOIN inv.olt o ON o.id = p.olt_id WHERE p.id = ${ponPortId}`.execute(tx)).rows[0];
  if (!port) return null;
  const cause = (rows: { oper_state: string }[]) => {
    const n = (s: string) => rows.filter((r) => r.oper_state === s).length;
    return n('los') >= rows.length / 2 ? { kind: 'fiber_fault', text: 'fibre cut or bend', cause: 'los' } : n('dying_gasp') + n('power_off') >= rows.length / 2 ? { kind: 'power_outage', text: 'power outage', cause: 'dying_gasp' } : { kind: 'pon_outage', text: 'PON outage', cause: 'offline' };
  };

  if (!inc) {
    if (down.length < rule.min_onus || down.length / Math.max(1, watched.length) < rule.min_ratio) return null;
    const c = cause(down);
    const ratio = down.length / watched.length;
    const mw = await maintenanceOf(tx, { tenantId, objectType: 'pon_port', objectId: ponPortId, oltId: port.olt_id, ponPortId });
    inc = (await sql<IncidentRow>`INSERT INTO flt.incident (tenant_id, kind, severity, title, probable_cause, confidence, location_type, location_id, olt_id, pon_port_id, affected_onu_count, descendant_onu_count, rule_key, rule_version, details, in_maintenance, started_at)
        VALUES (${tenantId}, ${c.kind}, ${ratio >= 0.9 ? 'critical' : 'major'}, ${`Probable ${c.text} on ${port.olt_name} PON ${port.name}: ${down.length} of ${watched.length} ONUs down`},
                ${c.cause}, ${Math.min(0.99, Math.round(ratio * 100) / 100)}, 'pon_port', ${ponPortId}, ${port.olt_id}, ${ponPortId}, 0, ${watched.length}, 'pon.mass_outage', 1,
                ${JSON.stringify({ rule })}::jsonb, ${mw !== null}, ${new Date(Math.min(...down.map((d) => (d.changed ?? new Date()).getTime())))}) RETURNING *`.execute(tx)).rows[0]!;
    await emit(tx, { tenantId, type: 'incident.created', subjectType: 'incident', subjectId: inc.id, data: incidentData(inc) });
  }
  // Add ONUs that went down, mark those that came back.
  for (const d of down) await sql`INSERT INTO flt.incident_onu (tenant_id, incident_id, onu_id, cause, failed_at) VALUES (${tenantId}, ${inc.id}, ${d.id}, ${d.oper_state}, ${d.changed ?? new Date()})
    ON CONFLICT (incident_id, onu_id) DO UPDATE SET recovered_at = NULL, cause = excluded.cause WHERE flt.incident_onu.recovered_at IS NOT NULL`.execute(tx);
  const up = watched.filter((o) => !DOWN.includes(o.oper_state)).map((o) => o.id);
  if (up.length) await sql`UPDATE flt.incident_onu SET recovered_at = now() WHERE incident_id = ${inc.id} AND recovered_at IS NULL AND onu_id = ANY(${up}::uuid[])`.execute(tx);
  await sql`UPDATE flt.alarm SET incident_id = ${inc.id}, suppressed = true, suppressed_reason = 'incident', updated_at = now()
     WHERE pon_port_id = ${ponPortId} AND object_type = 'onu' AND dedup_key LIKE 'onu.down:%' AND status IN ('active', 'acknowledged') AND incident_id IS NULL`.execute(tx);
  const counts = (await sql<{ affected: number; recovered: number }>`SELECT count(*)::int AS affected, count(recovered_at)::int AS recovered FROM flt.incident_onu WHERE incident_id = ${inc.id}`.execute(tx)).rows[0]!;
  const resolved = counts.affected > 0 && counts.recovered === counts.affected;
  if (counts.affected === inc.affected_onu_count && counts.recovered === inc.recovered_onu_count && !resolved) return inc;
  const fresh = inc.affected_onu_count === 0;
  inc = (await sql<IncidentRow>`UPDATE flt.incident SET affected_onu_count = ${counts.affected}, recovered_onu_count = ${counts.recovered},
      status = CASE WHEN ${resolved} THEN 'resolved' ELSE status END, resolved_at = CASE WHEN ${resolved} THEN now() ELSE resolved_at END, updated_at = now(), version = version + 1
      WHERE id = ${inc.id} RETURNING *`.execute(tx)).rows[0]!;
  if (!fresh) await emit(tx, { tenantId, type: resolved ? 'incident.cleared' : 'incident.updated', subjectType: 'incident', subjectId: inc.id, data: incidentData(inc) });
  return inc;
}

/** An OLT that stops answering is one OLT-outage incident; it resolves when the OLT answers again. */
export async function oltOutage(tx: Tx, olt: { id: string; tenant_id: string; name: string }, down: boolean, reason?: string): Promise<IncidentRow | null> {
  const inc = (await sql<IncidentRow>`SELECT * FROM flt.incident WHERE olt_id = ${olt.id} AND location_type = 'olt' AND status IN ('open', 'acknowledged') LIMIT 1 FOR UPDATE`.execute(tx)).rows[0] ?? null;
  if (down && !inc) {
    const n = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM inv.onu WHERE olt_id = ${olt.id} AND deleted_at IS NULL AND provisioning_status = 'provisioned'`.execute(tx)).rows[0]!.n;
    const mw = await maintenanceOf(tx, { tenantId: olt.tenant_id, objectType: 'olt', objectId: olt.id, oltId: olt.id });
    const i = (await sql<IncidentRow>`INSERT INTO flt.incident (tenant_id, kind, severity, title, probable_cause, confidence, location_type, location_id, olt_id, affected_onu_count, descendant_onu_count, rule_key, rule_version, details, in_maintenance, started_at)
        VALUES (${olt.tenant_id}, 'olt_outage', 'critical', ${`OLT ${olt.name} is not answering`}, ${reason ?? 'unreachable'}, 0.9, 'olt', ${olt.id}, ${olt.id}, ${n}, ${n}, 'olt.unreachable', 1, '{}'::jsonb, ${mw !== null}, now()) RETURNING *`.execute(tx)).rows[0]!;
    await sql`UPDATE flt.alarm SET incident_id = ${i.id} WHERE olt_id = ${olt.id} AND dedup_key = ${`olt.down:olt:${olt.id}`} AND status IN ('active', 'acknowledged')`.execute(tx);
    await emit(tx, { tenantId: olt.tenant_id, type: 'incident.created', subjectType: 'incident', subjectId: i.id, data: incidentData(i) });
    return i;
  }
  if (!down && inc) {
    const i = (await sql<IncidentRow>`UPDATE flt.incident SET status = 'resolved', resolved_at = now(), recovered_onu_count = affected_onu_count, updated_at = now(), version = version + 1 WHERE id = ${inc.id} RETURNING *`.execute(tx)).rows[0]!;
    await emit(tx, { tenantId: olt.tenant_id, type: 'incident.cleared', subjectType: 'incident', subjectId: i.id, data: incidentData(i) });
    return i;
  }
  return inc;
}

/** Housekeeping: cleared alarms and resolved incidents close after a day (they stay queryable). */
export async function closeOld(tx: Tx): Promise<{ alarms: number; incidents: number }> {
  const a = await sql`UPDATE flt.alarm SET status = 'closed', closed_at = now(), updated_at = now() WHERE status = 'cleared' AND cleared_at < now() - interval '24 hours'`.execute(tx);
  const i = await sql`UPDATE flt.incident SET status = 'closed', closed_at = now(), updated_at = now() WHERE status = 'resolved' AND resolved_at < now() - interval '24 hours'`.execute(tx);
  return { alarms: Number(a.numAffectedRows ?? 0), incidents: Number(i.numAffectedRows ?? 0) };
}
