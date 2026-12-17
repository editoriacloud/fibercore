/**
 * The fibre network map (FR-ODN-001…008): enclosures (nodes), splitters and
 * cables with their fibres, and the documented PON tree (PON port →
 * splitters → ONUs) with the per-ONU optical path and loss budget.
 * Reads need odn:read; writes need odn:write for the site of the objects
 * involved (tenant-wide for objects without a site), and the tree needs it
 * on the PON port's OLT.
 */
import type { FastifyInstance } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { idParams, UUID } from '../iam/http.ts';
import { assertOnSite, canOnOlt, oltScope } from '../inventory/scope.ts';
import { fiberColor, opticalPath } from './loss.ts';

const nullable = <T extends object>(s: T) => ({ ...s, type: [(s as { type: string }).type, 'null'] });
const TAGS = { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 64 } } as const;
const LAT = { type: 'number', minimum: -90, maximum: 90 } as const, LNG = { type: 'number', minimum: -180, maximum: 180 } as const;
const COMMON = { tags: TAGS, custom: { type: 'object', maxProperties: 50 }, lat: nullable(LAT), lng: nullable(LNG) } as const;

interface Def {
  path: string; table: string; noun: string; select: RawBuilder<unknown>; props: Record<string, object>; required: string[]; patchOnly?: string[]; createOnly?: string[];
  filters: Record<string, object>; where(q: Record<string, unknown>): RawBuilder<unknown>[];
  sites(tx: Tx, b: Record<string, unknown>, cur: Record<string, unknown> | null): Promise<(string | null)[]>;
  afterCreate?(tx: Tx, id: string, b: Record<string, unknown>): Promise<void>;
}

const NODE_SQL = sql`SELECT n.id, n.kind, n.code, n.name, n.site_id, n.address, n.lat::float8 AS lat, n.lng::float8 AS lng, n.tags, n.custom, n.created_at, n.updated_at, n.version FROM odn.node n`;
const SPLITTER_SQL = sql`SELECT n.id, n.code, n.node_id, n.ratio_out, n.splitter_type, n.level, n.insertion_loss_db::float8 AS insertion_loss_db, n.lat::float8 AS lat, n.lng::float8 AS lng, n.tags, n.custom,
    (SELECT jsonb_build_object('tree_node_id', t.id, 'depth', t.depth, 'pon_port_id', t.root_pon_port_id, 'used_ports', (SELECT count(*)::int FROM odn.tree_node c WHERE c.parent_id = t.id)) FROM odn.tree_node t WHERE t.splitter_id = n.id) AS tree,
    n.created_at, n.updated_at, n.version FROM odn.splitter n`;
const CABLE_SQL = sql`SELECT n.id, n.code, n.cable_role, n.fiber_type, n.fiber_count, n.tube_count, n.length_m::float8 AS length_m, n.attenuation_db_per_km::float8 AS attenuation_db_per_km, n.a_node_id, n.b_node_id,
    n.install_method, n.route_geojson, n.color_scheme, n.tags, n.custom,
    (SELECT jsonb_build_object('free', count(*) FILTER (WHERE f.status = 'free'), 'used', count(*) FILTER (WHERE f.status = 'used'), 'reserved', count(*) FILTER (WHERE f.status = 'reserved'), 'damaged', count(*) FILTER (WHERE f.status = 'damaged')) FROM odn.fiber f WHERE f.cable_id = n.id) AS fibers,
    n.created_at, n.updated_at, n.version FROM odn.cable n`;

export const nodeSite = async (tx: Tx, id: unknown) => (typeof id === 'string' ? (await sql<{ site_id: string | null }>`SELECT site_id FROM odn.node WHERE id = ${id}`.execute(tx)).rows[0]?.site_id ?? null : null);

const DEFS: Def[] = [
  {
    path: '/odn/nodes', table: 'odn.node', noun: 'node', select: NODE_SQL, required: ['kind', 'code'],
    props: { kind: { type: 'string', enum: ['closure', 'cabinet', 'odf', 'fdt', 'fat', 'pole', 'handhole', 'manhole', 'building', 'other'] }, code: { type: 'string', minLength: 1, maxLength: 64 },
      name: nullable({ type: 'string', maxLength: 200 }), site_id: nullable(UUID), address: nullable({ type: 'string', maxLength: 500 }), ...COMMON },
    filters: { kind: { type: 'string', maxLength: 20 }, site_id: UUID, bbox: { type: 'string', pattern: '^-?[0-9.]+,-?[0-9.]+,-?[0-9.]+,-?[0-9.]+$' }, tag: { type: 'string', maxLength: 64 } },
    where: (q) => {
      const f: RawBuilder<unknown>[] = [];
      if (q.kind) f.push(sql`n.kind = ${q.kind}`);
      if (q.site_id) f.push(sql`n.site_id = ${q.site_id}`);
      if (q.tag) f.push(sql`${q.tag} = ANY(n.tags)`);
      if (typeof q.bbox === 'string') { const [w, s, e, nn] = q.bbox.split(',').map(Number); f.push(sql`n.lng BETWEEN ${w} AND ${e} AND n.lat BETWEEN ${s} AND ${nn}`); }
      return f;
    },
    sites: async (_tx, b, cur) => [('site_id' in b ? b.site_id : cur?.site_id) as string | null, ...(cur && 'site_id' in b ? [cur.site_id as string | null] : [])],
  },
  {
    path: '/odn/splitters', table: 'odn.splitter', noun: 'splitter', select: SPLITTER_SQL, required: ['code', 'ratio_out'], createOnly: ['ratio_out'],
    props: { code: { type: 'string', minLength: 1, maxLength: 64 }, node_id: nullable(UUID), ratio_out: { type: 'integer', enum: [2, 4, 8, 16, 32, 64, 128] }, splitter_type: { type: 'string', enum: ['plc', 'fbt'] },
      level: nullable({ type: 'integer', minimum: 1, maximum: 6 }), insertion_loss_db: nullable({ type: 'number', minimum: 0, maximum: 40 }), ...COMMON },
    filters: { node_id: UUID, ratio_out: { type: 'integer' }, unattached: { type: 'boolean' } },
    where: (q) => [q.node_id ? sql`n.node_id = ${q.node_id}` : null, q.ratio_out ? sql`n.ratio_out = ${q.ratio_out}` : null,
      q.unattached ? sql`NOT EXISTS (SELECT 1 FROM odn.tree_node t WHERE t.splitter_id = n.id)` : null].filter((x): x is RawBuilder<unknown> => x !== null),
    sites: async (tx, b, cur) => [await nodeSite(tx, 'node_id' in b ? b.node_id : cur?.node_id), ...(cur && 'node_id' in b ? [await nodeSite(tx, cur.node_id)] : [])],
  },
  {
    path: '/odn/cables', table: 'odn.cable', noun: 'cable', select: CABLE_SQL, required: ['code', 'cable_role', 'fiber_count'], createOnly: ['fiber_count', 'tube_count'],
    props: { code: { type: 'string', minLength: 1, maxLength: 64 }, cable_role: { type: 'string', enum: ['feeder', 'distribution', 'drop', 'patch'] },
      fiber_type: { type: 'string', enum: ['g652d', 'g657a1', 'g657a2', 'g655', 'other'] }, fiber_count: { type: 'integer', minimum: 1, maximum: 1728 }, tube_count: nullable({ type: 'integer', minimum: 1, maximum: 144 }),
      length_m: nullable({ type: 'number', minimum: 0, maximum: 1e7 }), attenuation_db_per_km: { type: 'number', minimum: 0, maximum: 5 }, a_node_id: nullable(UUID), b_node_id: nullable(UUID),
      install_method: nullable({ type: 'string', enum: ['aerial', 'duct', 'buried', 'indoor', 'other'] }), color_scheme: nullable({ type: 'string', maxLength: 32 }),
      route_geojson: nullable({ type: 'object', required: ['type', 'coordinates'], properties: { type: { const: 'LineString' }, coordinates: { type: 'array', minItems: 2, maxItems: 5000, items: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'number' } } } } }),
      tags: TAGS, custom: { type: 'object', maxProperties: 50 } },
    filters: { node_id: UUID, cable_role: { type: 'string', maxLength: 20 } },
    where: (q) => [q.node_id ? sql`(n.a_node_id = ${q.node_id} OR n.b_node_id = ${q.node_id})` : null, q.cable_role ? sql`n.cable_role = ${q.cable_role}` : null].filter((x): x is RawBuilder<unknown> => x !== null),
    sites: async (tx, b, cur) => [await nodeSite(tx, 'a_node_id' in b ? b.a_node_id : cur?.a_node_id), await nodeSite(tx, 'b_node_id' in b ? b.b_node_id : cur?.b_node_id)],
    async afterCreate(tx, id, b) {
      // One row per fibre, coloured by TIA-598 (12 per tube unless tube_count says otherwise).
      const count = b.fiber_count as number;
      const perTube = b.tube_count ? Math.ceil(count / (b.tube_count as number)) : 12;
      const nos = Array.from({ length: count }, (_, i) => i + 1);
      await sql`INSERT INTO odn.fiber (tenant_id, cable_id, fiber_no, tube_no, color)
        SELECT c.tenant_id, c.id, x.no, x.tube, x.color FROM odn.cable c, unnest(${nos}::int[], ${nos.map((n) => Math.ceil(n / perTube))}::int[], ${nos.map((n) => fiberColor(((n - 1) % perTube) + 1))}::text[]) AS x(no, tube, color)
        WHERE c.id = ${id}`.execute(tx);
    },
  },
];

const val = (v: unknown) => (Array.isArray(v) ? sql`${v}::text[]` : v !== null && typeof v === 'object' ? sql`${JSON.stringify(v)}::jsonb` : sql`${v}`);

/** odn:write on every site involved (tenant-wide when none is). */
export function checkSites(p: Principal, sites: (string | null)[]) {
  const set = [...new Set(sites)];
  for (const s of set.length ? set : [null]) assertOnSite(p, 'odn:write', s);
}

export function odnRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    for (const d of DEFS) {
      const load = async (tx: Tx, id: string, lock = false) => {
        const r = (await sql<Record<string, unknown> & { id: string; version: number }>`${d.select} WHERE n.id = ${id} ${lock ? sql`FOR UPDATE OF n` : sql``}`.execute(tx)).rows[0];
        if (!r) throw new Problem('not_found', `No such ${d.noun}.`);
        return r;
      };
      api.get(d.path, {
        config: { permission: 'odn:read' },
        schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, q: { type: 'string', maxLength: 100 }, ...d.filters } } },
      }, async (req) => {
        const p = principalOf(req);
        const q = req.query as Record<string, unknown> & { limit: number; cursor?: string; q?: string };
        const c = cursors.decode<{ code: string }>(q.cursor);
        const f = d.where(q);
        if (q.q) f.push(sql`n.code ILIKE ${'%' + q.q.replace(/[\\%_]/g, '\\$&') + '%'}`);
        if (c) f.push(sql`n.code > ${c.code}`);
        return db.tenant(p.tenantId, async (tx) => {
          const rows = (await sql<{ code: string }>`${d.select} WHERE ${f.length ? sql.join(f, sql` AND `) : sql`true`} ORDER BY n.code LIMIT ${q.limit + 1}`.execute(tx)).rows;
          return page(rows, q.limit, (r) => cursors.encode({ code: r.code }));
        });
      });
      api.get(`${d.path}/:id`, { config: { permission: 'odn:read' }, schema: { params: idParams() } }, async (req) => {
        const p = principalOf(req);
        return db.tenant(p.tenantId, async (tx) => {
          const r = await load(tx, (req.params as { id: string }).id);
          if (d.noun === 'cable') return { ...r, fiber_list: (await sql`SELECT id, fiber_no, tube_no, color, status FROM odn.fiber WHERE cable_id = ${r.id} ORDER BY fiber_no`.execute(tx)).rows };
          return r;
        });
      });
      api.post(d.path, {
        config: { permission: 'odn:write' },
        schema: { body: { type: 'object', additionalProperties: false, required: d.required, properties: d.props } },
      }, async (req, reply) => {
        const p = principalOf(req);
        const b = req.body as Record<string, unknown>;
        const r = await db.tenant(p.tenantId, async (tx) => {
          checkSites(p, await d.sites(tx, b, null));
          const keys = Object.keys(b);
          const id = (await sql<{ id: string }>`INSERT INTO ${sql.table(d.table)} (tenant_id, ${sql.join(keys.map((k) => sql.ref(k)))}) VALUES (${p.tenantId}, ${sql.join(keys.map((k) => val(b[k])))}) RETURNING id`.execute(tx)).rows[0]!.id;
          await d.afterCreate?.(tx, id, b);
          await auditInTx(req, tx, { action: `odn.${d.noun}.create`, targetType: `odn_${d.noun}`, targetId: id, metadata: { code: b.code } });
          return load(tx, id);
        });
        return reply.code(201).header('location', `/api/v1${d.path}/${r.id}`).send(r);
      });
      api.patch(`${d.path}/:id`, {
        config: { permission: 'odn:write' },
        schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: Object.fromEntries(Object.entries(d.props).filter(([k]) => !d.createOnly?.includes(k))) } },
      }, async (req) => {
        const p = principalOf(req);
        const b = req.body as Record<string, unknown>;
        return db.tenant(p.tenantId, async (tx) => {
          const cur = await load(tx, (req.params as { id: string }).id, true);
          checkSites(p, await d.sites(tx, b, cur));
          await sql`UPDATE ${sql.table(d.table)} SET ${sql.join(Object.keys(b).map((k) => sql`${sql.ref(k)} = ${val(b[k])}`))} WHERE id = ${cur.id}`.execute(tx);
          await auditInTx(req, tx, { action: `odn.${d.noun}.update`, targetType: `odn_${d.noun}`, targetId: cur.id, metadata: { fields: Object.keys(b) } });
          return load(tx, cur.id);
        });
      });
      api.delete(`${d.path}/:id`, { config: { permission: 'odn:write' }, schema: { params: idParams() } }, async (req, reply) => {
        const p = principalOf(req);
        await db.tenant(p.tenantId, async (tx) => {
          const cur = await load(tx, (req.params as { id: string }).id, true);
          checkSites(p, await d.sites(tx, {}, cur));
          if (d.noun === 'splitter' && (await sql`SELECT 1 FROM odn.tree_node t JOIN odn.tree_node c ON c.parent_id = t.id WHERE t.splitter_id = ${cur.id} LIMIT 1`.execute(tx)).rows.length) {
            throw new Problem('conflict', 'The splitter still feeds splitters or ONUs in the PON tree; move them first.');
          }
          await sql`DELETE FROM ${sql.table(d.table)} WHERE id = ${cur.id}`.execute(tx);
          await auditInTx(req, tx, { action: `odn.${d.noun}.delete`, targetType: `odn_${d.noun}`, targetId: cur.id, metadata: { code: cur.code } });
        });
        return reply.code(204).send();
      });
    }

    api.patch('/odn/fibers/:id', {
      config: { permission: 'odn:write' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { status: { type: 'string', enum: ['free', 'used', 'reserved', 'damaged'] }, color: { type: 'string', maxLength: 20 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const b = req.body as { status?: string; color?: string };
      return db.tenant(p.tenantId, async (tx) => {
        const f = (await sql<{ id: string; a_node_id: string | null; b_node_id: string | null }>`SELECT f.id, c.a_node_id, c.b_node_id FROM odn.fiber f JOIN odn.cable c ON c.id = f.cable_id WHERE f.id = ${(req.params as { id: string }).id} FOR UPDATE OF f`.execute(tx)).rows[0];
        if (!f) throw new Problem('not_found', 'No such fibre.');
        checkSites(p, [await nodeSite(tx, f.a_node_id), await nodeSite(tx, f.b_node_id)]);
        return (await sql`UPDATE odn.fiber SET status = coalesce(${b.status ?? null}, status), color = coalesce(${b.color ?? null}, color) WHERE id = ${f.id} RETURNING id, cable_id, fiber_no, tube_no, color, status`.execute(tx)).rows[0];
      });
    });

    // ---------------------------------------------------------------- PON tree
    /** The PON port and its OLT, checked against the caller's scope for perm. */
    const ponPort = async (tx: Tx, p: Principal, id: string, perm: 'odn:read' | 'odn:write') => {
      const r = (await sql<{ id: string; olt_id: string; site_id: string | null; name: string; olt_name: string; kind: string }>`SELECT pp.id, pp.olt_id, o.site_id, pp.name, o.name AS olt_name, pp.kind
        FROM inv.olt_port pp JOIN inv.olt o ON o.id = pp.olt_id WHERE pp.id = ${id} AND o.deleted_at IS NULL AND ${oltScope(p, 'olt:read', 'o')}`.execute(tx)).rows[0];
      if (!r) throw new Problem('not_found', 'No such PON port.');
      if (r.kind !== 'pon') throw new Problem('conflict', 'Only PON ports start a PON tree.');
      if (!canOnOlt(p, perm, { id: r.olt_id, site_id: r.site_id })) throw new Problem('permission_denied', `This needs the ${perm} permission for the PON port's OLT.`, { permission: perm });
      return r;
    };
    const rootOf = async (tx: Tx, tenantId: string, ponPortId: string) =>
      (await sql<{ id: string }>`INSERT INTO odn.tree_node (tenant_id, kind, pon_port_id) VALUES (${tenantId}, 'pon_port', ${ponPortId})
        ON CONFLICT (pon_port_id) DO UPDATE SET pon_port_id = excluded.pon_port_id RETURNING id`.execute(tx)).rows[0]!.id;

    const PARENT = { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: { type: 'string', enum: ['pon_port', 'splitter'] }, id: UUID } } as const;
    const ATTACH = { type: 'object', additionalProperties: false, required: ['parent'], properties: { parent: PARENT, parent_port_no: nullable({ type: 'integer', minimum: 1, maximum: 128 }) } } as const;

    /** Resolves the parent tree node; checks scope on the PON it belongs to. */
    const parentOf = async (tx: Tx, p: Principal, parent: { type: 'pon_port' | 'splitter'; id: string }) => {
      if (parent.type === 'pon_port') { const port = await ponPort(tx, p, parent.id, 'odn:write'); return { nodeId: await rootOf(tx, p.tenantId, port.id), ponPortId: port.id }; }
      const t = (await sql<{ id: string; root_pon_port_id: string }>`SELECT t.id, t.root_pon_port_id FROM odn.tree_node t WHERE t.splitter_id = ${parent.id}`.execute(tx)).rows[0];
      if (!t) throw new Problem('conflict', 'The parent splitter is not in a PON tree yet; attach it first.');
      await ponPort(tx, p, t.root_pon_port_id, 'odn:write');
      return { nodeId: t.id, ponPortId: t.root_pon_port_id };
    };

    for (const kind of ['splitter', 'onu'] as const) {
      api.put(`/odn/tree/${kind}s/:id`, { config: { permission: 'odn:write' }, schema: { params: idParams(), body: ATTACH } }, async (req) => {
        const p = principalOf(req);
        const id = (req.params as { id: string }).id;
        const b = req.body as { parent: { type: 'pon_port' | 'splitter'; id: string }; parent_port_no?: number | null };
        return db.tenant(p.tenantId, async (tx) => {
          if (kind === 'onu') {
            const u = (await sql<{ id: string; pon_port_id: string }>`SELECT u.id, u.pon_port_id FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id WHERE u.id = ${id} AND u.deleted_at IS NULL AND ${oltScope(p, 'onu:read', 'o')}`.execute(tx)).rows[0];
            if (!u) throw new Problem('not_found', 'No such ONU.');
          } else if (!(await sql`SELECT 1 FROM odn.splitter WHERE id = ${id}`.execute(tx)).rows.length) throw new Problem('not_found', 'No such splitter.');
          const parent = await parentOf(tx, p, b.parent);
          const cur = (await sql<{ id: string; root_pon_port_id: string }>`SELECT id, root_pon_port_id FROM odn.tree_node WHERE ${sql.ref(`${kind}_id`)} = ${id} FOR UPDATE`.execute(tx)).rows[0];
          if (cur) {
            await ponPort(tx, p, cur.root_pon_port_id, 'odn:write');
            await sql`UPDATE odn.tree_node SET parent_id = ${parent.nodeId}, parent_port_no = ${b.parent_port_no ?? null} WHERE id = ${cur.id}`.execute(tx);
          } else {
            await sql`INSERT INTO odn.tree_node (tenant_id, kind, ${sql.ref(`${kind}_id`)}, parent_id, parent_port_no) VALUES (${p.tenantId}, ${kind}, ${id}, ${parent.nodeId}, ${b.parent_port_no ?? null})`.execute(tx);
          }
          const node = (await sql<{ id: string; depth: number; root_pon_port_id: string }>`SELECT id, depth, root_pon_port_id FROM odn.tree_node WHERE ${sql.ref(`${kind}_id`)} = ${id}`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { action: `odn.tree.attach_${kind}`, targetType: kind === 'onu' ? 'onu' : 'odn_splitter', targetId: id, metadata: { parent: b.parent, parent_port_no: b.parent_port_no ?? null } });
          await emit(tx, { tenantId: p.tenantId, type: 'odn.tree_changed', subjectType: 'pon_port', subjectId: node.root_pon_port_id, data: { pon_port_id: node.root_pon_port_id, [`${kind}_id`]: id, action: 'attached' } });
          return { tree_node_id: node.id, depth: node.depth, pon_port_id: node.root_pon_port_id, parent: b.parent, parent_port_no: b.parent_port_no ?? null };
        });
      });
      api.delete(`/odn/tree/${kind}s/:id`, { config: { permission: 'odn:write' }, schema: { params: idParams() } }, async (req, reply) => {
        const p = principalOf(req);
        const id = (req.params as { id: string }).id;
        await db.tenant(p.tenantId, async (tx) => {
          const cur = (await sql<{ id: string; root_pon_port_id: string }>`SELECT id, root_pon_port_id FROM odn.tree_node WHERE ${sql.ref(`${kind}_id`)} = ${id} FOR UPDATE`.execute(tx)).rows[0];
          if (!cur) throw new Problem('not_found', `The ${kind === 'onu' ? 'ONU' : 'splitter'} is not in a PON tree.`);
          await ponPort(tx, p, cur.root_pon_port_id, 'odn:write');
          if ((await sql`SELECT 1 FROM odn.tree_node WHERE parent_id = ${cur.id} LIMIT 1`.execute(tx)).rows.length) throw new Problem('conflict', 'The splitter still feeds splitters or ONUs; move them first.');
          await sql`DELETE FROM odn.tree_node WHERE id = ${cur.id}`.execute(tx);
          await auditInTx(req, tx, { action: `odn.tree.detach_${kind}`, targetType: kind === 'onu' ? 'onu' : 'odn_splitter', targetId: id });
          await emit(tx, { tenantId: p.tenantId, type: 'odn.tree_changed', subjectType: 'pon_port', subjectId: cur.root_pon_port_id, data: { pon_port_id: cur.root_pon_port_id, [`${kind}_id`]: id, action: 'detached' } });
        });
        return reply.code(204).send();
      });
    }

    api.get('/odn/tree', {
      config: { permission: 'odn:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, required: ['pon_port_id'], properties: { pon_port_id: UUID } } },
    }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const port = await ponPort(tx, p, (req.query as { pon_port_id: string }).pon_port_id, 'odn:read');
        const rows = (await sql<{ id: string; kind: string; parent_id: string | null; parent_port_no: number | null; depth: number; splitter: Record<string, unknown> | null; onu: Record<string, unknown> | null }>`
          SELECT t.id, t.kind, t.parent_id, t.parent_port_no, t.depth,
            CASE WHEN t.splitter_id IS NULL THEN NULL ELSE (SELECT jsonb_build_object('id', s.id, 'code', s.code, 'ratio_out', s.ratio_out, 'node_id', s.node_id, 'insertion_loss_db', s.insertion_loss_db) FROM odn.splitter s WHERE s.id = t.splitter_id) END AS splitter,
            CASE WHEN t.onu_id IS NULL THEN NULL ELSE (SELECT jsonb_build_object('id', u.id, 'serial_number', u.serial_number, 'external_ref', u.external_ref, 'oper_state', u.oper_state, 'pon_port_id', u.pon_port_id,
              'onu_rx_dbm', l.onu_rx_dbm, 'olt_rx_dbm', l.olt_rx_dbm) FROM inv.onu u LEFT JOIN tel.onu_latest l ON l.onu_id = u.id WHERE u.id = t.onu_id) END AS onu
          FROM odn.tree_node t WHERE t.root_pon_port_id = ${port.id} ORDER BY t.depth, t.parent_port_no NULLS LAST, t.id`.execute(tx)).rows;
        type N = (typeof rows)[number] & { children: N[]; summary?: { onus: number; down: number } };
        const byId = new Map<string, N>(rows.map((r) => [r.id, { ...r, children: [] }]));
        let root: N | null = null;
        for (const n of byId.values()) { if (n.parent_id) byId.get(n.parent_id)?.children.push(n); else root = n; }
        const down = new Set(['los', 'dying_gasp', 'power_off', 'offline']);
        const sum = (n: N): { onus: number; down: number } => {
          if (n.kind === 'onu') return { onus: 1, down: down.has(String(n.onu?.oper_state)) ? 1 : 0 };
          const s = n.children.map(sum).reduce((a, b) => ({ onus: a.onus + b.onus, down: a.down + b.down }), { onus: 0, down: 0 });
          n.summary = s;
          return s;
        };
        if (root) sum(root);
        const undocumented = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM inv.onu u WHERE u.pon_port_id = ${port.id} AND u.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM odn.tree_node t WHERE t.onu_id = u.id)`.execute(tx)).rows[0]!.n;
        return { pon_port: { id: port.id, name: port.name, olt_id: port.olt_id, olt_name: port.olt_name }, tree: root, undocumented_onus: undocumented };
      });
    });

    api.get('/onus/:id/optical-path', { config: { permission: 'odn:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const u = (await sql<{ id: string }>`SELECT u.id FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id WHERE u.id = ${(req.params as { id: string }).id} AND u.deleted_at IS NULL AND ${oltScope(p, 'onu:read', 'o')}`.execute(tx)).rows[0];
        if (!u) throw new Problem('not_found', 'No such ONU.');
        return opticalPath(tx, u.id);
      });
    });

    api.get('/odn/mismatches', { config: { permission: 'odn:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA } } } }, async (req) => {
      const p = principalOf(req);
      const lim = (req.query as { limit: number }).limit;
      return db.tenant(p.tenantId, async (tx) => ({ data: (await sql`SELECT m.onu_id, u.serial_number, u.external_ref, m.reported_pon_port_id, rp.name AS reported_pon_port, m.documented_pon_port_id, dp.name AS documented_pon_port
          FROM odn.v_onu_tree_mismatch m JOIN inv.onu u ON u.id = m.onu_id JOIN inv.olt o ON o.id = u.olt_id
          LEFT JOIN inv.olt_port rp ON rp.id = m.reported_pon_port_id LEFT JOIN inv.olt_port dp ON dp.id = m.documented_pon_port_id
          WHERE ${oltScope(p, 'onu:read', 'o')} ORDER BY u.serial_number LIMIT ${lim}`.execute(tx)).rows }));
    });
  };
}
