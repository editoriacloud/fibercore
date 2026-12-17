/**
 * Stock (FR-INV-021…025, FC-P10-002): technicians, warehouses, stock items
 * and the movement ledger. An item is serialised (one ONU, one SFP, by
 * serial) or a quantity of one SKU in one place (drop cable, connectors).
 * Every change of place, status or quantity is a movement (D142); where an
 * item is follows from its status (D143). Stock is a tenant-wide ledger in
 * this release: stock permissions must be granted tenant-wide (D146).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { etag, idParams, ifMatch, UUID } from '../iam/http.ts';
import type { Permission } from '../iam/permissions.ts';
import { normalizeSerial } from './models.ts';
import { assertTenantWide, oltScope } from './scope.ts';

export const ITEM_TYPES = ['onu', 'sfp', 'splitter', 'cable', 'connector', 'other'] as const;
export const MOVEMENTS = ['receive', 'transfer', 'issue', 'return', 'install', 'rma', 'scrap'] as const;
type Movement = (typeof MOVEMENTS)[number];
type Status = 'in_stock' | 'issued' | 'installed' | 'rma' | 'scrapped';
export type Actor = { type: string; id: string | null };

/** Which statuses each movement starts from, for serialised and quantity stock (D143). */
const FROM: Record<Exclude<Movement, 'receive'>, { serial: Status[]; bulk: Status[]; to: Status }> = {
  transfer: { serial: ['in_stock'], bulk: ['in_stock'], to: 'in_stock' },
  issue: { serial: ['in_stock'], bulk: ['in_stock'], to: 'issued' },
  return: { serial: ['issued', 'installed', 'rma'], bulk: ['issued'], to: 'in_stock' },
  install: { serial: ['in_stock', 'issued'], bulk: ['in_stock', 'issued'], to: 'installed' },
  rma: { serial: ['in_stock', 'issued', 'installed'], bulk: [], to: 'rma' },
  scrap: { serial: ['in_stock', 'issued', 'installed', 'rma'], bulk: ['in_stock', 'issued'], to: 'scrapped' },
};

const nullable = <T extends object>(s: T) => ({ ...s, type: [(s as { type: string }).type, 'null'] });
const TEXT = (max: number) => ({ type: 'string', minLength: 1, maxLength: max }) as const;
const escapeLike = (s: string) => '%' + s.replace(/[\\%_]/g, '\\$&') + '%';
const actorOf = (p: Principal): Actor => ({ type: p.type, id: p.id });

/** Stock lives at tenant level; a site- or OLT-scoped stock grant is refused rather than half-applied (D146). */
function tenantWide(req: FastifyRequest, perm: Permission) {
  const p = principalOf(req);
  assertTenantWide(p, perm);
  return p;
}

const TECH_SQL = sql`SELECT t.id, t.name, t.phone, t.user_id, u.display_name AS user_name, t.active, t.notes,
    (SELECT count(*)::int FROM inv.stock_item i WHERE i.technician_id = t.id) AS items_held, t.created_at
  FROM inv.technician t LEFT JOIN iam.user u ON u.id = t.user_id`;
const WAREHOUSE_SQL = sql`SELECT w.id, w.name, w.site_id, s.name AS site_name,
    (SELECT jsonb_build_object('items', count(*)::int, 'serialised', count(*) FILTER (WHERE i.serial_number IS NOT NULL)::int, 'quantity', coalesce(sum(i.quantity), 0)::int)
       FROM inv.stock_item i WHERE i.warehouse_id = w.id) AS stock, w.created_at
  FROM inv.warehouse w LEFT JOIN inv.site s ON s.id = w.site_id`;
const ITEM_SQL = sql`SELECT i.id, i.item_type, i.sku, i.serial_number, i.quantity, i.status, i.onu_model_id, m.vendor || ' ' || m.model AS onu_model,
    i.warehouse_id, w.name AS warehouse_name, i.technician_id, t.name AS technician_name, i.installed_ref,
    CASE WHEN i.installed_ref IS NULL THEN NULL WHEN i.item_type = 'onu' THEN (SELECT jsonb_build_object('type', 'onu', 'id', u.id, 'serial_number', u.serial_number, 'external_ref', u.external_ref) FROM inv.onu u WHERE u.id = i.installed_ref)
      WHEN i.item_type = 'sfp' THEN (SELECT jsonb_build_object('type', 'sfp_module', 'id', sm.id, 'olt_id', pp.olt_id, 'port', pp.name) FROM inv.sfp_module sm LEFT JOIN inv.olt_port pp ON pp.id = sm.olt_port_id WHERE sm.id = i.installed_ref) END AS installed_on,
    i.notes, i.created_at, i.updated_at, i.version
  FROM inv.stock_item i LEFT JOIN inv.warehouse w ON w.id = i.warehouse_id LEFT JOIN inv.technician t ON t.id = i.technician_id LEFT JOIN inv.onu_model m ON m.id = i.onu_model_id`;
const MOVE_SQL = sql`SELECT mv.id, mv.type, mv.stock_item_id, mv.to_stock_item_id, i.item_type, i.sku, i.serial_number, mv.quantity, mv.from_status, mv.to_status,
    mv.from_warehouse_id, fw.name AS from_warehouse_name, mv.to_warehouse_id, tw.name AS to_warehouse_name,
    mv.from_technician_id, ft.name AS from_technician_name, mv.to_technician_id, tt.name AS to_technician_name,
    mv.installed_ref, mv.reference, mv.note, mv.automatic, mv.actor_type, mv.actor_id, mv.occurred_at
  FROM inv.stock_movement mv JOIN inv.stock_item i ON i.id = mv.stock_item_id
  LEFT JOIN inv.warehouse fw ON fw.id = mv.from_warehouse_id LEFT JOIN inv.warehouse tw ON tw.id = mv.to_warehouse_id
  LEFT JOIN inv.technician ft ON ft.id = mv.from_technician_id LEFT JOIN inv.technician tt ON tt.id = mv.to_technician_id`;

type ItemRow = { id: string; item_type: string; sku: string; serial_number: string | null; quantity: number; status: Status; onu_model_id: string | null; warehouse_id: string | null; technician_id: string | null; installed_ref: string | null; version: number };

async function one<T>(q: Promise<{ rows: T[] }>, what: string): Promise<T> {
  const r = (await q).rows[0];
  if (!r) throw new Problem('not_found', `No such ${what}.`);
  return r;
}
const loadItem = (tx: Tx, id: string) => one(sql<Record<string, unknown> & { id: string; version: number }>`${ITEM_SQL} WHERE i.id = ${id}`.execute(tx), 'stock item');

/** Serial numbers are stored as the device reports them: GPON serials in vendor form, others trimmed and upper-cased. */
function serialFor(type: string, s: string): string {
  if (type !== 'onu') return s.trim().toUpperCase();
  const v = normalizeSerial(s);
  if (!v) throw new Problem('validation_failed', `"${s}" is not a GPON serial number.`, { errors: [{ path: '/serial_number', code: 'invalid_serial', message: 'expected e.g. HWTC1A2B3C4D' }] });
  return v;
}
const requireField = (ok: unknown, field: string, why: string) => {
  if (ok === undefined || ok === null) throw new Problem('validation_failed', why, { errors: [{ path: `/${field}`, code: 'required', message: why }] });
};

interface MoveIn { type: Movement; stock_item_id?: string; quantity?: number; warehouse_id?: string; technician_id?: string; onu_id?: string; reference?: string; note?: string }
type ReceiveLine = { item_type: string; sku: string; serial_number?: string; quantity?: number; onu_model_id?: string | null; notes?: string };

async function record(tx: Tx, tenantId: string, m: { type: Movement; item: string; toItem?: string | null; quantity: number; from: Partial<ItemRow> | null; to: { status: Status; warehouse_id?: string | null; technician_id?: string | null };
  installedRef?: string | null; reference?: string | null; note?: string | null; automatic?: boolean; actor: Actor }) {
  return (await sql<{ id: string }>`INSERT INTO inv.stock_movement (tenant_id, type, stock_item_id, to_stock_item_id, quantity, from_status, to_status, from_warehouse_id, to_warehouse_id, from_technician_id, to_technician_id, installed_ref, reference, note, automatic, actor_type, actor_id)
    VALUES (${tenantId}, ${m.type}, ${m.item}, ${m.toItem ?? null}, ${m.quantity}, ${m.from?.status ?? null}, ${m.to.status}, ${m.from?.warehouse_id ?? null}, ${m.to.warehouse_id ?? null}, ${m.from?.technician_id ?? null}, ${m.to.technician_id ?? null},
      ${m.installedRef ?? null}, ${m.reference ?? null}, ${m.note ?? null}, ${m.automatic ?? false}, ${m.actor.type}, ${m.actor.id}) RETURNING id`.execute(tx)).rows[0]!.id;
}

/** Adds quantity stock to the row for that SKU and place, creating it if needed; returns its id. */
async function mergeInto(tx: Tx, tenantId: string, src: { item_type: string; sku: string; onu_model_id: string | null }, qty: number, to: { status: Status; warehouse_id: string | null; technician_id: string | null }) {
  return (await sql<{ id: string }>`INSERT INTO inv.stock_item (tenant_id, item_type, sku, onu_model_id, quantity, status, warehouse_id, technician_id)
    VALUES (${tenantId}, ${src.item_type}, ${src.sku}, ${src.onu_model_id}, ${qty}, ${to.status}, ${to.warehouse_id}, ${to.technician_id})
    ON CONFLICT (tenant_id, item_type, sku, coalesce(warehouse_id, '00000000-0000-0000-0000-000000000000'), coalesce(technician_id, '00000000-0000-0000-0000-000000000000'), status) WHERE serial_number IS NULL
    DO UPDATE SET quantity = inv.stock_item.quantity + excluded.quantity RETURNING id`.execute(tx)).rows[0]!.id;
}

const exists = async (tx: Tx, q: RawBuilder<unknown>, what: string) => { if (!(await q.execute(tx)).rows.length) throw new Problem('not_found', `No such ${what}.`); };

/** Receives new stock into a warehouse: serialised lines become one item each, quantity lines merge per SKU. */
async function receive(tx: Tx, tenantId: string, warehouseId: string, lines: ReceiveLine[], meta: { reference?: string | undefined; note?: string | undefined; actor: Actor }) {
  await exists(tx, sql`SELECT 1 FROM inv.warehouse WHERE id = ${warehouseId}`, 'warehouse');
  const out: { item: string; movement: string }[] = [];
  const seen = new Set<string>();
  for (const [n, l] of lines.entries()) {
    const to = { status: 'in_stock' as const, warehouse_id: warehouseId, technician_id: null };
    if (l.serial_number !== undefined) {
      if (l.quantity !== undefined && l.quantity !== 1) throw new Problem('validation_failed', 'A serialised item has quantity 1.', { errors: [{ path: `/items/${n}/quantity`, code: 'serialised', message: 'must be 1 or absent' }] });
      const sn = serialFor(l.item_type, l.serial_number);
      if (seen.has(`${l.item_type}:${sn}`)) throw new Problem('validation_failed', `Serial ${sn} is listed twice.`, { errors: [{ path: `/items/${n}/serial_number`, code: 'duplicate', message: 'listed twice' }] });
      seen.add(`${l.item_type}:${sn}`);
      try {
        const id = (await sql<{ id: string }>`INSERT INTO inv.stock_item (tenant_id, item_type, sku, serial_number, onu_model_id, quantity, status, warehouse_id, notes)
          VALUES (${tenantId}, ${l.item_type}, ${l.sku}, ${sn}, ${l.onu_model_id ?? null}, 1, 'in_stock', ${warehouseId}, ${l.notes ?? null}) RETURNING id`.execute(tx)).rows[0]!.id;
        out.push({ item: id, movement: await record(tx, tenantId, { type: 'receive', item: id, quantity: 1, from: null, to, ...meta }) });
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new Problem('duplicate_identifier', `A ${l.item_type} with serial ${sn} is already in stock records.`, { field: `items/${n}/serial_number` });
        throw e;
      }
    } else {
      requireField(l.quantity, `items/${n}/quantity`, 'Give a serial number or a quantity.');
      const id = await mergeInto(tx, tenantId, { item_type: l.item_type, sku: l.sku, onu_model_id: l.onu_model_id ?? null }, l.quantity!, to);
      out.push({ item: id, movement: await record(tx, tenantId, { type: 'receive', item: id, quantity: l.quantity!, from: null, to, ...meta }) });
    }
  }
  return out;
}

/** Moves one item (all of a serialised item, or part of a quantity) along the ledger. */
async function move(tx: Tx, tenantId: string, b: MoveIn & { type: Exclude<Movement, 'receive'> }, actor: Actor) {
  requireField(b.stock_item_id, 'stock_item_id', 'Name the stock item to move.');
  const cur = await one(sql<ItemRow>`SELECT id, item_type, sku, serial_number, quantity, status, onu_model_id, warehouse_id, technician_id, installed_ref, version FROM inv.stock_item WHERE id = ${b.stock_item_id} FOR UPDATE`.execute(tx), 'stock item');
  const rule = FROM[b.type];
  const serial = cur.serial_number !== null;
  const allowed = serial ? rule.serial : rule.bulk;
  if (!allowed.includes(cur.status)) {
    throw new Problem('conflict', allowed.length ? `A ${b.type} starts from ${allowed.join(' or ')}; this item is ${cur.status}.` : `Only serialised items go to ${b.type}.`, { status: cur.status });
  }
  const qty = serial ? 1 : (b.quantity ?? cur.quantity);
  if (serial && b.quantity !== undefined && b.quantity !== 1) throw new Problem('validation_failed', 'A serialised item moves whole (quantity 1).', { errors: [{ path: '/quantity', code: 'serialised', message: 'must be 1 or absent' }] });
  if (qty < 1 || qty > cur.quantity) throw new Problem('conflict', `Only ${cur.quantity} available.`, { available: cur.quantity });

  const to: { status: Status; warehouse_id: string | null; technician_id: string | null } = { status: rule.to, warehouse_id: null, technician_id: null };
  if (to.status === 'in_stock') {
    requireField(b.warehouse_id, 'warehouse_id', `A ${b.type} needs the warehouse it goes to.`);
    await exists(tx, sql`SELECT 1 FROM inv.warehouse WHERE id = ${b.warehouse_id}`, 'warehouse');
    if (b.type === 'transfer' && b.warehouse_id === cur.warehouse_id) throw new Problem('conflict', 'The item is already in that warehouse.');
    to.warehouse_id = b.warehouse_id!;
  }
  if (to.status === 'issued') {
    requireField(b.technician_id, 'technician_id', 'An issue needs the technician.');
    const t = await one(sql<{ active: boolean }>`SELECT active FROM inv.technician WHERE id = ${b.technician_id}`.execute(tx), 'technician');
    if (!t.active) throw new Problem('conflict', 'The technician is inactive.');
    to.technician_id = b.technician_id!;
  }
  let installedRef: string | null = null;
  if (b.type === 'install' && b.onu_id) {
    if (cur.item_type !== 'onu') throw new Problem('conflict', 'Only ONU stock is installed on an ONU record.');
    const u = await one(sql<{ id: string; serial_number: string }>`SELECT id, serial_number FROM inv.onu WHERE id = ${b.onu_id} AND deleted_at IS NULL`.execute(tx), 'ONU');
    if (serial && u.serial_number !== cur.serial_number) throw new Problem('conflict', `The ONU's serial is ${u.serial_number}; this item is ${cur.serial_number}.`);
    if ((await sql`SELECT 1 FROM inv.stock_item WHERE installed_ref = ${u.id} AND status = 'installed'`.execute(tx)).rows.length) throw new Problem('conflict', 'A stock item is already installed on that ONU.');
    installedRef = u.id;
  }

  let toItem: string | null = null;
  if (serial) {
    await sql`UPDATE inv.stock_item SET status = ${to.status}, warehouse_id = ${to.warehouse_id}, technician_id = ${to.technician_id}, installed_ref = ${installedRef} WHERE id = ${cur.id}`.execute(tx);
  } else {
    // Quantity stock: take from this row; consumed stock (install, scrap) leaves the ledger, the rest merges at the destination.
    await sql`UPDATE inv.stock_item SET quantity = quantity - ${qty} WHERE id = ${cur.id}`.execute(tx);
    if (to.status === 'in_stock' || to.status === 'issued') toItem = await mergeInto(tx, tenantId, cur, qty, to);
  }
  const movement = await record(tx, tenantId, { type: b.type, item: cur.id, toItem, quantity: qty, from: cur, to, installedRef, reference: b.reference ?? null, note: b.note ?? null, actor });
  return { item: cur.id, toItem, movement, from: cur.status, to: to.status, quantity: qty };
}

/**
 * FR-INV-025, D145: when an ONU is provisioned or imported, or an OLT sync
 * finds an SFP, the stock item with that serial (in stock or with a
 * technician) is marked installed on it, by an automatic install movement.
 */
export async function linkStockBySerial(tx: Tx, tenantId: string, kind: 'onu' | 'sfp', serial: string | null | undefined, ref: string, actor: Actor): Promise<string | null> {
  if (!serial) return null;
  const sn = kind === 'onu' ? normalizeSerial(serial) : serial.trim().toUpperCase();
  if (!sn) return null;
  const cur = (await sql<ItemRow>`SELECT id, item_type, sku, serial_number, quantity, status, onu_model_id, warehouse_id, technician_id, installed_ref, version FROM inv.stock_item
    WHERE item_type = ${kind} AND serial_number = ${sn} AND status IN ('in_stock', 'issued') FOR UPDATE`.execute(tx)).rows[0];
  if (!cur) return null;
  await sql`UPDATE inv.stock_item SET status = 'installed', warehouse_id = NULL, technician_id = NULL, installed_ref = ${ref} WHERE id = ${cur.id}`.execute(tx);
  await record(tx, tenantId, { type: 'install', item: cur.id, quantity: 1, from: cur, to: { status: 'installed' }, installedRef: ref, automatic: true, note: 'Linked by serial number.', actor });
  await emit(tx, { tenantId, type: 'stock.moved', subjectType: 'stock_item', subjectId: cur.id, data: { stock_item_id: cur.id, type: 'install', from: cur.status, to: 'installed', installed_ref: ref, automatic: true } });
  return cur.id;
}

const RECEIVE_LINE = { type: 'object', additionalProperties: false, required: ['item_type', 'sku'], properties: {
  item_type: { type: 'string', enum: ITEM_TYPES }, sku: TEXT(64), serial_number: TEXT(64), quantity: { type: 'integer', minimum: 1, maximum: 1_000_000 },
  onu_model_id: nullable(UUID), notes: { type: 'string', maxLength: 500 } } } as const;
const MOVE_BODY = { type: 'object', additionalProperties: false, required: ['type'], properties: {
  type: { type: 'string', enum: MOVEMENTS }, stock_item_id: UUID, quantity: { type: 'integer', minimum: 1, maximum: 1_000_000 },
  warehouse_id: UUID, technician_id: UUID, onu_id: UUID, items: { type: 'array', minItems: 1, maxItems: 500, items: RECEIVE_LINE },
  reference: { type: 'string', maxLength: 120 }, note: { type: 'string', maxLength: 500 } } } as const;

export function stockRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    // ------------------------------------------------------------ technicians
    const TECH_PROPS = { name: TEXT(120), phone: nullable({ type: 'string', maxLength: 40 }), user_id: nullable(UUID), active: { type: 'boolean' }, notes: nullable({ type: 'string', maxLength: 500 }) } as const;
    const LIST_Q = (extra: Record<string, object>) => ({ type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, q: { type: 'string', maxLength: 100 }, ...extra } });

    api.get('/technicians', { config: { permission: 'stock:read' }, schema: { querystring: LIST_Q({ active: { type: 'boolean' } }) } }, async (req) => {
      const p = tenantWide(req, 'stock:read');
      const q = req.query as { limit: number; cursor?: string; q?: string; active?: boolean };
      const c = cursors.decode<{ name: string; id: string }>(q.cursor);
      const f = [q.q ? sql`t.name ILIKE ${escapeLike(q.q)}` : null, q.active !== undefined ? sql`t.active = ${q.active}` : null, c ? sql`(t.name, t.id) > (${c.name}, ${c.id})` : null].filter((x) => x !== null);
      return db.tenant(p.tenantId, async (tx) => page((await sql<{ name: string; id: string }>`${TECH_SQL} WHERE ${f.length ? sql.join(f, sql` AND `) : sql`true`} ORDER BY t.name, t.id LIMIT ${q.limit + 1}`.execute(tx)).rows,
        q.limit, (r) => cursors.encode({ name: r.name, id: r.id })));
    });
    api.get('/technicians/:id', { config: { permission: 'stock:read' }, schema: { params: idParams() } }, async (req) => {
      const p = tenantWide(req, 'stock:read');
      return db.tenant(p.tenantId, (tx) => one(sql`${TECH_SQL} WHERE t.id = ${(req.params as { id: string }).id}`.execute(tx), 'technician'));
    });
    api.post('/technicians', { config: { permission: 'stock:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: TECH_PROPS } } }, async (req, reply) => {
      const p = tenantWide(req, 'stock:write');
      const b = req.body as Record<string, unknown>;
      const r = await db.tenant(p.tenantId, async (tx) => {
        const id = (await sql<{ id: string }>`INSERT INTO inv.technician (tenant_id, name, phone, user_id, active, notes) VALUES (${p.tenantId}, ${b.name}, ${b.phone ?? null}, ${b.user_id ?? null}, ${b.active ?? true}, ${b.notes ?? null}) RETURNING id`.execute(tx)).rows[0]!.id;
        await auditInTx(req, tx, { action: 'technician.create', targetType: 'technician', targetId: id, metadata: { name: b.name } });
        return one(sql<{ id: string }>`${TECH_SQL} WHERE t.id = ${id}`.execute(tx), 'technician');
      });
      return reply.code(201).header('location', `/api/v1/technicians/${r.id}`).send(r);
    });
    api.patch('/technicians/:id', { config: { permission: 'stock:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: TECH_PROPS } } }, async (req) => {
      const p = tenantWide(req, 'stock:write');
      const id = (req.params as { id: string }).id;
      const b = req.body as Record<string, unknown>;
      return db.tenant(p.tenantId, async (tx) => {
        await one(sql`SELECT id FROM inv.technician WHERE id = ${id} FOR UPDATE`.execute(tx), 'technician');
        if (b.active === false && (await sql`SELECT 1 FROM inv.stock_item WHERE technician_id = ${id} LIMIT 1`.execute(tx)).rows.length) throw new Problem('conflict', 'The technician still holds stock; return it first.');
        await sql`UPDATE inv.technician SET ${sql.join(Object.keys(b).map((k) => sql`${sql.ref(k)} = ${b[k] ?? null}`))} WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx, { action: 'technician.update', targetType: 'technician', targetId: id, metadata: { fields: Object.keys(b) } });
        return one(sql`${TECH_SQL} WHERE t.id = ${id}`.execute(tx), 'technician');
      });
    });
    api.delete('/technicians/:id', { config: { permission: 'stock:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = tenantWide(req, 'stock:write');
      const id = (req.params as { id: string }).id;
      await db.tenant(p.tenantId, async (tx) => {
        const t = await one(sql<{ name: string }>`SELECT name FROM inv.technician WHERE id = ${id} FOR UPDATE`.execute(tx), 'technician');
        if ((await sql`SELECT 1 FROM inv.stock_movement WHERE from_technician_id = ${id} OR to_technician_id = ${id} LIMIT 1`.execute(tx)).rows.length
          || (await sql`SELECT 1 FROM odn.splice WHERE technician_id = ${id} LIMIT 1`.execute(tx)).rows.length) {
          throw new Problem('conflict', 'The technician appears in stock or splice records; set active to false instead.');
        }
        await sql`DELETE FROM inv.technician WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx, { action: 'technician.delete', targetType: 'technician', targetId: id, metadata: { name: t.name } });
      });
      return reply.code(204).send();
    });

    // ------------------------------------------------------------- warehouses
    const WH_PROPS = { name: TEXT(120), site_id: nullable(UUID) } as const;
    api.get('/warehouses', { config: { permission: 'stock:read' }, schema: { querystring: LIST_Q({ site_id: UUID }) } }, async (req) => {
      const p = tenantWide(req, 'stock:read');
      const q = req.query as { limit: number; cursor?: string; q?: string; site_id?: string };
      const c = cursors.decode<{ name: string }>(q.cursor);
      const f = [q.q ? sql`w.name ILIKE ${escapeLike(q.q)}` : null, q.site_id ? sql`w.site_id = ${q.site_id}` : null, c ? sql`w.name > ${c.name}` : null].filter((x) => x !== null);
      return db.tenant(p.tenantId, async (tx) => page((await sql<{ name: string }>`${WAREHOUSE_SQL} WHERE ${f.length ? sql.join(f, sql` AND `) : sql`true`} ORDER BY w.name LIMIT ${q.limit + 1}`.execute(tx)).rows,
        q.limit, (r) => cursors.encode({ name: r.name })));
    });
    api.get('/warehouses/:id', { config: { permission: 'stock:read' }, schema: { params: idParams() } }, async (req) => {
      const p = tenantWide(req, 'stock:read');
      return db.tenant(p.tenantId, (tx) => one(sql`${WAREHOUSE_SQL} WHERE w.id = ${(req.params as { id: string }).id}`.execute(tx), 'warehouse'));
    });
    api.post('/warehouses', { config: { permission: 'stock:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: WH_PROPS } } }, async (req, reply) => {
      const p = tenantWide(req, 'stock:write');
      const b = req.body as { name: string; site_id?: string | null };
      const r = await db.tenant(p.tenantId, async (tx) => {
        const id = (await sql<{ id: string }>`INSERT INTO inv.warehouse (tenant_id, name, site_id) VALUES (${p.tenantId}, ${b.name}, ${b.site_id ?? null}) RETURNING id`.execute(tx)).rows[0]!.id;
        await auditInTx(req, tx, { action: 'warehouse.create', targetType: 'warehouse', targetId: id, metadata: { name: b.name } });
        return one(sql<{ id: string }>`${WAREHOUSE_SQL} WHERE w.id = ${id}`.execute(tx), 'warehouse');
      });
      return reply.code(201).header('location', `/api/v1/warehouses/${r.id}`).send(r);
    });
    api.patch('/warehouses/:id', { config: { permission: 'stock:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: WH_PROPS } } }, async (req) => {
      const p = tenantWide(req, 'stock:write');
      const id = (req.params as { id: string }).id;
      const b = req.body as Record<string, unknown>;
      return db.tenant(p.tenantId, async (tx) => {
        await one(sql`SELECT id FROM inv.warehouse WHERE id = ${id} FOR UPDATE`.execute(tx), 'warehouse');
        await sql`UPDATE inv.warehouse SET ${sql.join(Object.keys(b).map((k) => sql`${sql.ref(k)} = ${b[k] ?? null}`))} WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx, { action: 'warehouse.update', targetType: 'warehouse', targetId: id, metadata: { fields: Object.keys(b) } });
        return one(sql`${WAREHOUSE_SQL} WHERE w.id = ${id}`.execute(tx), 'warehouse');
      });
    });
    api.delete('/warehouses/:id', { config: { permission: 'stock:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = tenantWide(req, 'stock:write');
      const id = (req.params as { id: string }).id;
      await db.tenant(p.tenantId, async (tx) => {
        const w = await one(sql<{ name: string }>`SELECT name FROM inv.warehouse WHERE id = ${id} FOR UPDATE`.execute(tx), 'warehouse');
        if ((await sql`SELECT 1 FROM inv.stock_movement WHERE from_warehouse_id = ${id} OR to_warehouse_id = ${id} LIMIT 1`.execute(tx)).rows.length) {
          throw new Problem('conflict', 'The warehouse has stock history and cannot be deleted; rename it instead.');
        }
        await sql`DELETE FROM inv.warehouse WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx, { action: 'warehouse.delete', targetType: 'warehouse', targetId: id, metadata: { name: w.name } });
      });
      return reply.code(204).send();
    });

    // ------------------------------------------------------------ stock items
    api.get('/stock-items', {
      config: { permission: 'stock:read' },
      schema: { querystring: LIST_Q({ item_type: { type: 'string', enum: ITEM_TYPES }, status: { type: 'string', enum: ['in_stock', 'issued', 'installed', 'rma', 'scrapped'] }, warehouse_id: UUID, technician_id: UUID,
        installed_ref: UUID, serialised: { type: 'boolean' }, include_empty: { type: 'boolean', default: false } }) },
    }, async (req) => {
      const p = tenantWide(req, 'stock:read');
      const q = req.query as { limit: number; cursor?: string; q?: string; item_type?: string; status?: string; warehouse_id?: string; technician_id?: string; installed_ref?: string; serialised?: boolean; include_empty: boolean };
      const c = cursors.decode<{ id: string }>(q.cursor);
      const f: RawBuilder<unknown>[] = [];
      if (q.q) f.push(sql`(i.serial_number ILIKE ${escapeLike(q.q)} OR i.sku ILIKE ${escapeLike(q.q)})`);
      for (const k of ['item_type', 'status', 'warehouse_id', 'technician_id', 'installed_ref'] as const) if (q[k]) f.push(sql`${sql.ref(`i.${k}`)} = ${q[k]}`);
      if (q.serialised !== undefined) f.push(q.serialised ? sql`i.serial_number IS NOT NULL` : sql`i.serial_number IS NULL`);
      if (!q.include_empty) f.push(sql`i.quantity > 0`);
      if (c) f.push(sql`i.id < ${c.id}`);
      return db.tenant(p.tenantId, async (tx) => page((await sql<{ id: string }>`${ITEM_SQL} WHERE ${f.length ? sql.join(f, sql` AND `) : sql`true`} ORDER BY i.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows,
        q.limit, (r) => cursors.encode({ id: r.id })));
    });
    api.get('/stock-items/:id', { config: { permission: 'stock:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = tenantWide(req, 'stock:read');
      const r = await db.tenant(p.tenantId, async (tx) => {
        const item = await loadItem(tx, (req.params as { id: string }).id);
        const movements = (await sql`${MOVE_SQL} WHERE mv.stock_item_id = ${item.id} OR mv.to_stock_item_id = ${item.id} ORDER BY mv.occurred_at DESC, mv.id DESC LIMIT 200`.execute(tx)).rows;
        return { ...item, movements };
      });
      return reply.header('etag', etag(r.version)).send(r);
    });
    api.patch('/stock-items/:id', {
      config: { permission: 'stock:write' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { sku: TEXT(64), onu_model_id: nullable(UUID), notes: nullable({ type: 'string', maxLength: 500 }) } } },
    }, async (req, reply) => {
      const p = tenantWide(req, 'stock:write');
      const id = (req.params as { id: string }).id;
      const b = req.body as Record<string, unknown>;
      const want = ifMatch(req);
      const r = await db.tenant(p.tenantId, async (tx) => {
        const cur = await one(sql<{ version: number; serial_number: string | null }>`SELECT version, serial_number FROM inv.stock_item WHERE id = ${id} FOR UPDATE`.execute(tx), 'stock item');
        if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The stock item is at version ${cur.version}.`);
        // Quantity rows are keyed by SKU and place; renaming one could collide with another row, so only serialised items change SKU.
        if ('sku' in b && cur.serial_number === null) throw new Problem('conflict', 'The SKU of quantity stock is fixed; receive under the new SKU and scrap the old.');
        await sql`UPDATE inv.stock_item SET ${sql.join(Object.keys(b).map((k) => sql`${sql.ref(k)} = ${b[k] ?? null}`))} WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx, { action: 'stock_item.update', targetType: 'stock_item', targetId: id, metadata: { fields: Object.keys(b) } });
        return loadItem(tx, id);
      });
      return reply.header('etag', etag(r.version)).send(r);
    });

    // --------------------------------------------------------- stock movements
    api.get('/stock-movements', {
      config: { permission: 'stock:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, type: { type: 'string', enum: MOVEMENTS }, stock_item_id: UUID,
        warehouse_id: UUID, technician_id: UUID, since: { type: 'string', format: 'date-time' } } } },
    }, async (req) => {
      const p = tenantWide(req, 'stock:read');
      const q = req.query as { limit: number; cursor?: string; type?: string; stock_item_id?: string; warehouse_id?: string; technician_id?: string; since?: string };
      const c = cursors.decode<{ id: string }>(q.cursor);
      const f: RawBuilder<unknown>[] = [];
      if (q.type) f.push(sql`mv.type = ${q.type}`);
      if (q.stock_item_id) f.push(sql`(mv.stock_item_id = ${q.stock_item_id} OR mv.to_stock_item_id = ${q.stock_item_id})`);
      if (q.warehouse_id) f.push(sql`(mv.from_warehouse_id = ${q.warehouse_id} OR mv.to_warehouse_id = ${q.warehouse_id})`);
      if (q.technician_id) f.push(sql`(mv.from_technician_id = ${q.technician_id} OR mv.to_technician_id = ${q.technician_id})`);
      if (q.since) f.push(sql`mv.occurred_at >= ${q.since}`);
      if (c) f.push(sql`mv.id < ${c.id}`);
      return db.tenant(p.tenantId, async (tx) => page((await sql<{ id: string }>`${MOVE_SQL} WHERE ${f.length ? sql.join(f, sql` AND `) : sql`true`} ORDER BY mv.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows,
        q.limit, (r) => cursors.encode({ id: r.id })));
    });
    api.post('/stock-movements', { config: { permission: 'stock:write' }, schema: { body: MOVE_BODY } }, async (req, reply) => {
      const p = tenantWide(req, 'stock:write');
      const b = req.body as MoveIn & { items?: ReceiveLine[] };
      const actor = actorOf(p);
      const r = await db.tenant(p.tenantId, async (tx) => {
        let made: { item: string; movement: string }[];
        if (b.type === 'receive') {
          requireField(b.warehouse_id, 'warehouse_id', 'A receive needs the warehouse.');
          requireField(b.items, 'items', 'A receive lists the items received.');
          made = await receive(tx, p.tenantId, b.warehouse_id!, b.items!, { reference: b.reference, note: b.note, actor });
          for (const m of made) await emit(tx, { tenantId: p.tenantId, type: 'stock.moved', subjectType: 'stock_item', subjectId: m.item, data: { stock_item_id: m.item, type: 'receive', to: 'in_stock', warehouse_id: b.warehouse_id } });
        } else {
          if (b.items) throw new Problem('validation_failed', 'Only a receive lists items.', { errors: [{ path: '/items', code: 'not_allowed', message: 'only for receive' }] });
          const m = await move(tx, p.tenantId, b as MoveIn & { type: Exclude<Movement, 'receive'> }, actor);
          made = [{ item: m.toItem ?? m.item, movement: m.movement }];
          await emit(tx, { tenantId: p.tenantId, type: 'stock.moved', subjectType: 'stock_item', subjectId: m.item, data: { stock_item_id: m.item, to_stock_item_id: m.toItem, type: b.type, from: m.from, to: m.to, quantity: m.quantity } });
        }
        await auditInTx(req, tx, { action: `stock.${b.type}`, targetType: 'stock_item', targetId: made[0]!.item, metadata: { items: made.length, reference: b.reference ?? null } });
        const ids = made.map((m) => m.movement);
        return { data: (await sql`${MOVE_SQL} WHERE mv.id = ANY(${ids}::uuid[]) ORDER BY array_position(${ids}::uuid[], mv.id)`.execute(tx)).rows };
      });
      return reply.code(201).send(r);
    });

    // ------------------------------------------------------------ SFP modules
    const SFP_SQL = sql`SELECT m.id, m.vendor, m.part_number, m.serial_number, m.module_type, m.wavelength_nm, m.ddm, m.installed_at, m.removed_at,
        m.olt_port_id, pp.name AS port_name, pp.olt_id, o.name AS olt_name,
        (SELECT i.id FROM inv.stock_item i WHERE i.item_type = 'sfp' AND i.installed_ref = m.id LIMIT 1) AS stock_item_id
      FROM inv.sfp_module m LEFT JOIN inv.olt_port pp ON pp.id = m.olt_port_id LEFT JOIN inv.olt o ON o.id = pp.olt_id`;
    // A module removed from a port that later disappeared has no OLT: only tenant-wide readers see those.
    const sfpScope = (p: Principal) => (p.grants.canTenantWide('olt:read') ? sql`true` : sql`o.id IS NOT NULL AND ${oltScope(p, 'olt:read', 'o')}`);
    api.get('/sfp-modules', {
      config: { permission: 'olt:read' },
      schema: { querystring: LIST_Q({ olt_id: UUID, current: { type: 'boolean', default: true } }) },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; q?: string; olt_id?: string; current: boolean };
      const c = cursors.decode<{ id: string }>(q.cursor);
      const f: RawBuilder<unknown>[] = [sfpScope(p)];
      if (q.current) f.push(sql`m.removed_at IS NULL`);
      if (q.olt_id) f.push(sql`pp.olt_id = ${q.olt_id}`);
      if (q.q) f.push(sql`(m.serial_number ILIKE ${escapeLike(q.q)} OR m.part_number ILIKE ${escapeLike(q.q)})`);
      if (c) f.push(sql`m.id < ${c.id}`);
      return db.tenant(p.tenantId, async (tx) => page((await sql<{ id: string }>`${SFP_SQL} WHERE ${sql.join(f, sql` AND `)} ORDER BY m.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows,
        q.limit, (r) => cursors.encode({ id: r.id })));
    });
    api.get('/sfp-modules/:id', { config: { permission: 'olt:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      return db.tenant(p.tenantId, async (tx) => {
        const m = await one(sql<{ id: string }>`${SFP_SQL} WHERE m.id = ${(req.params as { id: string }).id} AND ${sfpScope(p)}`.execute(tx), 'SFP module');
        const history = (await sql`SELECT id, event, details, actor_type, actor_id, occurred_at FROM inv.asset_event WHERE asset_type = 'sfp_module' AND asset_id = ${m.id} ORDER BY occurred_at DESC LIMIT 200`.execute(tx)).rows;
        return { ...m, history };
      });
    });
  };
}
