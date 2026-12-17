/**
 * Physical inventory reconciliation (FR-INV-004/005). A driver reads the
 * chassis and hands over a snapshot; this compares it with what is stored
 * and, in one transaction:
 *   - adds, updates and marks removed boards, ports and SFP modules
 *     (rows are never deleted, so history and ONU links survive),
 *   - writes asset-history entries for inserted, replaced and removed parts,
 *   - updates the OLT's identity facts and last_inventory_sync_at,
 *   - emits olt.inventory_synced (always) and olt.inventory_changed (on differences).
 * The first sync of an OLT records parts as "discovered", not "installed".
 */
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';
import { emit } from '../../platform/outbox.ts';
import { linkStockBySerial } from './stock.ts';

export interface SnapshotBoard { rack?: number; shelf?: number; slot: number; kind: 'control' | 'pon' | 'uplink' | 'power' | 'fan' | 'combo' | 'other'; board_type?: string | null; status?: 'normal' | 'fault' | 'offline' | 'absent' | 'unknown'; vendor_status?: string | null; serial_number?: string | null; hardware_version?: string | null; software_version?: string | null; attributes?: Record<string, unknown> }
export interface SnapshotSfp { vendor?: string | null; part_number?: string | null; serial_number?: string | null; module_type?: string | null; wavelength_nm?: number | null; ddm?: Record<string, unknown> }
export interface SnapshotPort {
  kind: 'pon' | 'uplink' | 'mgmt'; technology: 'gpon' | 'xgpon' | 'xgspon' | 'combo_gpon_xgspon' | 'epon' | '10gepon' | 'ethernet';
  rack?: number; shelf?: number; slot: number; port: number; name: string; if_index?: number | null;
  admin_state?: 'up' | 'down' | null; oper_state?: 'up' | 'down' | 'unknown' | null; speed_mbps?: number | null; max_onus?: number | null; description?: string | null;
  attributes?: Record<string, unknown>; sfp?: SnapshotSfp | null;
}
export interface InventorySnapshot {
  olt?: { vendor?: string; model?: string; firmware_version?: string; hardware_version?: string; serial_number?: string; pon_technologies?: string[] };
  boards: SnapshotBoard[];
  ports: SnapshotPort[];
}
export interface Change { kind: 'board' | 'port' | 'sfp'; change: 'added' | 'removed' | 'replaced' | 'updated'; position: string; before?: unknown; after?: unknown }
export interface SyncResult { first_sync: boolean; changes: Change[]; boards: number; ports: number; sfps: number }

const bpos = (b: { rack?: number | null; shelf?: number | null; slot: number }) => `${b.rack ?? 0}/${b.shelf ?? 0}/${b.slot}`;
const ppos = (p: { kind: string; rack?: number | null; shelf?: number | null; slot: number; port: number }) => `${p.kind}:${p.rack ?? 0}/${p.shelf ?? 0}/${p.slot}/${p.port}`;
const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

export async function applyInventorySnapshot(tx: Tx, tenantId: string, oltId: string, snap: InventorySnapshot, actor: { type: string; id: string | null } = { type: 'system', id: null }): Promise<SyncResult> {
  // One sync at a time per OLT; also serialises with OLT edits.
  const olt = (await sql<{ last_inventory_sync_at: Date | null }>`SELECT last_inventory_sync_at FROM inv.olt WHERE id = ${oltId} AND deleted_at IS NULL FOR UPDATE`.execute(tx)).rows[0];
  if (!olt) throw new Error(`OLT ${oltId} not found`);
  const first = olt.last_inventory_sync_at === null;
  const changes: Change[] = [];
  const history = async (assetType: string, assetId: string, event: string, details: Record<string, unknown>) =>
    sql`INSERT INTO inv.asset_event (tenant_id, asset_type, asset_id, event, details, actor_type, actor_id) VALUES (${tenantId}, ${assetType}, ${assetId}, ${event}, ${JSON.stringify({ olt_id: oltId, ...details })}::jsonb, ${actor.type}, ${actor.id})`.execute(tx);

  // ---- Boards ----
  type BoardRow = { id: string; rack: number; shelf: number; slot: number; kind: string; board_type: string | null; serial_number: string | null; status: string | null };
  const boards = new Map((await sql<BoardRow>`SELECT id, rack, shelf, slot, kind, board_type, serial_number, status FROM inv.olt_board WHERE olt_id = ${oltId} AND removed_at IS NULL`.execute(tx)).rows.map((r) => [bpos(r), r]));
  const boardIds = new Map<string, string>();
  for (const b of snap.boards) {
    const pos = bpos(b);
    const cur = boards.get(pos);
    const vals = { kind: b.kind, board_type: b.board_type ?? null, status: b.status ?? 'unknown', vendor_status: b.vendor_status ?? null, serial_number: b.serial_number ?? null, hardware_version: b.hardware_version ?? null, software_version: b.software_version ?? null };
    const replaced = cur && ((cur.serial_number && b.serial_number && cur.serial_number !== b.serial_number) || (cur.board_type && b.board_type && cur.board_type !== b.board_type));
    if (cur && !replaced) {
      await sql`UPDATE inv.olt_board SET kind = ${vals.kind}, board_type = coalesce(${vals.board_type}, board_type), status = ${vals.status}, vendor_status = ${vals.vendor_status},
          serial_number = coalesce(${vals.serial_number}, serial_number), hardware_version = coalesce(${vals.hardware_version}, hardware_version), software_version = coalesce(${vals.software_version}, software_version),
          attributes = ${JSON.stringify(b.attributes ?? {})}::jsonb, last_seen_at = now() WHERE id = ${cur.id}`.execute(tx);
      if (!same(cur.status, vals.status)) changes.push({ kind: 'board', change: 'updated', position: pos, before: { status: cur.status }, after: { status: vals.status } });
      boardIds.set(pos, cur.id);
      boards.delete(pos);
      continue;
    }
    if (cur) { // a different board now sits in this slot
      await sql`UPDATE inv.olt_board SET removed_at = now() WHERE id = ${cur.id}`.execute(tx);
      await history('olt_board', cur.id, 'replaced', { position: pos, board_type: cur.board_type, serial_number: cur.serial_number });
      boards.delete(pos);
    }
    const id = (await sql<{ id: string }>`INSERT INTO inv.olt_board (tenant_id, olt_id, rack, shelf, slot, kind, board_type, status, vendor_status, serial_number, hardware_version, software_version, attributes)
      VALUES (${tenantId}, ${oltId}, ${b.rack ?? 0}, ${b.shelf ?? 0}, ${b.slot}, ${vals.kind}, ${vals.board_type}, ${vals.status}, ${vals.vendor_status}, ${vals.serial_number}, ${vals.hardware_version}, ${vals.software_version}, ${JSON.stringify(b.attributes ?? {})}::jsonb) RETURNING id`.execute(tx)).rows[0]!.id;
    boardIds.set(pos, id);
    await history('olt_board', id, first ? 'discovered' : 'installed', { position: pos, board_type: vals.board_type, serial_number: vals.serial_number });
    if (!first) changes.push(cur ? { kind: 'board', change: 'replaced', position: pos, before: { board_type: cur.board_type, serial_number: cur.serial_number }, after: { board_type: vals.board_type, serial_number: vals.serial_number } } : { kind: 'board', change: 'added', position: pos, after: { board_type: vals.board_type, serial_number: vals.serial_number } });
  }
  for (const [pos, cur] of boards) {
    await sql`UPDATE inv.olt_board SET removed_at = now() WHERE id = ${cur.id}`.execute(tx);
    await history('olt_board', cur.id, 'removed', { position: pos, board_type: cur.board_type, serial_number: cur.serial_number });
    changes.push({ kind: 'board', change: 'removed', position: pos, before: { board_type: cur.board_type, serial_number: cur.serial_number } });
  }

  // ---- Ports and their SFPs ----
  type PortRow = { id: string; kind: string; rack: number; shelf: number; slot: number; port: number; technology: string; admin_state: string | null; oper_state: string | null };
  const ports = new Map((await sql<PortRow>`SELECT id, kind, rack, shelf, slot, port, technology, admin_state, oper_state FROM inv.olt_port WHERE olt_id = ${oltId} AND removed_at IS NULL`.execute(tx)).rows.map((r) => [ppos(r), r]));
  let sfps = 0;
  for (const pt of snap.ports) {
    const pos = ppos(pt);
    const cur = ports.get(pos);
    const boardId = boardIds.get(bpos(pt)) ?? null;
    let portId: string;
    if (cur) {
      await sql`UPDATE inv.olt_port SET technology = ${pt.technology}, name = ${pt.name}, board_id = ${boardId}, if_index = ${pt.if_index ?? null}, admin_state = ${pt.admin_state ?? null},
          oper_state = ${pt.oper_state ?? null}, speed_mbps = ${pt.speed_mbps ?? null}, max_onus = ${pt.max_onus ?? null}, description = ${pt.description ?? null},
          attributes = ${JSON.stringify(pt.attributes ?? {})}::jsonb, last_seen_at = now() WHERE id = ${cur.id}`.execute(tx);
      if (!same(cur.technology, pt.technology)) changes.push({ kind: 'port', change: 'updated', position: pos, before: { technology: cur.technology }, after: { technology: pt.technology } });
      portId = cur.id;
      ports.delete(pos);
    } else {
      portId = (await sql<{ id: string }>`INSERT INTO inv.olt_port (tenant_id, olt_id, board_id, kind, technology, rack, shelf, slot, port, name, if_index, admin_state, oper_state, speed_mbps, max_onus, description, attributes)
        VALUES (${tenantId}, ${oltId}, ${boardId}, ${pt.kind}, ${pt.technology}, ${pt.rack ?? 0}, ${pt.shelf ?? 0}, ${pt.slot}, ${pt.port}, ${pt.name}, ${pt.if_index ?? null}, ${pt.admin_state ?? null},
                ${pt.oper_state ?? null}, ${pt.speed_mbps ?? null}, ${pt.max_onus ?? null}, ${pt.description ?? null}, ${JSON.stringify(pt.attributes ?? {})}::jsonb) RETURNING id`.execute(tx)).rows[0]!.id;
      if (!first) changes.push({ kind: 'port', change: 'added', position: pos, after: { name: pt.name, technology: pt.technology } });
    }
    // SFP: identity is the serial number (or part number when the serial is unreadable).
    const s = (await sql<{ id: string; serial_number: string | null; part_number: string | null; vendor: string | null }>`SELECT id, serial_number, part_number, vendor FROM inv.sfp_module WHERE olt_port_id = ${portId} AND removed_at IS NULL`.execute(tx)).rows[0];
    const want = pt.sfp ?? null;
    const sameModule = s && want && (s.serial_number ?? s.part_number) === (want.serial_number ?? want.part_number ?? null);
    if (s && sameModule) {
      await sql`UPDATE inv.sfp_module SET ddm = ${JSON.stringify(want!.ddm ?? {})}::jsonb, module_type = coalesce(${want!.module_type ?? null}, module_type), wavelength_nm = coalesce(${want!.wavelength_nm ?? null}, wavelength_nm) WHERE id = ${s.id}`.execute(tx);
      sfps++;
      continue;
    }
    if (s) {
      await sql`UPDATE inv.sfp_module SET removed_at = now() WHERE id = ${s.id}`.execute(tx);
      await history('sfp_module', s.id, want ? 'replaced' : 'removed', { port: pos, serial_number: s.serial_number, part_number: s.part_number });
    }
    if (want) {
      const id = (await sql<{ id: string }>`INSERT INTO inv.sfp_module (tenant_id, olt_port_id, vendor, part_number, serial_number, module_type, wavelength_nm, ddm)
        VALUES (${tenantId}, ${portId}, ${want.vendor ?? null}, ${want.part_number ?? null}, ${want.serial_number ?? null}, ${want.module_type ?? null}, ${want.wavelength_nm ?? null}, ${JSON.stringify(want.ddm ?? {})}::jsonb) RETURNING id`.execute(tx)).rows[0]!.id;
      await history('sfp_module', id, first ? 'discovered' : 'installed', { port: pos, serial_number: want.serial_number ?? null, part_number: want.part_number ?? null });
      await linkStockBySerial(tx, tenantId, 'sfp', want.serial_number, id, actor);
      sfps++;
    }
    if (!first && (s || want)) changes.push({ kind: 'sfp', change: s && want ? 'replaced' : s ? 'removed' : 'added', position: pos, before: s ? { serial_number: s.serial_number, part_number: s.part_number } : undefined, after: want ? { serial_number: want.serial_number ?? null, part_number: want.part_number ?? null } : undefined });
  }
  for (const [pos, cur] of ports) {
    await sql`UPDATE inv.olt_port SET removed_at = now() WHERE id = ${cur.id}`.execute(tx);
    const s = (await sql<{ id: string; serial_number: string | null }>`UPDATE inv.sfp_module SET removed_at = now() WHERE olt_port_id = ${cur.id} AND removed_at IS NULL RETURNING id, serial_number`.execute(tx)).rows[0];
    if (s) await history('sfp_module', s.id, 'removed', { port: pos, serial_number: s.serial_number });
    changes.push({ kind: 'port', change: 'removed', position: pos });
  }

  // ---- OLT facts ----
  const o = snap.olt ?? {};
  await sql`UPDATE inv.olt SET vendor = coalesce(${o.vendor ?? null}, vendor), model = coalesce(${o.model ?? null}, model), firmware_version = coalesce(${o.firmware_version ?? null}, firmware_version),
      hardware_version = coalesce(${o.hardware_version ?? null}, hardware_version), serial_number = coalesce(${o.serial_number ?? null}, serial_number),
      pon_technologies = ${o.pon_technologies ?? [...new Set(snap.ports.filter((x) => x.kind === 'pon').map((x) => x.technology))].sort()}::text[],
      last_inventory_sync_at = now(), last_seen_at = now() WHERE id = ${oltId}`.execute(tx);

  const result: SyncResult = { first_sync: first, changes, boards: snap.boards.length, ports: snap.ports.length, sfps };
  await emit(tx, { tenantId, type: 'olt.inventory_synced', subjectType: 'olt', subjectId: oltId, data: { first_sync: first, boards: result.boards, ports: result.ports, sfps, changes: changes.length } });
  if (changes.length) await emit(tx, { tenantId, type: 'olt.inventory_changed', subjectType: 'olt', subjectId: oltId, data: { changes: changes.slice(0, 200) } });
  return result;
}
