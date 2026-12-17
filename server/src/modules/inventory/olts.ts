/** OLTs (FR-INV-001, 006, 007), their boards and ports (FR-INV-004). Device I/O (test, sync, detect) is module 5. */
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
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
import { registry } from '../drivers/registry.ts';
import { SLOT_KINDS } from './credentials.ts';
import { assertOnSite, canOnOlt, isFkViolation, oltScope } from './scope.ts';

export const LIFECYCLE = ['planned', 'staging', 'active', 'maintenance', 'decommissioned'] as const;
const port = { type: 'integer', minimum: 1, maximum: 65535 } as const;
const uuidOrNull = { type: ['string', 'null'], format: 'uuid' } as const;
const OLT_PROPS = {
  name: { type: 'string', minLength: 1, maxLength: 100 }, site_id: uuidOrNull,
  vendor: { type: ['string', 'null'], pattern: '^[a-z0-9_-]{2,32}$' }, model: { type: ['string', 'null'], maxLength: 100 },
  driver_id: { type: ['string', 'null'], maxLength: 100 }, driver_mode: { type: 'string', enum: ['auto', 'pinned'] },
  mgmt_host: { type: 'string', minLength: 1, maxLength: 253 }, ssh_port: port, telnet_port: port, snmp_port: port, netconf_port: port,
  transports: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['ssh', 'telnet', 'snmp', 'netconf', 'http'] } },
  cli_credential_id: uuidOrNull, snmp_credential_id: uuidOrNull, netconf_credential_id: uuidOrNull, collector_id: uuidOrNull,
  lifecycle: { type: 'string', enum: LIFECYCLE }, driver_settings: { type: 'object', maxProperties: 50 },
  lat: { type: ['number', 'null'], minimum: -90, maximum: 90 }, lng: { type: ['number', 'null'], minimum: -180, maximum: 180 },
  tags: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 50 } }, notes: { type: ['string', 'null'], maxLength: 5000 },
} as const;
const FIELDS = Object.keys(OLT_PROPS) as (keyof typeof OLT_PROPS)[];
type OltIn = Partial<Record<(typeof FIELDS)[number], unknown>>;

/**
 * The server opens connections to mgmt_host, so refuse targets that would
 * turn it against itself or its cloud: loopback, link-local (instance
 * metadata), unspecified and multicast. Private ranges are normal for OLTs.
 * FC_DEVICE_HOST_ALLOW (comma list of exact hosts) admits exceptions, e.g. a
 * simulator on 127.0.0.1. The driver runtime repeats the check after DNS.
 */
export function deviceHostProblem(host: string): string | null {
  const allow = (process.env.FC_DEVICE_HOST_ALLOW ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allow.includes(host)) return null;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    if (a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224) return 'a loopback, link-local, multicast or reserved address';
    return null;
  }
  if (v === 6) {
    if (h === '::1' || h === '::' || /^fe[89ab]/.test(h) || /^ff/.test(h) || /^::ffff:(127|169\.254|0)\./.test(h)) return 'a loopback, link-local or multicast address';
    return null;
  }
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(h)) return 'not an IP address or host name';
  if (h === 'localhost' || h.endsWith('.localhost') || h === 'metadata.google.internal') return 'a local or metadata host name';
  return null;
}

export const OLT_SQL = sql`SELECT o.id, o.name, o.site_id, (SELECT jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name) FROM inv.site s WHERE s.id = o.site_id) AS site,
  o.vendor, o.model, o.firmware_version, o.hardware_version, o.serial_number, o.driver_id, o.driver_mode, o.driver_version,
  o.mgmt_host, o.ssh_port, o.telnet_port, o.snmp_port, o.netconf_port, o.transports, o.cli_credential_id, o.snmp_credential_id, o.netconf_credential_id, o.collector_id,
  o.lifecycle, o.reachability, o.reachability_changed_at, o.ssh_host_key, o.last_seen_at, o.last_inventory_sync_at, o.last_backup_at, o.pon_technologies, o.driver_settings,
  o.lat::float8 AS lat, o.lng::float8 AS lng, o.tags, o.notes,
  (SELECT count(*)::int FROM inv.onu u WHERE u.olt_id = o.id AND u.deleted_at IS NULL) AS onu_count,
  (SELECT count(*)::int FROM inv.olt_port pp WHERE pp.olt_id = o.id AND pp.kind = 'pon' AND pp.removed_at IS NULL) AS pon_port_count,
  o.created_at, o.updated_at, o.version FROM inv.olt o`;

/** Load one OLT the caller may see under `perm`; 404 otherwise. */
export async function loadOlt(tx: Tx, p: Principal, id: string, perm: 'olt:read' | 'olt:write' | 'olt:delete' = 'olt:read', lock = false) {
  const r = (await sql<Record<string, unknown> & { id: string; site_id: string | null; version: number; lifecycle: string }>`${OLT_SQL}
    WHERE o.id = ${id} AND o.deleted_at IS NULL AND ${oltScope(p, 'olt:read')} ${lock ? sql`FOR UPDATE OF o` : sql``}`.execute(tx)).rows[0];
  if (!r) throw new Problem('not_found', 'No such OLT.');
  if (perm !== 'olt:read' && !canOnOlt(p, perm, r)) throw new Problem('permission_denied', `This needs the ${perm} permission for this OLT.`, { permission: perm });
  return r;
}

/** Driver settings must satisfy the driver's settings schema (when the driver is known and declares one). */
function checkDriverSettings(driverId: unknown, settings: unknown) {
  const errors = registry.checkSettings(typeof driverId === 'string' ? driverId : null, settings);
  if (errors.length) throw new Problem('validation_failed', `The driver settings do not suit ${driverId}.`, { errors: errors.map((e) => ({ ...e, code: 'invalid' })) });
}

async function checkRefs(tx: Tx, b: OltIn) {
  const errors: { path: string; code: string; message: string }[] = [];
  for (const [slot, kinds] of Object.entries(SLOT_KINDS)) {
    const id = b[slot as keyof OltIn] as string | null | undefined;
    if (!id) continue;
    const k = (await sql<{ kind: string }>`SELECT kind FROM inv.credential_set WHERE id = ${id}`.execute(tx)).rows[0]?.kind;
    if (!k) errors.push({ path: `/${slot}`, code: 'unknown_credential_set', message: 'no such credential set' });
    else if (!(kinds as readonly string[]).includes(k)) errors.push({ path: `/${slot}`, code: 'wrong_kind', message: `needs a ${kinds.join(' or ')} credential set, not ${k}` });
  }
  if (b.site_id && !(await sql`SELECT 1 FROM inv.site WHERE id = ${b.site_id as string}`.execute(tx)).rows.length) errors.push({ path: '/site_id', code: 'unknown_site', message: 'no such site' });
  if (typeof b.mgmt_host === 'string') { const why = deviceHostProblem(b.mgmt_host); if (why) errors.push({ path: '/mgmt_host', code: 'host_not_allowed', message: why }); }
  if (('lat' in b || 'lng' in b) && ((b.lat == null) !== (b.lng == null))) errors.push({ path: '/lat', code: 'pair', message: 'lat and lng go together' });
  if (errors.length) throw new Problem('validation_failed', 'The OLT is not valid.', { errors });
}
const value = (f: string, v: unknown) => f === 'tags' || f === 'transports' ? sql`${v as string[]}::text[]` : f === 'driver_settings' ? sql`${JSON.stringify(v ?? {})}::jsonb` : sql`${v ?? null}`;
const dup = (e: unknown) => { if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'An OLT with this name already exists.', { field: 'name' }); if (isFkViolation(e)) throw new Problem('validation_failed', 'A referenced site, credential set or collector does not exist.'); throw e; };

export function oltRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    api.get('/olts', {
      config: { permission: 'olt:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: {
        limit: LIMIT_SCHEMA, cursor: { type: 'string' }, site_id: { type: 'string', format: 'uuid' }, lifecycle: { type: 'string', enum: LIFECYCLE },
        reachability: { type: 'string', enum: ['unknown', 'reachable', 'degraded', 'unreachable'] }, vendor: { type: 'string', maxLength: 32 }, tag: { type: 'string', maxLength: 50 }, q: { type: 'string', maxLength: 100 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; site_id?: string; lifecycle?: string; reachability?: string; vendor?: string; tag?: string; q?: string };
      const c = cursors.decode<{ n: string; id: string }>(q.cursor);
      const like = q.q ? '%' + q.q.replace(/[\\%_]/g, '\\$&') + '%' : null;
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; name: string }>`${OLT_SQL} WHERE o.deleted_at IS NULL AND ${oltScope(p, 'olt:read')}
        ${q.site_id ? sql`AND o.site_id = ${q.site_id}` : sql``} ${q.lifecycle ? sql`AND o.lifecycle = ${q.lifecycle}` : sql``} ${q.reachability ? sql`AND o.reachability = ${q.reachability}` : sql``}
        ${q.vendor ? sql`AND o.vendor = ${q.vendor}` : sql``} ${q.tag ? sql`AND ${q.tag} = ANY(o.tags)` : sql``} ${like ? sql`AND (o.name ILIKE ${like} OR o.mgmt_host ILIKE ${like})` : sql``}
        ${c ? sql`AND (o.name, o.id) > (${c.n}, ${c.id}::uuid)` : sql``} ORDER BY o.name, o.id LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ n: l.name, id: l.id }));
    });

    api.get('/olts/:id', { config: { permission: 'olt:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, (tx) => loadOlt(tx, p, (req.params as { id: string }).id));
      return reply.header('etag', etag(r.version)).send(r);
    });

    api.post('/olts', { config: { permission: 'olt:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'mgmt_host'], properties: OLT_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as OltIn;
      assertOnSite(p, 'olt:write', (b.site_id as string | null | undefined) ?? null);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          await checkRefs(tx, b);
          if ('driver_settings' in b) checkDriverSettings(b.driver_id, b.driver_settings);
          const given = FIELDS.filter((f) => f in b);
          const id = (await sql<{ id: string }>`INSERT INTO inv.olt (tenant_id, ${sql.join(given.map((f) => sql.ref(f)))})
            VALUES (${p.tenantId}, ${sql.join(given.map((f) => value(f, b[f])))}) RETURNING id`.execute(tx)).rows[0]!.id;
          const row = await loadOlt(tx, p, id);
          await auditInTx(req, tx, { targetId: id, metadata: { name: b.name, mgmt_host: b.mgmt_host, site_id: b.site_id ?? null } });
          await emit(tx, { tenantId: p.tenantId, type: 'olt.created', subjectType: 'olt', subjectId: id, data: { name: b.name, site_id: b.site_id ?? null, lifecycle: row.lifecycle } });
          return row;
        });
        return reply.code(201).header('location', `/api/v1/olts/${r.id}`).header('etag', etag(r.version)).send(r);
      } catch (e) { return dup(e); }
    });

    api.patch('/olts/:id', { config: { permission: 'olt:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: OLT_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as OltIn;
      const want = ifMatch(req);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const cur = await loadOlt(tx, p, id, 'olt:write', true);
          if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The OLT is at version ${cur.version}.`);
          if ('site_id' in b && b.site_id !== cur.site_id) assertOnSite(p, 'olt:write', (b.site_id as string | null) ?? null);
          if (b.lifecycle === 'decommissioned') throw new Problem('validation_failed', 'Remove the OLT with DELETE /olts/{id} to decommission it.');
          await checkRefs(tx, b);
          if ('driver_settings' in b || 'driver_id' in b) checkDriverSettings('driver_id' in b ? b.driver_id : cur.driver_id, 'driver_settings' in b ? b.driver_settings : cur.driver_settings);
          const given = FIELDS.filter((f) => f in b);
          await sql`UPDATE inv.olt SET ${sql.join(given.map((f) => sql`${sql.ref(f)} = ${value(f, b[f])}`), sql`, `)} WHERE id = ${id}`.execute(tx);
          const row = await loadOlt(tx, p, id);
          const changes = diff(cur, row, FIELDS);
          await auditInTx(req, tx, { changes });
          if (changes) {
            await emit(tx, { tenantId: p.tenantId, type: 'olt.updated', subjectType: 'olt', subjectId: id, data: { changed: Object.keys(changes) } });
            if (changes.lifecycle) await emit(tx, { tenantId: p.tenantId, type: 'olt.lifecycle_changed', subjectType: 'olt', subjectId: id, data: { from: changes.lifecycle[0], to: changes.lifecycle[1] } });
          }
          return row;
        });
        return reply.header('etag', etag(r.version)).send(r);
      } catch (e) { return dup(e); }
    });

    api.delete('/olts/:id', { config: { permission: 'olt:delete' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      await db.tenant(p.tenantId, async (tx) => {
        const cur = await loadOlt(tx, p, id, 'olt:delete', true);
        if ((cur.onu_count as number) > 0) throw new Problem('conflict', `The OLT still has ${cur.onu_count as number} ONU(s). Delete or move them first.`);
        await sql`UPDATE inv.olt SET deleted_at = now(), lifecycle = 'decommissioned' WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx, { metadata: { name: cur.name } });
        await emit(tx, { tenantId: p.tenantId, type: 'olt.deleted', subjectType: 'olt', subjectId: id, data: { name: cur.name } });
      });
      return reply.code(204).send();
    });

    api.get('/olts/:id/boards', { config: { permission: 'olt:read' }, schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { include_removed: { type: 'boolean', default: false } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { include_removed: boolean };
      return db.tenant(p.tenantId, async (tx) => {
        await loadOlt(tx, p, (req.params as { id: string }).id);
        const rows = (await sql`SELECT id, rack, shelf, slot, kind, board_type, status, vendor_status, serial_number, hardware_version, software_version, attributes, first_seen_at, last_seen_at, removed_at
          FROM inv.olt_board WHERE olt_id = ${(req.params as { id: string }).id} ${q.include_removed ? sql`` : sql`AND removed_at IS NULL`} ORDER BY rack, shelf, slot, first_seen_at`.execute(tx)).rows;
        return { data: rows, page: { has_more: false, next_cursor: null } };
      });
    });

    api.get('/olts/:id/ports', { config: { permission: 'olt:read' }, schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['pon', 'uplink', 'mgmt'] }, include_removed: { type: 'boolean', default: false } } } } }, async (req) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const q = req.query as { kind?: string; include_removed: boolean };
      return db.tenant(p.tenantId, async (tx) => {
        await loadOlt(tx, p, id);
        const rows = (await sql`SELECT pp.id, pp.kind, pp.technology, pp.rack, pp.shelf, pp.slot, pp.port, pp.name, pp.board_id, pp.if_index, pp.admin_state, pp.oper_state,
            pp.speed_mbps, pp.max_onus, pp.description, pp.attributes, pp.first_seen_at, pp.last_seen_at, pp.removed_at,
            (SELECT count(*)::int FROM inv.onu u WHERE u.pon_port_id = pp.id AND u.deleted_at IS NULL) AS onu_count,
            (SELECT count(*)::int FROM inv.onu u WHERE u.pon_port_id = pp.id AND u.deleted_at IS NULL AND u.oper_state = 'online') AS onus_online,
            (SELECT jsonb_build_object('vendor', m.vendor, 'part_number', m.part_number, 'serial_number', m.serial_number, 'module_type', m.module_type, 'wavelength_nm', m.wavelength_nm, 'installed_at', m.installed_at)
               FROM inv.sfp_module m WHERE m.olt_port_id = pp.id AND m.removed_at IS NULL) AS sfp
          FROM inv.olt_port pp WHERE pp.olt_id = ${id} ${q.kind ? sql`AND pp.kind = ${q.kind}` : sql``} ${q.include_removed ? sql`` : sql`AND pp.removed_at IS NULL`}
          ORDER BY pp.kind, pp.rack, pp.shelf, pp.slot, pp.port`.execute(tx)).rows;
        return { data: rows, page: { has_more: false, next_cursor: null } };
      });
    });

    api.get('/olts/:id/capabilities', { config: { permission: 'olt:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id);
        const c = (await sql<{ capabilities: Record<string, unknown> }>`SELECT capabilities FROM inv.olt WHERE id = ${o.id}`.execute(tx)).rows[0]!.capabilities;
        return { olt_id: o.id, driver_id: o.driver_id, driver_version: o.driver_version, detected: Object.keys(c).length > 0, capabilities: c };
      });
    });

    api.get('/olts/:id/asset-history', { config: { permission: 'olt:read' }, schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA } } } }, async (req) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      return db.tenant(p.tenantId, async (tx) => {
        await loadOlt(tx, p, id);
        const rows = (await sql`SELECT id, asset_type, asset_id, event, details, actor_type, actor_id, occurred_at FROM inv.asset_event
          WHERE details->>'olt_id' = ${id} OR (asset_type = 'olt' AND asset_id = ${id}) ORDER BY occurred_at DESC, id DESC LIMIT ${(req.query as { limit: number }).limit}`.execute(tx)).rows;
        return { data: rows, page: { has_more: false, next_cursor: null } };
      });
    });
  };
}
