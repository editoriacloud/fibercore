/** Alarms, incidents and maintenance windows (FC-P4-001 "Alarms & incidents"). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { idParams, UUID } from '../iam/http.ts';
import { assertTenantWide, oltScope } from '../inventory/scope.ts';
import { clearAlarm } from './engine.ts';

const csv = (re: string) => ({ type: 'string', pattern: `^(${re})(,(${re}))*$` }) as const;
const SEV = 'critical|major|minor|warning|info';
const NOTE = { type: ['object', 'null'], additionalProperties: false, properties: { note: { type: 'string', maxLength: 2000 } } } as const;

/** Faults on OLTs follow OLT scope; faults without an OLT need the permission tenant-wide. */
const visible = (p: Principal, perm: 'alarm:read' | 'alarm:ack' | 'alarm:clear', alias: string): RawBuilder<unknown> =>
  sql`((${sql.ref(`${alias}.olt_id`)} IS NULL AND ${p.grants.canTenantWide(perm)}) OR EXISTS (SELECT 1 FROM inv.olt o WHERE o.id = ${sql.ref(`${alias}.olt_id`)} AND ${oltScope(p, perm, 'o')}))`;

const ALARM_SQL = sql`SELECT a.id, a.type, a.severity, a.status,
    jsonb_build_object('type', a.object_type, 'id', a.object_id, 'name', coalesce(u.external_ref, u.serial_number, pp.name, o.name, a.object_type)) AS object,
    a.olt_id, a.pon_port_id, a.onu_id, a.summary, a.details, a.occurrence_count, a.first_seen_at, a.last_seen_at, a.acknowledged_at, a.acknowledged_by,
    a.cleared_at, a.cleared_by_type, a.closed_at, a.incident_id, a.suppressed, a.suppressed_reason, a.assignee_user_id, a.external_ticket_ref, a.version
  FROM flt.alarm a LEFT JOIN inv.onu u ON u.id = a.onu_id AND a.object_type = 'onu' LEFT JOIN inv.olt_port pp ON pp.id = a.object_id AND a.object_type = 'pon_port' LEFT JOIN inv.olt o ON o.id = a.olt_id`;

const INCIDENT_SQL = sql`SELECT i.id, 'INC-' || i.ref_no AS ref, i.kind, i.status, i.severity, i.title, i.probable_cause, i.confidence::float8 AS confidence,
    CASE WHEN i.location_type IS NULL THEN NULL ELSE jsonb_build_object('type', i.location_type, 'id', i.location_id,
      'name', coalesce((SELECT name FROM inv.olt_port WHERE id = i.location_id), (SELECT name FROM inv.olt WHERE id = i.location_id),
        (SELECT 'Splitter ' || s.code FROM odn.tree_node t JOIN odn.splitter s ON s.id = t.splitter_id WHERE t.id = i.location_id), i.location_type)) END AS location,
    i.olt_id, i.pon_port_id, i.affected_onu_count, i.recovered_onu_count, i.descendant_onu_count, i.rule_key, i.in_maintenance, i.started_at, i.acknowledged_at, i.acknowledged_by,
    i.resolved_at, i.closed_at, i.assignee_user_id, i.external_ticket_ref, i.version
  FROM flt.incident i`;

export function faultRoutes(db: Database, cursors: Cursors) {
  async function loadAlarm(tx: Tx, p: Principal, id: string, perm: 'alarm:read' | 'alarm:ack' | 'alarm:clear') {
    const a = (await sql<{ id: string; status: string; tenant_id: string }>`SELECT a.* FROM flt.alarm a WHERE a.id = ${id} AND ${visible(p, 'alarm:read', 'a')} FOR UPDATE OF a`.execute(tx)).rows[0];
    if (!a) throw new Problem('not_found', 'No such alarm.');
    if (perm !== 'alarm:read' && !(await sql`SELECT 1 FROM flt.alarm a WHERE a.id = ${id} AND ${visible(p, perm, 'a')}`.execute(tx)).rows.length) throw new Problem('permission_denied', `This needs the ${perm} permission for this alarm's OLT.`, { permission: perm });
    return a as never as Parameters<typeof clearAlarm>[1] & { tenant_id: string };
  }
  const alarmView = async (tx: Tx, id: string) => (await sql`${ALARM_SQL} WHERE a.id = ${id}`.execute(tx)).rows[0];
  const incidentView = async (tx: Tx, id: string) => (await sql`${INCIDENT_SQL} WHERE i.id = ${id}`.execute(tx)).rows[0];
  const note = (req: FastifyRequest) => (req.body as { note?: string } | null)?.note ?? null;

  return async (api: FastifyInstance) => {
    // ---- Alarms ----
    api.get('/alarms', {
      config: { permission: 'alarm:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: {
        limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: csv('active|acknowledged|cleared|closed'), severity: csv(SEV), type: { type: 'string', maxLength: 64 },
        olt_id: UUID, onu_id: UUID, pon_port_id: UUID, incident_id: UUID, include_suppressed: { type: 'boolean', default: false }, from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; status?: string; severity?: string; type?: string; olt_id?: string; onu_id?: string; pon_port_id?: string; incident_id?: string; include_suppressed: boolean; from?: string; to?: string };
      const c = cursors.decode<{ t: string; id: string }>(q.cursor);
      const f: RawBuilder<unknown>[] = [visible(p, 'alarm:read', 'a'), sql`a.status = ANY(${(q.status ?? 'active,acknowledged').split(',')}::text[])`];
      if (q.severity) f.push(sql`a.severity = ANY(${q.severity.split(',')}::text[])`);
      if (q.type) f.push(q.type.endsWith('*') ? sql`a.type LIKE ${q.type.slice(0, -1).replace(/[\\%_]/g, '\\$&') + '%'}` : sql`a.type = ${q.type}`);
      if (q.olt_id) f.push(sql`a.olt_id = ${q.olt_id}`);
      if (q.onu_id) f.push(sql`a.onu_id = ${q.onu_id}`);
      if (q.pon_port_id) f.push(sql`a.pon_port_id = ${q.pon_port_id}`);
      if (q.incident_id) f.push(sql`a.incident_id = ${q.incident_id}`);
      else if (!q.include_suppressed) f.push(sql`NOT a.suppressed`);
      if (q.from) f.push(sql`a.last_seen_at >= ${q.from}`);
      if (q.to) f.push(sql`a.first_seen_at < ${q.to}`);
      if (c) f.push(sql`(a.last_seen_at, a.id) < (${c.t}::timestamptz, ${c.id}::uuid)`);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; last_seen_at: Date }>`${ALARM_SQL} WHERE ${sql.join(f, sql` AND `)} ORDER BY a.last_seen_at DESC, a.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ t: l.last_seen_at.toISOString(), id: l.id }));
    });

    api.get('/alarms/summary', { config: { permission: 'alarm:read' } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const rows = (await sql<{ severity: string; n: number }>`SELECT a.severity, count(*)::int AS n FROM flt.alarm a WHERE a.status IN ('active', 'acknowledged') AND NOT a.suppressed AND ${visible(p, 'alarm:read', 'a')} GROUP BY 1`.execute(tx)).rows;
        const inc = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM flt.incident i WHERE i.status IN ('open', 'acknowledged') AND ${visible(p, 'alarm:read', 'i')}`.execute(tx)).rows[0]!.n;
        return { active: Object.fromEntries(['critical', 'major', 'minor', 'warning', 'info'].map((s) => [s, rows.find((r) => r.severity === s)?.n ?? 0])), open_incidents: inc };
      });
    });

    api.get('/alarms/:id', { config: { permission: 'alarm:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const a = await loadAlarm(tx, p, (req.params as { id: string }).id, 'alarm:read');
        const transitions = (await sql`SELECT from_status, to_status, actor_type, actor_id, note, occurred_at FROM flt.alarm_transition WHERE alarm_id = ${a.id} ORDER BY occurred_at`.execute(tx)).rows;
        return { ...((await alarmView(tx, a.id)) as Record<string, unknown>), transitions };
      });
    });

    api.post('/alarms/:id/acknowledge', { config: { permission: 'alarm:ack' }, schema: { params: idParams(), body: NOTE } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const a = await loadAlarm(tx, p, (req.params as { id: string }).id, 'alarm:ack');
        if (a.status !== 'active') throw new Problem('conflict', `The alarm is ${a.status}.`);
        await sql`UPDATE flt.alarm SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = ${p.id}, updated_at = now(), version = version + 1 WHERE id = ${a.id}`.execute(tx);
        await sql`INSERT INTO flt.alarm_transition (tenant_id, alarm_id, from_status, to_status, actor_type, actor_id, note) VALUES (${p.tenantId}, ${a.id}, 'active', 'acknowledged', ${p.type}, ${p.id}, ${note(req)})`.execute(tx);
        const v = await alarmView(tx, a.id) as Record<string, unknown>;
        await emit(tx, { tenantId: p.tenantId, type: 'alarm.acknowledged', subjectType: 'alarm', subjectId: a.id, data: { alarm_id: a.id, type: v.type, severity: v.severity, by: p.id } });
        await auditInTx(req, tx, { action: 'alarm.acknowledge', targetType: 'alarm', targetId: a.id, metadata: { note: note(req) } });
        return v;
      });
    });

    api.post('/alarms/:id/clear', { config: { permission: 'alarm:clear' }, schema: { params: idParams(), body: NOTE } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const a = await loadAlarm(tx, p, (req.params as { id: string }).id, 'alarm:clear');
        if (a.status !== 'active' && a.status !== 'acknowledged') throw new Problem('conflict', `The alarm is ${a.status}.`);
        await clearAlarm(tx, a, { type: p.type === 'user' ? 'user' : 'api', id: p.id, note: note(req) });
        await auditInTx(req, tx, { action: 'alarm.clear', targetType: 'alarm', targetId: a.id, metadata: { note: note(req) } });
        return alarmView(tx, a.id);
      });
    });

    // ---- Incidents ----
    api.get('/incidents', {
      config: { permission: 'alarm:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: {
        limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: csv('open|acknowledged|resolved|closed'), kind: csv('fiber_fault|power_outage|pon_outage|olt_outage|uplink_outage|degradation|mass_outage|other'),
        olt_id: UUID, from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; status?: string; kind?: string; olt_id?: string; from?: string; to?: string };
      const c = cursors.decode<{ t: string; id: string }>(q.cursor);
      const f: RawBuilder<unknown>[] = [visible(p, 'alarm:read', 'i'), sql`i.status = ANY(${(q.status ?? 'open,acknowledged').split(',')}::text[])`];
      if (q.kind) f.push(sql`i.kind = ANY(${q.kind.split(',')}::text[])`);
      if (q.olt_id) f.push(sql`i.olt_id = ${q.olt_id}`);
      if (q.from) f.push(sql`coalesce(i.resolved_at, now()) >= ${q.from}`);
      if (q.to) f.push(sql`i.started_at < ${q.to}`);
      if (c) f.push(sql`(i.started_at, i.id) < (${c.t}::timestamptz, ${c.id}::uuid)`);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; started_at: Date }>`${INCIDENT_SQL} WHERE ${sql.join(f, sql` AND `)} ORDER BY i.started_at DESC, i.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ t: l.started_at.toISOString(), id: l.id }));
    });

    async function loadIncident(tx: Tx, p: Principal, id: string) {
      const i = (await sql<{ id: string; status: string }>`SELECT i.id, i.status FROM flt.incident i WHERE i.id = ${id} AND ${visible(p, 'alarm:read', 'i')} FOR UPDATE OF i`.execute(tx)).rows[0];
      if (!i) throw new Problem('not_found', 'No such incident.');
      return i;
    }

    api.get('/incidents/:id', { config: { permission: 'alarm:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => incidentView(tx, (await loadIncident(tx, p, (req.params as { id: string }).id)).id));
    });

    api.get('/incidents/:id/affected-onus', { config: { permission: 'alarm:read' }, schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string };
      const c = cursors.decode<{ id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => {
        const i = await loadIncident(tx, p, (req.params as { id: string }).id);
        return (await sql<{ onu_id: string }>`SELECT x.onu_id, u.external_ref, u.serial_number, u.description, x.cause, x.failed_at, x.recovered_at FROM flt.incident_onu x LEFT JOIN inv.onu u ON u.id = x.onu_id
          WHERE x.incident_id = ${i.id} AND ${c ? sql`x.onu_id > ${c.id}::uuid` : sql`true`} ORDER BY x.onu_id LIMIT ${q.limit + 1}`.execute(tx)).rows;
      });
      return page(rows, q.limit, (l) => cursors.encode({ id: l.onu_id }));
    });

    api.post('/incidents/:id/acknowledge', { config: { permission: 'alarm:ack' }, schema: { params: idParams(), body: NOTE } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const i = await loadIncident(tx, p, (req.params as { id: string }).id);
        if (i.status !== 'open') throw new Problem('conflict', `The incident is ${i.status}.`);
        if (!(await sql`SELECT 1 FROM flt.incident i WHERE i.id = ${i.id} AND ${visible(p, 'alarm:ack', 'i')}`.execute(tx)).rows.length) throw new Problem('permission_denied', 'This needs the alarm:ack permission for this OLT.', { permission: 'alarm:ack' });
        await sql`UPDATE flt.incident SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = ${p.id}, updated_at = now(), version = version + 1 WHERE id = ${i.id}`.execute(tx);
        const acked = (await sql<{ id: string }>`UPDATE flt.alarm SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = ${p.id}, updated_at = now(), version = version + 1
          WHERE incident_id = ${i.id} AND status = 'active' RETURNING id`.execute(tx)).rows;
        for (const a of acked) await sql`INSERT INTO flt.alarm_transition (tenant_id, alarm_id, from_status, to_status, actor_type, actor_id, note) VALUES (${p.tenantId}, ${a.id}, 'active', 'acknowledged', ${p.type}, ${p.id}, 'with its incident')`.execute(tx);
        const v = await incidentView(tx, i.id) as Record<string, unknown>;
        await emit(tx, { tenantId: p.tenantId, type: 'incident.updated', subjectType: 'incident', subjectId: i.id, data: { incident_id: i.id, ref: v.ref, status: 'acknowledged', by: p.id } });
        await auditInTx(req, tx, { action: 'incident.acknowledge', targetType: 'incident', targetId: i.id, metadata: { note: note(req), alarms: acked.length } });
        return v;
      });
    });

    // ---- Maintenance windows ----
    const MW_COLS = sql`id, name, scope_type, scope_ids, starts_at, ends_at, suppress_notifications, suppress_webhooks, created_by, created_at`;
    api.get('/maintenance-windows', { config: { permission: 'alarm:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { active: { type: 'boolean' } } } } }, async (req) => {
      const p = principalOf(req);
      const active = (req.query as { active?: boolean }).active;
      return db.tenant(p.tenantId, async (tx) => ({ data: (await sql`SELECT ${MW_COLS}, (now() >= starts_at AND now() < ends_at) AS active FROM flt.maintenance_window
        WHERE ${active === undefined ? sql`ends_at > now() - interval '30 days'` : active ? sql`now() >= starts_at AND now() < ends_at` : sql`NOT (now() >= starts_at AND now() < ends_at)`} ORDER BY starts_at DESC LIMIT 500`.execute(tx)).rows }));
    });

    api.post('/maintenance-windows', {
      config: { permission: 'alarm:clear' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'scope_type', 'scope_ids', 'starts_at', 'ends_at'], properties: {
        name: { type: 'string', minLength: 1, maxLength: 100 }, scope_type: { type: 'string', enum: ['olt', 'pon_port', 'site'] }, scope_ids: { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: UUID },
        starts_at: { type: 'string', format: 'date-time' }, ends_at: { type: 'string', format: 'date-time' }, suppress_notifications: { type: 'boolean' }, suppress_webhooks: { type: 'boolean' } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'alarm:clear');
      const b = req.body as { name: string; scope_type: 'olt' | 'pon_port' | 'site'; scope_ids: string[]; starts_at: string; ends_at: string; suppress_notifications?: boolean; suppress_webhooks?: boolean };
      if (!(new Date(b.ends_at) > new Date(b.starts_at))) throw new Problem('validation_failed', 'ends_at must be after starts_at.');
      if (new Date(b.ends_at).getTime() - new Date(b.starts_at).getTime() > 31 * 86400_000) throw new Problem('validation_failed', 'A maintenance window lasts at most 31 days.');
      const r = await db.tenant(p.tenantId, async (tx) => {
        const table = { olt: sql`inv.olt`, pon_port: sql`inv.olt_port`, site: sql`inv.site` }[b.scope_type];
        const n = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM ${table} WHERE id = ANY(${b.scope_ids}::uuid[])`.execute(tx)).rows[0]!.n;
        if (n !== b.scope_ids.length) throw new Problem('validation_failed', `Some ${b.scope_type} ids do not exist.`, { errors: [{ path: '/scope_ids', code: 'unknown', message: 'not found' }] });
        const row = (await sql<{ id: string }>`INSERT INTO flt.maintenance_window (tenant_id, name, scope_type, scope_ids, starts_at, ends_at, suppress_notifications, suppress_webhooks, created_by)
          VALUES (${p.tenantId}, ${b.name}, ${b.scope_type}, ${b.scope_ids}::uuid[], ${b.starts_at}, ${b.ends_at}, ${b.suppress_notifications ?? true}, ${b.suppress_webhooks ?? false}, ${p.id}) RETURNING ${MW_COLS}`.execute(tx)).rows[0]!;
        await auditInTx(req, tx, { action: 'maintenance_window.create', targetType: 'maintenance_window', targetId: row.id, metadata: { name: b.name, scope_type: b.scope_type, count: b.scope_ids.length } });
        return row;
      });
      return reply.code(201).send(r);
    });

    api.delete('/maintenance-windows/:id', { config: { permission: 'alarm:clear' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'alarm:clear');
      await db.tenant(p.tenantId, async (tx) => {
        // A window that has started is ended now (history stays); a future one is removed.
        const r = (await sql<{ id: string }>`UPDATE flt.maintenance_window SET ends_at = now() WHERE id = ${(req.params as { id: string }).id} AND starts_at <= now() AND ends_at > now() RETURNING id`.execute(tx)).rows[0]
          ?? (await sql<{ id: string }>`DELETE FROM flt.maintenance_window WHERE id = ${(req.params as { id: string }).id} AND starts_at > now() RETURNING id`.execute(tx)).rows[0];
        if (!r) throw new Problem('not_found', 'No such current or future maintenance window.');
        await auditInTx(req, tx, { action: 'maintenance_window.end', targetType: 'maintenance_window', targetId: r.id, metadata: {} });
      });
      return reply.code(204).send();
    });
  };
}
