/**
 * The physical plant (FR-INV-021, FR-ODN-004, FC-P10-002): ports of ODFs and
 * patch panels, fibre-to-fibre splices in closures, and the trace of a
 * fibre through splices to the ports it ends on.
 *
 * A fibre has two ends, at its cable's a- and b-node. At each end it is
 * either spliced to one other fibre or terminated on one panel port, never
 * both (D144). Splicing or terminating a free fibre marks it used; undoing
 * it leaves the status for the planner to set.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { LIMIT_SCHEMA } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { idParams, UUID } from '../iam/http.ts';
import { canOnOlt } from '../inventory/scope.ts';
import { CONNECTOR_DB, SPLICE_DB } from './loss.ts';
import { checkSites, nodeSite } from './routes.ts';

/** Node kinds that hold patch panels. Poles, manholes, handholes and closures do not. */
export const PANEL_KINDS = ['odf', 'cabinet', 'fdt', 'fat', 'building', 'other'] as const;
const CONNECTORS = ['sc_apc', 'sc_upc', 'lc_apc', 'lc_upc', 'fc_upc', 'other'] as const;
const nullable = <T extends object>(s: T) => ({ ...s, type: [(s as { type: string }).type, 'null'] });

const FIBRE = (alias: string) => sql`(SELECT jsonb_build_object('id', f.id, 'cable_id', c.id, 'cable_code', c.code, 'fiber_no', f.fiber_no, 'tube_no', f.tube_no, 'color', f.color, 'status', f.status)
  FROM odn.fiber f JOIN odn.cable c ON c.id = f.cable_id WHERE f.id = ${sql.ref(alias)})`;
const PORT_SQL = sql`SELECT p.id, p.node_id, p.panel, p.port_no, p.connector, p.status, p.label, p.fiber_id, ${FIBRE('p.fiber_id')} AS fiber,
    p.olt_port_id, (SELECT jsonb_build_object('id', pp.id, 'name', pp.name, 'olt_id', o.id, 'olt_name', o.name) FROM inv.olt_port pp JOIN inv.olt o ON o.id = pp.olt_id WHERE pp.id = p.olt_port_id) AS olt_port
  FROM odn.odf_port p`;
const SPLICE_SQL = sql`SELECT s.id, s.node_id, n.code AS node_code, s.fiber_a_id, ${FIBRE('s.fiber_a_id')} AS fiber_a, s.fiber_b_id, ${FIBRE('s.fiber_b_id')} AS fiber_b,
    s.loss_db::float8 AS loss_db, s.spliced_at, s.technician_id, t.name AS technician_name, s.notes, s.created_at
  FROM odn.splice s JOIN odn.node n ON n.id = s.node_id LEFT JOIN inv.technician t ON t.id = s.technician_id`;

type FibreRow = { id: string; fiber_no: number; tube_no: number | null; color: string | null; status: string; cable_id: string; cable_code: string; a_node_id: string | null; b_node_id: string | null; length_m: number | null; attenuation_db_per_km: number };
const fibre = async (tx: Tx, id: string, lock = false) => {
  const f = (await sql<FibreRow>`SELECT f.id, f.fiber_no, f.tube_no, f.color, f.status, f.cable_id, c.code AS cable_code, c.a_node_id, c.b_node_id, c.length_m::float8 AS length_m, c.attenuation_db_per_km::float8 AS attenuation_db_per_km
    FROM odn.fiber f JOIN odn.cable c ON c.id = f.cable_id WHERE f.id = ${id} ${lock ? sql`FOR UPDATE OF f` : sql``}`.execute(tx)).rows[0];
  if (!f) throw new Problem('not_found', 'No such fibre.');
  return f;
};
const node = async (tx: Tx, id: string) => {
  const n = (await sql<{ id: string; kind: string; code: string; site_id: string | null }>`SELECT id, kind, code, site_id FROM odn.node WHERE id = ${id}`.execute(tx)).rows[0];
  if (!n) throw new Problem('not_found', 'No such node.');
  return n;
};
const one = async <T>(q: Promise<{ rows: T[] }>, what: string) => { const r = (await q).rows[0]; if (!r) throw new Problem('not_found', `No such ${what}.`); return r; };

/** The fibre end at this node is free: its cable ends here and it is neither spliced nor terminated here (D144). */
async function assertFreeEnd(tx: Tx, f: FibreRow, nodeId: string, except: { splice?: string; port?: string } = {}) {
  if (f.a_node_id !== nodeId && f.b_node_id !== nodeId) throw new Problem('conflict', `Cable ${f.cable_code} does not end at this node; set its a- or b-node first.`, { fiber_id: f.id });
  const s = (await sql`SELECT 1 FROM odn.splice WHERE node_id = ${nodeId} AND ${f.id} IN (fiber_a_id, fiber_b_id) AND id IS DISTINCT FROM ${except.splice ?? null}`.execute(tx)).rows.length;
  if (s) throw new Problem('conflict', `Fibre ${f.cable_code}/${f.fiber_no} is already spliced at this node.`, { fiber_id: f.id });
  const p = (await sql`SELECT 1 FROM odn.odf_port WHERE node_id = ${nodeId} AND fiber_id = ${f.id} AND id IS DISTINCT FROM ${except.port ?? null}`.execute(tx)).rows.length;
  if (p) throw new Problem('conflict', `Fibre ${f.cable_code}/${f.fiber_no} is already terminated on a port at this node.`, { fiber_id: f.id });
}
const markUsed = (tx: Tx, ids: string[]) => sql`UPDATE odn.fiber SET status = 'used' WHERE id = ANY(${ids}::uuid[]) AND status = 'free'`.execute(tx);

type Step = { kind: 'fiber'; fiber: FibreRow } | { kind: 'splice'; node_id: string; splice_id: string; loss_db: number | null } | { kind: 'odf_port'; node_id: string; port: Record<string, unknown> } | { kind: 'end'; node_id: string | null; reason: 'open' | 'unplaced' | 'loop' | 'limit' };

/** Follows a fibre out of one end, through splices, to a port or an open end. */
async function walk(tx: Tx, start: FibreRow, from: string | null, seen: Set<string>): Promise<Step[]> {
  const out: Step[] = [];
  let f = start, at = from;
  for (let i = 0; i < 256; i++) {
    if (!at) { out.push({ kind: 'end', node_id: null, reason: 'unplaced' }); return out; }
    const port = (await sql<Record<string, unknown>>`${PORT_SQL} WHERE p.node_id = ${at} AND p.fiber_id = ${f.id} LIMIT 1`.execute(tx)).rows[0];
    if (port) { out.push({ kind: 'odf_port', node_id: at, port }); return out; }
    const s = (await sql<{ id: string; other: string; loss_db: number | null }>`SELECT id, CASE WHEN fiber_a_id = ${f.id} THEN fiber_b_id ELSE fiber_a_id END AS other, loss_db::float8 AS loss_db
      FROM odn.splice WHERE node_id = ${at} AND ${f.id} IN (fiber_a_id, fiber_b_id) LIMIT 1`.execute(tx)).rows[0];
    if (!s) { out.push({ kind: 'end', node_id: at, reason: 'open' }); return out; }
    if (seen.has(s.other)) { out.push({ kind: 'end', node_id: at, reason: 'loop' }); return out; }
    seen.add(s.other);
    const g = await fibre(tx, s.other);
    out.push({ kind: 'splice', node_id: at, splice_id: s.id, loss_db: s.loss_db }, { kind: 'fiber', fiber: g });
    at = g.a_node_id === at ? g.b_node_id : g.a_node_id;
    f = g;
  }
  out.push({ kind: 'end', node_id: at, reason: 'limit' });
  return out;
}

export function plantRoutes(db: Database) {
  return async (api: FastifyInstance) => {
    /** Writes need odn:write on the node's site. */
    const writableNode = async (tx: Tx, p: Principal, id: string) => { const n = await node(tx, id); checkSites(p, [n.site_id]); return n; };

    // ------------------------------------------------------------- ODF ports
    api.get('/odn/odf-ports', {
      config: { permission: 'odn:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, required: ['node_id'], properties: { node_id: UUID, panel: { type: 'string', maxLength: 32 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { node_id: string; panel?: string };
      return db.tenant(p.tenantId, async (tx) => {
        await node(tx, q.node_id);
        return { data: (await sql`${PORT_SQL} WHERE p.node_id = ${q.node_id} ${q.panel ? sql`AND p.panel = ${q.panel}` : sql``} ORDER BY p.panel, p.port_no`.execute(tx)).rows };
      });
    });
    api.post('/odn/odf-ports', {
      config: { permission: 'odn:write' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['node_id', 'count'], properties: {
        node_id: UUID, panel: { type: 'string', minLength: 1, maxLength: 32, default: '1' }, count: { type: 'integer', minimum: 1, maximum: 288 },
        first_port_no: { type: 'integer', minimum: 1, maximum: 1000, default: 1 }, connector: { type: 'string', enum: CONNECTORS } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as { node_id: string; panel: string; count: number; first_port_no: number; connector?: string };
      if (b.first_port_no + b.count - 1 > 1000) throw new Problem('validation_failed', 'Port numbers stop at 1000.', { errors: [{ path: '/count', code: 'too_many', message: 'beyond port 1000' }] });
      const r = await db.tenant(p.tenantId, async (tx) => {
        const n = await writableNode(tx, p, b.node_id);
        if (!(PANEL_KINDS as readonly string[]).includes(n.kind)) throw new Problem('conflict', `A ${n.kind} holds no patch panel; ports go on ${PANEL_KINDS.join(', ')} nodes.`);
        const nos = Array.from({ length: b.count }, (_, i) => b.first_port_no + i);
        const taken = (await sql<{ port_no: number }>`SELECT port_no FROM odn.odf_port WHERE node_id = ${n.id} AND panel = ${b.panel} AND port_no = ANY(${nos}::int[]) ORDER BY port_no LIMIT 5`.execute(tx)).rows;
        if (taken.length) throw new Problem('conflict', `Panel ${b.panel} already has port ${taken.map((t) => t.port_no).join(', ')}.`);
        const ids = (await sql<{ id: string }>`INSERT INTO odn.odf_port (tenant_id, node_id, panel, port_no, connector) SELECT ${p.tenantId}, ${n.id}, ${b.panel}, x, ${b.connector ?? null} FROM unnest(${nos}::int[]) AS x RETURNING id`.execute(tx)).rows.map((x) => x.id);
        await auditInTx(req, tx, { action: 'odn.odf_port.create', targetType: 'odn_node', targetId: n.id, metadata: { panel: b.panel, ports: `${nos[0]}-${nos.at(-1)}` } });
        return (await sql`${PORT_SQL} WHERE p.id = ANY(${ids}::uuid[]) ORDER BY p.port_no`.execute(tx)).rows;
      });
      return reply.code(201).send({ data: r });
    });
    api.patch('/odn/odf-ports/:id', {
      config: { permission: 'odn:write' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
        label: nullable({ type: 'string', maxLength: 120 }), connector: nullable({ type: 'string', enum: CONNECTORS }), status: { type: 'string', enum: ['free', 'used', 'reserved', 'damaged'] },
        fiber_id: nullable(UUID), olt_port_id: nullable(UUID) } } },
    }, async (req) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as { label?: string | null; connector?: string | null; status?: string; fiber_id?: string | null; olt_port_id?: string | null };
      return db.tenant(p.tenantId, async (tx) => {
        const cur = await one(sql<{ id: string; node_id: string; fiber_id: string | null; olt_port_id: string | null; status: string }>`SELECT id, node_id, fiber_id, olt_port_id, status FROM odn.odf_port WHERE id = ${id} FOR UPDATE`.execute(tx), 'ODF port');
        await writableNode(tx, p, cur.node_id);
        if (b.fiber_id) await assertFreeEnd(tx, await fibre(tx, b.fiber_id, true), cur.node_id, { port: cur.id });
        if (b.olt_port_id) {
          const op = await one(sql<{ olt_id: string; site_id: string | null }>`SELECT pp.olt_id, o.site_id FROM inv.olt_port pp JOIN inv.olt o ON o.id = pp.olt_id WHERE pp.id = ${b.olt_port_id} AND o.deleted_at IS NULL`.execute(tx), 'OLT port');
          if (!canOnOlt(p, 'odn:write', { id: op.olt_id, site_id: op.site_id })) throw new Problem('permission_denied', "This needs the odn:write permission for the OLT port's OLT.", { permission: 'odn:write' });
          if ((await sql`SELECT 1 FROM odn.odf_port WHERE olt_port_id = ${b.olt_port_id} AND id <> ${cur.id}`.execute(tx)).rows.length) throw new Problem('conflict', 'That OLT port is already patched to another panel port.');
        }
        const fiber = 'fiber_id' in b ? b.fiber_id ?? null : cur.fiber_id, olt = 'olt_port_id' in b ? b.olt_port_id ?? null : cur.olt_port_id;
        // Connecting something to a free port uses it, disconnecting everything from a used port frees it, unless the status is given.
        const status = b.status ?? (fiber || olt ? (cur.status === 'free' ? 'used' : cur.status) : (cur.status === 'used' ? 'free' : cur.status));
        await sql`UPDATE odn.odf_port SET label = ${'label' in b ? b.label ?? null : sql`label`}, connector = ${'connector' in b ? b.connector ?? null : sql`connector`},
          fiber_id = ${fiber}, olt_port_id = ${olt}, status = ${status} WHERE id = ${cur.id}`.execute(tx);
        if (b.fiber_id) await markUsed(tx, [b.fiber_id]);
        await auditInTx(req, tx, { action: 'odn.odf_port.update', targetType: 'odn_odf_port', targetId: cur.id, metadata: { fields: Object.keys(b) } });
        return (await sql`${PORT_SQL} WHERE p.id = ${cur.id}`.execute(tx)).rows[0];
      });
    });
    api.delete('/odn/odf-ports/:id', { config: { permission: 'odn:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      await db.tenant(p.tenantId, async (tx) => {
        const cur = await one(sql<{ id: string; node_id: string; panel: string; port_no: number }>`SELECT id, node_id, panel, port_no FROM odn.odf_port WHERE id = ${(req.params as { id: string }).id} FOR UPDATE`.execute(tx), 'ODF port');
        await writableNode(tx, p, cur.node_id);
        await sql`DELETE FROM odn.odf_port WHERE id = ${cur.id}`.execute(tx);
        await auditInTx(req, tx, { action: 'odn.odf_port.delete', targetType: 'odn_odf_port', targetId: cur.id, metadata: { panel: cur.panel, port_no: cur.port_no } });
      });
      return reply.code(204).send();
    });

    // --------------------------------------------------------------- splices
    const SPLICE_PROPS = { loss_db: nullable({ type: 'number', minimum: 0, maximum: 10 }), spliced_at: nullable({ type: 'string', format: 'date-time' }),
      technician_id: nullable(UUID), notes: nullable({ type: 'string', maxLength: 500 }) } as const;
    api.get('/odn/splices', {
      config: { permission: 'odn:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, minProperties: 1, properties: { node_id: UUID, fiber_id: UUID, cable_id: UUID, limit: { ...LIMIT_SCHEMA, default: 500 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { node_id?: string; fiber_id?: string; cable_id?: string; limit: number };
      const f = [q.node_id ? sql`s.node_id = ${q.node_id}` : null, q.fiber_id ? sql`${q.fiber_id} IN (s.fiber_a_id, s.fiber_b_id)` : null,
        q.cable_id ? sql`EXISTS (SELECT 1 FROM odn.fiber x WHERE x.id IN (s.fiber_a_id, s.fiber_b_id) AND x.cable_id = ${q.cable_id})` : null].filter((x) => x !== null);
      if (!f.length) throw new Problem('validation_failed', 'Filter by node_id, fiber_id or cable_id.', { errors: [{ path: '/node_id', code: 'required', message: 'one filter is required' }] });
      return db.tenant(p.tenantId, async (tx) => ({ data: (await sql`${SPLICE_SQL} WHERE ${sql.join(f, sql` AND `)} ORDER BY n.code, s.created_at, s.id LIMIT ${q.limit}`.execute(tx)).rows }));
    });
    api.post('/odn/splices', {
      config: { permission: 'odn:write' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['node_id', 'fiber_a_id', 'fiber_b_id'], properties: { node_id: UUID, fiber_a_id: UUID, fiber_b_id: UUID, ...SPLICE_PROPS } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as { node_id: string; fiber_a_id: string; fiber_b_id: string; loss_db?: number | null; spliced_at?: string | null; technician_id?: string | null; notes?: string | null };
      if (b.fiber_a_id === b.fiber_b_id) throw new Problem('validation_failed', 'A fibre is not spliced to itself.', { errors: [{ path: '/fiber_b_id', code: 'same_fiber', message: 'must differ from fiber_a_id' }] });
      const r = await db.tenant(p.tenantId, async (tx) => {
        const n = await writableNode(tx, p, b.node_id);
        // Lock both fibres in a fixed order so two splices on the same fibre serialise.
        const [x, y] = [b.fiber_a_id, b.fiber_b_id].sort();
        const fx = await fibre(tx, x!, true), fy = await fibre(tx, y!, true);
        for (const f of [fx, fy]) await assertFreeEnd(tx, f, n.id);
        const id = (await sql<{ id: string }>`INSERT INTO odn.splice (tenant_id, node_id, fiber_a_id, fiber_b_id, loss_db, spliced_at, technician_id, notes)
          VALUES (${p.tenantId}, ${n.id}, ${b.fiber_a_id}, ${b.fiber_b_id}, ${b.loss_db ?? null}, ${b.spliced_at ?? null}, ${b.technician_id ?? null}, ${b.notes ?? null}) RETURNING id`.execute(tx)).rows[0]!.id;
        await markUsed(tx, [fx.id, fy.id]);
        await auditInTx(req, tx, { action: 'odn.splice.create', targetType: 'odn_splice', targetId: id, metadata: { node: n.code, a: `${fx.cable_code}/${fx.fiber_no}`, b: `${fy.cable_code}/${fy.fiber_no}` } });
        return (await sql<{ id: string }>`${SPLICE_SQL} WHERE s.id = ${id}`.execute(tx)).rows[0]!;
      });
      return reply.code(201).send(r);
    });
    api.patch('/odn/splices/:id', {
      config: { permission: 'odn:write' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: SPLICE_PROPS } },
    }, async (req) => {
      const p = principalOf(req);
      const b = req.body as Record<string, unknown>;
      return db.tenant(p.tenantId, async (tx) => {
        const cur = await one(sql<{ id: string; node_id: string }>`SELECT id, node_id FROM odn.splice WHERE id = ${(req.params as { id: string }).id} FOR UPDATE`.execute(tx), 'splice');
        await writableNode(tx, p, cur.node_id);
        await sql`UPDATE odn.splice SET ${sql.join(Object.keys(b).map((k) => sql`${sql.ref(k)} = ${b[k] ?? null}`))} WHERE id = ${cur.id}`.execute(tx);
        await auditInTx(req, tx, { action: 'odn.splice.update', targetType: 'odn_splice', targetId: cur.id, metadata: { fields: Object.keys(b) } });
        return (await sql`${SPLICE_SQL} WHERE s.id = ${cur.id}`.execute(tx)).rows[0];
      });
    });
    api.delete('/odn/splices/:id', { config: { permission: 'odn:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      await db.tenant(p.tenantId, async (tx) => {
        const cur = await one(sql<{ id: string; node_id: string }>`SELECT id, node_id FROM odn.splice WHERE id = ${(req.params as { id: string }).id} FOR UPDATE`.execute(tx), 'splice');
        await writableNode(tx, p, cur.node_id);
        await sql`DELETE FROM odn.splice WHERE id = ${cur.id}`.execute(tx);
        await auditInTx(req, tx, { action: 'odn.splice.delete', targetType: 'odn_splice', targetId: cur.id });
      });
      return reply.code(204).send();
    });

    // ----------------------------------------------------------- fibre trace
    api.get('/odn/fibers/:id/trace', { config: { permission: 'odn:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const f = await fibre(tx, (req.params as { id: string }).id);
        const seen = new Set([f.id]);
        const toA = await walk(tx, f, f.a_node_id, seen), toB = await walk(tx, f, f.b_node_id, seen);
        const steps = [...toA.reverse(), { kind: 'fiber' as const, fiber: f }, ...toB];
        const codes = new Map((await sql<{ id: string; code: string }>`SELECT id, code FROM odn.node WHERE id = ANY(${[...new Set(steps.flatMap((s) => ('node_id' in s && s.node_id ? [s.node_id] : [])))]}::uuid[])`.execute(tx)).rows.map((r) => [r.id, r.code]));
        // A fibre's cable length counts once even when it appears on both sides of a loop.
        const cables = new Map<string, FibreRow>();
        let spliceLoss = 0, splices = 0, ports = 0;
        for (const s of steps) {
          if (s.kind === 'fiber') cables.set(s.fiber.cable_id, s.fiber);
          if (s.kind === 'splice') { splices++; spliceLoss += s.loss_db ?? SPLICE_DB; }
          if (s.kind === 'odf_port') ports++;
        }
        const lengthM = [...cables.values()].reduce((a, c) => a + (c.length_m ?? 0), 0);
        const fibreLoss = [...cables.values()].reduce((a, c) => a + ((c.length_m ?? 0) / 1000) * c.attenuation_db_per_km, 0);
        const round = (n: number) => Math.round(n * 100) / 100;
        const view = (f: FibreRow) => ({ id: f.id, cable_id: f.cable_id, cable_code: f.cable_code, fiber_no: f.fiber_no, tube_no: f.tube_no, color: f.color, status: f.status, length_m: f.length_m });
        return {
          fiber: view(f),
          path: steps.map((s) => (s.kind === 'fiber' ? { kind: s.kind, fiber: view(s.fiber) } : { ...s, node_code: s.node_id ? codes.get(s.node_id) ?? null : null })),
          ends: [steps[0], steps.at(-1)].map((s) => (s && s.kind === 'odf_port' ? 'odf_port' : s && s.kind === 'end' ? s.reason : 'open')),
          splices, length_m: Math.round(lengthM),
          estimated_loss_db: round(fibreLoss + spliceLoss + ports * CONNECTOR_DB),
        };
      });
    });
  };
}
