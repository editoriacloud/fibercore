/**
 * ONU records (FR-INV-010/012/013). ONUs are created and removed by
 * provisioning (module 6); here they are read, described and tracked.
 * setOnuOperState() is the single way to change an ONU's operational state:
 * telemetry, traps and provisioning all go through it, so every change gets
 * a history row and an onu.state_changed event.
 */
import type { FastifyInstance } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { diff } from '../audit/service.ts';
import type { Principal } from '../iam/grants.ts';
import { principalOf } from '../iam/guard.ts';
import { etag, idParams, ifMatch } from '../iam/http.ts';
import type { Permission } from '../iam/permissions.ts';
import { canOnOlt, oltScope } from './scope.ts';
import { matchModel } from './models.ts';
import { linkStockBySerial } from './stock.ts';

export const OPER_STATES = ['online', 'offline', 'los', 'dying_gasp', 'power_off', 'disabled', 'unauthorized', 'unknown'] as const;
export type OperState = (typeof OPER_STATES)[number];

export interface StateChange { onuId: string; state: OperState; cause?: string | null; source: 'trap' | 'poll' | 'syslog' | 'api' | 'engine'; at?: Date }

/**
 * Apply an observed state. Returns false when nothing changed, or when the
 * observation is older than the current state (a late trap after a newer poll).
 */
export async function setOnuOperState(tx: Tx, c: StateChange): Promise<boolean> {
  const at = c.at ?? new Date();
  const cur = (await sql<{ tenant_id: string; olt_id: string; pon_port_id: string; oper_state: OperState; changed: Date | null }>`
    SELECT tenant_id, olt_id, pon_port_id, oper_state, oper_state_changed_at AS changed FROM inv.onu WHERE id = ${c.onuId} AND deleted_at IS NULL FOR UPDATE`.execute(tx)).rows[0];
  if (!cur) return false;
  if (cur.oper_state === c.state || (cur.changed && at < cur.changed)) return false;
  await sql`UPDATE inv.onu SET oper_state = ${c.state}, oper_state_changed_at = ${at},
      last_down_cause = CASE WHEN ${c.state} <> 'online' THEN coalesce(${c.cause ?? null}, ${c.state}) ELSE last_down_cause END,
      last_online_at = CASE WHEN ${c.state} = 'online' THEN ${at}::timestamptz ELSE last_online_at END,
      last_offline_at = CASE WHEN ${cur.oper_state} = 'online' AND ${c.state} <> 'online' THEN ${at}::timestamptz ELSE last_offline_at END
    WHERE id = ${c.onuId}`.execute(tx);
  await sql`INSERT INTO inv.onu_state_history (changed_at, tenant_id, onu_id, olt_id, pon_port_id, from_state, to_state, cause, source)
    VALUES (${at}, ${cur.tenant_id}, ${c.onuId}, ${cur.olt_id}, ${cur.pon_port_id}, ${cur.oper_state}, ${c.state}, ${c.cause ?? null}, ${c.source})`.execute(tx);
  await emit(tx, { tenantId: cur.tenant_id, type: 'onu.state_changed', subjectType: 'onu', subjectId: c.onuId, data: { from: cur.oper_state, to: c.state, cause: c.cause ?? null, source: c.source, at: at.toISOString(), olt_id: cur.olt_id, pon_port_id: cur.pon_port_id } });
  return true;
}

const ONU_SQL = sql`SELECT u.id, u.olt_id, o.name AS olt_name, o.site_id, u.pon_port_id, pp.name AS pon_port_name, u.onu_index,
  u.serial_number, u.mac_address::text AS mac_address, u.loid, (u.auth_secret_enc IS NOT NULL) AS has_auth_secret,
  CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object('id', m.id, 'vendor', m.vendor, 'model', m.model, 'device_type', m.device_type) END AS model,
  u.vendor_code, u.equipment_id, u.firmware_version, u.hardware_version, u.description, u.external_ref, u.address, u.lat::float8 AS lat, u.lng::float8 AS lng,
  u.admin_state, u.oper_state, u.oper_state_changed_at, u.last_down_cause, u.last_online_at, u.last_offline_at, u.management_mode, u.provisioning_status,
  u.tags, (u.delegate_tenant_id IS NOT NULL) AS delegated, u.created_at, u.updated_at, u.version,
  CASE WHEN tl.onu_id IS NULL THEN NULL ELSE jsonb_build_object('optical_ts', tl.optical_ts, 'onu_rx_dbm', tl.onu_rx_dbm, 'onu_tx_dbm', tl.onu_tx_dbm, 'olt_rx_dbm', tl.olt_rx_dbm,
    'temperature_c', tl.temperature_c, 'signal_level', coalesce(tl.signal_level, 'unknown'), 'in_bps', tl.in_bps, 'out_bps', tl.out_bps, 'distance_m', tl.distance_m) END AS latest
  FROM inv.onu u LEFT JOIN inv.olt o ON o.id = u.olt_id LEFT JOIN inv.olt_port pp ON pp.id = u.pon_port_id LEFT JOIN inv.onu_model m ON m.id = u.model_id
  LEFT JOIN tel.onu_latest tl ON tl.onu_id = u.id`;

/** Own ONUs by OLT/site scope; ONUs delegated to this tenant (wholesale) need the permission tenant-wide. */
export function onuScope(p: Principal, perm: Permission): RawBuilder<unknown> {
  return sql`u.deleted_at IS NULL AND ((u.tenant_id = ${p.tenantId} AND ${oltScope(p, perm, 'o')}) OR (u.delegate_tenant_id = ${p.tenantId} AND ${p.grants.canTenantWide(perm)}))`;
}

export async function loadOnu(tx: Tx, p: Principal, id: string, lock = false) {
  const r = (await sql<Record<string, unknown> & { id: string; olt_id: string; site_id: string | null; version: number }>`${ONU_SQL} WHERE u.id = ${id} AND ${onuScope(p, 'onu:read')} ${lock ? sql`FOR UPDATE OF u` : sql``}`.execute(tx)).rows[0];
  if (!r) throw new Problem('not_found', 'No such ONU.');
  return r;
}

const PATCH_PROPS = {
  description: { type: ['string', 'null'], maxLength: 500 }, external_ref: { type: ['string', 'null'], minLength: 1, maxLength: 128 },
  address: { type: ['string', 'null'], maxLength: 500 }, lat: { type: ['number', 'null'], minimum: -90, maximum: 90 }, lng: { type: ['number', 'null'], minimum: -180, maximum: 180 },
  tags: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 50 } }, model_id: { type: ['string', 'null'], format: 'uuid' },
} as const;
const PATCH_FIELDS = Object.keys(PATCH_PROPS) as (keyof typeof PATCH_PROPS)[];

export function onuRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    api.get('/onus', {
      config: { permission: 'onu:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: {
        limit: LIMIT_SCHEMA, cursor: { type: 'string' }, olt_id: { type: 'string', format: 'uuid' }, pon_port_id: { type: 'string', format: 'uuid' }, site_id: { type: 'string', format: 'uuid' },
        oper_state: { type: 'string', pattern: '^[a-z_]+(,[a-z_]+)*$' }, admin_state: { type: 'string', enum: ['enabled', 'disabled', 'suspended'] },
        provisioning_status: { type: 'string', enum: ['pending', 'provisioning', 'provisioned', 'failed', 'deprovisioning', 'drift'] }, model_id: { type: 'string', format: 'uuid' },
        serial_number: { type: 'string', maxLength: 16 }, mac_address: { type: 'string', maxLength: 17 }, loid: { type: 'string', maxLength: 64 }, external_ref: { type: 'string', maxLength: 128 },
        tag: { type: 'string', maxLength: 50 }, q: { type: 'string', minLength: 2, maxLength: 100 },
        bbox: { type: 'string', pattern: '^-?[0-9.]+,-?[0-9.]+,-?[0-9.]+,-?[0-9.]+$', description: 'minLng,minLat,maxLng,maxLat: only ONUs with a location inside' }, signal_level: { type: 'string', pattern: '^(ok|warning|critical|overload|unknown)(,(ok|warning|critical|overload|unknown))*$' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as Record<string, string | undefined> & { limit: number };
      const states = q.oper_state?.split(',') ?? null;
      if (states?.some((s) => !(OPER_STATES as readonly string[]).includes(s))) throw new Problem('validation_failed', `oper_state takes ${OPER_STATES.join(', ')}.`);
      const c = cursors.decode<{ id: string }>(q.cursor);
      const like = q.q ? '%' + q.q.replace(/[\\%_]/g, '\\$&') + '%' : null;
      const f: RawBuilder<unknown>[] = [onuScope(p, 'onu:read')];
      if (q.olt_id) f.push(sql`u.olt_id = ${q.olt_id}`);
      if (q.pon_port_id) f.push(sql`u.pon_port_id = ${q.pon_port_id}`);
      if (q.site_id) f.push(sql`o.site_id = ${q.site_id}`);
      if (q.bbox) { const [w, so, e, n] = q.bbox.split(',').map(Number); f.push(sql`u.lng BETWEEN ${w} AND ${e} AND u.lat BETWEEN ${so} AND ${n}`); }
      if (states) f.push(sql`u.oper_state = ANY(${states}::text[])`);
      if (q.admin_state) f.push(sql`u.admin_state = ${q.admin_state}`);
      if (q.provisioning_status) f.push(sql`u.provisioning_status = ${q.provisioning_status}`);
      if (q.model_id) f.push(sql`u.model_id = ${q.model_id}`);
      if (q.serial_number) f.push(sql`u.serial_number = ${q.serial_number.toUpperCase()}`);
      if (q.mac_address) f.push(sql`u.mac_address = ${q.mac_address}::macaddr`);
      if (q.loid) f.push(sql`u.loid = ${q.loid}`);
      if (q.external_ref) f.push(sql`u.external_ref = ${q.external_ref}`);
      if (q.tag) f.push(sql`${q.tag} = ANY(u.tags)`);
      if (q.signal_level) f.push(sql`coalesce(tl.signal_level, 'unknown') = ANY(${q.signal_level.split(',')}::text[])`);
      if (like) f.push(sql`(u.serial_number ILIKE ${like} OR u.external_ref ILIKE ${like} OR u.description ILIKE ${like} OR u.loid ILIKE ${like} OR u.address ILIKE ${like})`);
      if (c) f.push(sql`u.id > ${c.id}::uuid`);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string }>`${ONU_SQL} WHERE ${sql.join(f, sql` AND `)} ORDER BY u.id LIMIT ${q.limit + 1}`.execute(tx)).rows)
        .catch((e: { code?: string }) => { if (e.code === '22P02') throw new Problem('validation_failed', 'mac_address is not a MAC address.'); throw e; });
      return page(rows, q.limit, (l) => cursors.encode({ id: l.id }));
    });

    api.get('/onus/:id', { config: { permission: 'onu:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, (tx) => loadOnu(tx, p, (req.params as { id: string }).id));
      return reply.header('etag', etag(r.version)).send(r);
    });

    api.patch('/onus/:id', { config: { permission: 'onu:update' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: PATCH_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as Partial<Record<(typeof PATCH_FIELDS)[number], unknown>>;
      if (('lat' in b || 'lng' in b) && ((b.lat == null) !== (b.lng == null))) throw new Problem('validation_failed', 'Give lat and lng together.');
      const want = ifMatch(req);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const cur = await loadOnu(tx, p, id, true);
          if (!canOnOlt(p, 'onu:update', { id: cur.olt_id, site_id: cur.site_id }) && !(cur.delegated && p.grants.canTenantWide('onu:update'))) throw new Problem('permission_denied', 'This needs the onu:update permission for this ONU\'s OLT.', { permission: 'onu:update' });
          if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The ONU is at version ${cur.version}.`);
          if (b.model_id && !(await sql`SELECT 1 FROM inv.onu_model WHERE id = ${b.model_id as string}`.execute(tx)).rows.length) throw new Problem('validation_failed', 'model_id does not name a catalogue model.', { errors: [{ path: '/model_id', code: 'unknown_model', message: 'unknown model' }] });
          const given = PATCH_FIELDS.filter((f) => f in b);
          await sql`UPDATE inv.onu SET ${sql.join(given.map((f) => sql`${sql.ref(f)} = ${f === 'tags' ? sql`${b.tags as string[]}::text[]` : sql`${b[f] ?? null}`}`), sql`, `)} WHERE id = ${id}`.execute(tx);
          const row = await loadOnu(tx, p, id);
          const before = { ...cur, model_id: (cur.model as { id?: string } | null)?.id ?? null };
          const after = { ...row, model_id: (row.model as { id?: string } | null)?.id ?? null };
          const changes = diff(before, after, PATCH_FIELDS);
          await auditInTx(req, tx, { changes });
          if (changes) await emit(tx, { tenantId: p.tenantId, type: 'onu.updated', subjectType: 'onu', subjectId: id, data: { changed: Object.keys(changes) } });
          return row;
        });
        return reply.header('etag', etag(r.version)).send(r);
      } catch (e) { if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'Another ONU already has this external_ref.', { field: 'external_ref' }); throw e; }
    });

    api.get('/onus/:id/state-history', {
      config: { permission: 'onu:read' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, limit: LIMIT_SCHEMA } } },
    }, async (req) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const q = req.query as { from?: string; to?: string; limit: number };
      return db.tenant(p.tenantId, async (tx) => {
        await loadOnu(tx, p, id);
        const rows = (await sql`SELECT changed_at, from_state, to_state, cause, source FROM inv.onu_state_history WHERE onu_id = ${id}
          ${q.from ? sql`AND changed_at >= ${q.from}::timestamptz` : sql``} ${q.to ? sql`AND changed_at < ${q.to}::timestamptz` : sql``} ORDER BY changed_at DESC LIMIT ${q.limit}`.execute(tx)).rows;
        return { data: rows, page: { has_more: false, next_cursor: null } };
      });
    });
  };
}


/** What a driver reports for an ONU already configured on the device (brownfield import, FR-PRV-012). */
export interface ExistingOnu { frame: number; slot: number; port: number; onu_index: number; serial: string; admin_up: boolean; description?: string }

/**
 * Adds ONUs configured on the device but unknown here, as `imported_custom`
 * and `provisioned`, reserving their ONU index. Known serials and occupied
 * positions are left alone; ports not yet synced are reported.
 */
export async function importOnus(tx: Tx, tenantId: string, oltId: string, onus: readonly ExistingOnu[]): Promise<{ imported: number; skipped: number; unknown_ports: string[] }> {
  const ports = new Map((await sql<{ id: string; shelf: number; slot: number; port: number }>`SELECT id, shelf, slot, port FROM inv.olt_port WHERE olt_id = ${oltId} AND kind = 'pon' AND removed_at IS NULL`.execute(tx)).rows.map((r) => [`${r.shelf}/${r.slot}/${r.port}`, r.id]));
  let imported = 0, skipped = 0;
  const unknown = new Set<string>();
  for (const o of onus) {
    const key = `${o.frame}/${o.slot}/${o.port}`;
    const portId = ports.get(key);
    if (!portId) { unknown.add(key); continue; }
    const sn = o.serial.toUpperCase();
    if (!/^[A-Z0-9]{4}[0-9A-F]{8}$/.test(sn)) { skipped++; continue; }
    const taken = (await sql`SELECT 1 FROM inv.onu WHERE deleted_at IS NULL AND (serial_number = ${sn} OR (pon_port_id = ${portId} AND onu_index = ${o.onu_index}))`.execute(tx)).rows.length;
    if (taken) { skipped++; continue; }
    const model = await matchModel(tx, sn, null);
    // Two OLTs syncing at once can both find a serial free: the unique index decides, and the loser skips it like any known serial.
    const id = (await sql<{ id: string }>`INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number, vendor_code, model_id, description, admin_state, management_mode, provisioning_status)
      VALUES (${tenantId}, ${oltId}, ${portId}, ${o.onu_index}, ${sn}, ${sn.slice(0, 4)}, ${model?.id ?? null}, ${o.description ?? null}, ${o.admin_up ? 'enabled' : 'disabled'}, 'imported_custom', 'provisioned')
      ON CONFLICT DO NOTHING RETURNING id`.execute(tx)).rows[0]?.id;
    if (!id) { skipped++; continue; }
    await sql`INSERT INTO prov.resource_allocation (tenant_id, olt_id, resource_type, scope_key, resource_value, onu_id) VALUES (${tenantId}, ${oltId}, 'onu_id', ${key}, ${o.onu_index}, ${id}) ON CONFLICT DO NOTHING`.execute(tx);
    await linkStockBySerial(tx, tenantId, 'onu', sn, id, { type: 'system', id: null });
    await emit(tx, { tenantId, type: 'onu.imported', subjectType: 'onu', subjectId: id, data: { olt_id: oltId, serial_number: sn, position: `${key}:${o.onu_index}` } });
    imported++;
  }
  return { imported, skipped, unknown_ports: [...unknown] };
}
