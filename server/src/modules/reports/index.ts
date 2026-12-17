/**
 * Module 8d: global search and reports (FC-P8-008).
 *
 * Search runs on the trigger-maintained inv.search_doc projection (trigram
 * index); each entity type needs its own read permission and follows OLT or
 * site scope. Reports are read-only aggregates over inventory, telemetry and
 * faults, in JSON or CSV (`?format=csv`), filtered by the caller's scope.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { SharedResults } from '../../platform/shared.ts';
import type { FcModule } from '../../platform/modules.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import type { Permission } from '../iam/permissions.ts';
import { UUID } from '../iam/http.ts';
import { onuScope } from '../inventory/index.ts';
import { oltScope, siteScope } from '../inventory/scope.ts';

// ---------------------------------------------------------------- search
const TYPES = ['onu', 'olt', 'site', 'splitter', 'odn_node'] as const;
const PERM: Record<(typeof TYPES)[number], Permission> = { onu: 'onu:read', olt: 'olt:read', site: 'site:read', splitter: 'odn:read', odn_node: 'odn:read' };

function visible(p: Principal, type: (typeof TYPES)[number]): RawBuilder<unknown> {
  const own = sql`d.tenant_id = ${p.tenantId}`;
  switch (type) {
    case 'onu': return p.grants.canTenantWide('onu:read') ? sql`(${own} OR d.delegate_tenant_id = ${p.tenantId})`
      : sql`EXISTS (SELECT 1 FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id WHERE u.id = d.entity_id AND ${onuScope(p, 'onu:read')})`;
    case 'olt': return sql`${own} AND EXISTS (SELECT 1 FROM inv.olt o WHERE o.id = d.entity_id AND ${oltScope(p, 'olt:read', 'o')})`;
    case 'site': return sql`${own} AND EXISTS (SELECT 1 FROM inv.site s WHERE s.id = d.entity_id AND ${siteScope(p, 'site:read', 's')})`;
    default: return own;
  }
}

async function search(db: Database, p: Principal, q: string, types: readonly (typeof TYPES)[number][], limit: number) {
  const allowed = types.filter((t) => p.grants.can(PERM[t]));
  if (!allowed.length) return { data: [] };
  const needle = q.trim().toLowerCase();
  const like = `%${needle.replace(/[\\%_]/g, '\\$&')}%`;
  return db.tenant(p.tenantId, async (tx) => ({
    data: (await sql`SELECT d.entity_type AS type, d.entity_id AS id, d.label, d.sublabel, d.status, d.tags,
        round(greatest(word_similarity(${needle}, d.search_text), CASE WHEN lower(d.label) = ${needle} THEN 1.0 WHEN lower(d.label) LIKE ${needle.replace(/[\\%_]/g, '\\$&') + '%'} THEN 0.9 WHEN d.search_text LIKE ${like} THEN 0.7 ELSE 0 END)::numeric, 3)::float8 AS score
      FROM inv.search_doc d
     WHERE (d.search_text LIKE ${like} OR ${needle} <% d.search_text)
       AND (${sql.join(allowed.map((t) => sql`(d.entity_type = ${t} AND ${visible(p, t)})`), sql` OR `)})
     ORDER BY score DESC, d.label LIMIT ${limit}`.execute(tx)).rows,
  }));
}

export const searchModule: FcModule = {
  name: 'search',
  register(ctx) {
    ctx.routes((api: FastifyInstance) => {
      api.get('/search', {
        config: { permission: 'authenticated' },
        schema: { querystring: { type: 'object', additionalProperties: false, required: ['q'], properties: {
          q: { type: 'string', minLength: 2, maxLength: 100 }, types: { type: 'string', pattern: `^(${TYPES.join('|')})(,(${TYPES.join('|')}))*$` }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 } } } },
      }, async (req) => {
        const q = req.query as { q: string; types?: string; limit: number };
        return search(ctx.db, principalOf(req), q.q, (q.types?.split(',') ?? TYPES) as (typeof TYPES)[number][], q.limit);
      });
    });
  },
};

// ---------------------------------------------------------------- reports
type Cell = string | number | boolean | null | Date;
export function toCsv(columns: readonly string[], rows: readonly Record<string, unknown>[]): string {
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(';') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s)) s = `'${s}`; // spreadsheet formula injection
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => esc(r[c] as Cell)).join(','))].join('\r\n') + '\r\n';
}

/**
 * `shared`: the report is a small aggregate the dashboard refetches on every
 * live event, so callers who would get the same answer share one result for
 * FC_REPORT_CACHE_SECONDS (FC-P10-007).
 */
export interface Report { title: string; permission: Permission; shared?: boolean; params: Record<string, object>; columns: readonly string[]; run(p: Principal, q: Record<string, unknown>): RawBuilder<Record<string, unknown>> }
const DOWN = sql`('los', 'dying_gasp', 'power_off', 'offline')`;
const ONU_FROM = sql`FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id LEFT JOIN inv.olt_port pp ON pp.id = u.pon_port_id LEFT JOIN inv.site s ON s.id = o.site_id LEFT JOIN tel.onu_latest tl ON tl.onu_id = u.id`;
const oltFilter = (q: Record<string, unknown>) => (q.olt_id ? sql`AND u.olt_id = ${q.olt_id}` : sql``);

const REPORTS: Record<string, Report> = {
  'onu-status': {
    title: 'ONU status by OLT, PON port or site', permission: 'onu:read', shared: true, params: { group_by: { type: 'string', enum: ['olt', 'pon_port', 'site'], default: 'olt' }, olt_id: UUID },
    columns: ['group_id', 'group_name', 'olt_name', 'total', 'online', 'down', 'los', 'dying_gasp', 'offline', 'disabled', 'unknown', 'online_pct'],
    run: (p, q) => {
      const g = q.group_by === 'pon_port' ? { id: sql`pp.id`, name: sql`pp.name`, olt: sql`o.name` } : q.group_by === 'site' ? { id: sql`s.id`, name: sql`coalesce(s.name, '(no site)')`, olt: sql`NULL::text` } : { id: sql`o.id`, name: sql`o.name`, olt: sql`o.name` };
      return sql`SELECT ${g.id} AS group_id, ${g.name} AS group_name, ${g.olt} AS olt_name, count(*)::int AS total,
          count(*) FILTER (WHERE u.oper_state = 'online')::int AS online, count(*) FILTER (WHERE u.oper_state IN ${DOWN} AND u.admin_state = 'enabled')::int AS down,
          count(*) FILTER (WHERE u.oper_state = 'los')::int AS los, count(*) FILTER (WHERE u.oper_state IN ('dying_gasp', 'power_off'))::int AS dying_gasp,
          count(*) FILTER (WHERE u.oper_state = 'offline')::int AS offline, count(*) FILTER (WHERE u.admin_state <> 'enabled' OR u.oper_state = 'disabled')::int AS disabled,
          count(*) FILTER (WHERE u.oper_state = 'unknown')::int AS unknown, round(100.0 * count(*) FILTER (WHERE u.oper_state = 'online') / greatest(count(*), 1), 1)::float8 AS online_pct
        ${ONU_FROM} WHERE ${onuScope(p, 'onu:read')} AND u.provisioning_status IN ('provisioned', 'drift') ${oltFilter(q)} GROUP BY 1, 2, 3 ORDER BY 2`;
    },
  },
  signal: {
    title: 'ONU optical levels, worst first', permission: 'onu:read',
    params: { level: { type: 'string', pattern: '^(ok|warning|critical|overload|unknown)(,(ok|warning|critical|overload|unknown))*$' }, olt_id: UUID, limit: { type: 'integer', minimum: 1, maximum: 50000, default: 1000 } },
    columns: ['onu_id', 'serial_number', 'external_ref', 'olt_name', 'pon_port', 'onu_index', 'oper_state', 'signal_level', 'onu_rx_dbm', 'olt_rx_dbm', 'onu_tx_dbm', 'temperature_c', 'distance_m', 'measured_at'],
    run: (p, q) => sql`SELECT u.id AS onu_id, u.serial_number, u.external_ref, o.name AS olt_name, pp.name AS pon_port, u.onu_index, u.oper_state, coalesce(tl.signal_level, 'unknown') AS signal_level,
        round(tl.onu_rx_dbm::numeric, 2)::float8 AS onu_rx_dbm, round(tl.olt_rx_dbm::numeric, 2)::float8 AS olt_rx_dbm, round(tl.onu_tx_dbm::numeric, 2)::float8 AS onu_tx_dbm, tl.temperature_c, tl.distance_m, tl.optical_ts AS measured_at
      ${ONU_FROM} WHERE ${onuScope(p, 'onu:read')} ${oltFilter(q)} ${q.level ? sql`AND coalesce(tl.signal_level, 'unknown') = ANY(${String(q.level).split(',')}::text[])` : sql``}
      ORDER BY tl.onu_rx_dbm ASC NULLS LAST, u.serial_number LIMIT ${Number(q.limit ?? 1000)}`,
  },
  'signal-levels': {
    title: 'ONUs per signal band', permission: 'onu:read', shared: true, params: { olt_id: UUID },
    columns: ['signal_level', 'onus'],
    run: (p, q) => sql`SELECT coalesce(tl.signal_level, 'unknown') AS signal_level, count(*)::int AS onus
      ${ONU_FROM} WHERE ${onuScope(p, 'onu:read')} AND u.provisioning_status IN ('provisioned', 'drift') ${oltFilter(q)} GROUP BY 1 ORDER BY 1`,
  },
  'signal-histogram': {
    title: 'ONU receive power distribution (1 dB bins, clamped to -35..-5 dBm)', permission: 'onu:read', shared: true, params: { olt_id: UUID },
    columns: ['rx_dbm_floor', 'onus'],
    run: (p, q) => sql`SELECT greatest(-35, least(-5, floor(tl.onu_rx_dbm)))::int AS rx_dbm_floor, count(*)::int AS onus
      ${ONU_FROM} WHERE ${onuScope(p, 'onu:read')} AND tl.onu_rx_dbm IS NOT NULL ${oltFilter(q)} GROUP BY 1 ORDER BY 1`,
  },
  'pon-utilisation': {
    title: 'PON port utilisation', permission: 'olt:read', params: { olt_id: UUID, min_pct: { type: 'number', minimum: 0, maximum: 100 } },
    columns: ['olt_name', 'pon_port_id', 'pon_port', 'technology', 'onus', 'max_onus', 'utilisation_pct', 'online', 'oper_state'],
    run: (p, q) => sql`SELECT * FROM (SELECT o.name AS olt_name, pp.id AS pon_port_id, pp.name AS pon_port, pp.technology,
        (SELECT count(*) FROM inv.onu u WHERE u.pon_port_id = pp.id AND u.deleted_at IS NULL)::int AS onus, coalesce(pp.max_onus, 128) AS max_onus,
        round(100.0 * (SELECT count(*) FROM inv.onu u WHERE u.pon_port_id = pp.id AND u.deleted_at IS NULL) / coalesce(nullif(pp.max_onus, 0), 128), 1)::float8 AS utilisation_pct,
        (SELECT count(*) FROM inv.onu u WHERE u.pon_port_id = pp.id AND u.deleted_at IS NULL AND u.oper_state = 'online')::int AS online, pp.oper_state
      FROM inv.olt_port pp JOIN inv.olt o ON o.id = pp.olt_id
      WHERE pp.kind = 'pon' AND pp.removed_at IS NULL AND o.deleted_at IS NULL AND ${oltScope(p, 'olt:read', 'o')} ${q.olt_id ? sql`AND o.id = ${q.olt_id}` : sql``}) x
      ${q.min_pct !== undefined ? sql`WHERE utilisation_pct >= ${q.min_pct}` : sql``} ORDER BY utilisation_pct DESC, olt_name, pon_port`,
  },
  'olt-inventory': {
    title: 'OLT inventory', permission: 'olt:read', params: {},
    columns: ['olt_id', 'name', 'site', 'vendor', 'model', 'firmware_version', 'serial_number', 'mgmt_host', 'lifecycle', 'reachability', 'pon_ports', 'onus', 'onus_online', 'last_inventory_sync_at', 'last_backup_at'],
    run: (p) => sql`SELECT o.id AS olt_id, o.name, s.name AS site, o.vendor, o.model, o.firmware_version, o.serial_number, o.mgmt_host, o.lifecycle, o.reachability,
        coalesce(c.pon_port_count, 0) AS pon_ports, coalesce(c.onu_count, 0) AS onus,
        (SELECT count(*) FROM inv.onu u WHERE u.olt_id = o.id AND u.deleted_at IS NULL AND u.oper_state = 'online')::int AS onus_online, o.last_inventory_sync_at, o.last_backup_at
      FROM inv.olt o LEFT JOIN inv.site s ON s.id = o.site_id LEFT JOIN inv.olt_count c ON c.olt_id = o.id WHERE o.deleted_at IS NULL AND ${oltScope(p, 'olt:read', 'o')} ORDER BY o.name`,
  },
  alarms: {
    title: 'Alarms by type and severity, with time to clear', permission: 'alarm:read',
    params: { from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, olt_id: UUID },
    columns: ['type', 'severity', 'raised', 'still_open', 'cleared', 'mean_minutes_to_clear', 'max_minutes_to_clear', 'acknowledged'],
    run: (p, q) => sql`SELECT a.type, a.severity, count(*)::int AS raised, count(*) FILTER (WHERE a.status IN ('active', 'acknowledged'))::int AS still_open, count(a.cleared_at)::int AS cleared,
        round((avg(extract(epoch FROM a.cleared_at - a.first_seen_at)) / 60)::numeric, 1)::float8 AS mean_minutes_to_clear, round((max(extract(epoch FROM a.cleared_at - a.first_seen_at)) / 60)::numeric, 1)::float8 AS max_minutes_to_clear,
        count(a.acknowledged_at)::int AS acknowledged
      FROM flt.alarm a WHERE a.first_seen_at >= ${q.from ?? new Date(Date.now() - 30 * 86400_000).toISOString()}::timestamptz AND a.first_seen_at < ${q.to ?? new Date().toISOString()}::timestamptz
        AND ((a.olt_id IS NULL AND ${p.grants.canTenantWide('alarm:read')}) OR EXISTS (SELECT 1 FROM inv.olt o WHERE o.id = a.olt_id AND ${oltScope(p, 'alarm:read', 'o')}))
        ${q.olt_id ? sql`AND a.olt_id = ${q.olt_id}` : sql``}
      GROUP BY a.type, a.severity ORDER BY raised DESC, a.type`,
  },
};

/**
 * Everything that decides a shared report's rows: the tenant, the caller's
 * scope for the report's permission (which the report's scope conditions
 * read, and nothing else of the principal) and the parameters. Two users with
 * the same scope share; anyone narrower or wider does not.
 */
export function sharedKey(key: string, r: Report, p: Principal, q: Record<string, unknown>): string {
  const s = p.grants.scope(r.permission);
  const scope = s === 'all' ? 'all' : s ? `s:${[...s.sites].sort().join(',')};o:${[...s.olts].sort().join(',')}` : 'none';
  const params = Object.keys(r.params).sort().map((k) => `${k}=${q[k] === undefined ? '' : String(q[k])}`).join('&');
  return `${key}|${p.tenantId}|${scope}|${params}`;
}

async function sendReport(reply: FastifyReply, key: string, r: Report, rows: Record<string, unknown>[], format: string) {
  if (format === 'csv') {
    return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="fibercore-${key}-${new Date().toISOString().slice(0, 10)}.csv"`).send(toCsv(r.columns, rows));
  }
  return { report: key, title: r.title, generated_at: new Date().toISOString(), columns: r.columns, data: rows };
}

export const reportsModule: FcModule = {
  name: 'reports',
  register(ctx) {
    const shared = new SharedResults<Record<string, unknown>[]>(ctx.cfg.reportCacheSeconds * 1000);
    ctx.routes((api: FastifyInstance) => {
      api.get('/reports', { config: { permission: 'report:read' } }, async () => ({
        data: Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, needs: r.permission, parameters: Object.keys(r.params), formats: ['json', 'csv'] })),
      }));
      for (const [key, r] of Object.entries(REPORTS)) {
        api.get(`/reports/${key}`, {
          config: { permission: 'report:read' },
          schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...r.params, format: { type: 'string', enum: ['json', 'csv'], default: 'json' } } } },
        }, async (req, reply) => {
          const p = principalOf(req);
          if (!p.grants.can(r.permission)) throw new Problem('permission_denied', `This report also needs the ${r.permission} permission.`, { permission: r.permission });
          const q = req.query as Record<string, unknown> & { format: string };
          const load = () => ctx.db.tenant(p.tenantId, async (tx) => (await r.run(p, q).execute(tx)).rows);
          const rows = r.shared ? await shared.get(sharedKey(key, r, p, q), load) : await load();
          return sendReport(reply, key, r, rows, q.format);
        });
      }
    });
  },
};
