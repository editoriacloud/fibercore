/** Stock and physical plant: data shapes and rules for the UI (FC-P10-002). The server enforces the same rules. */
import type { Level } from './format.ts';
import { tk } from './i18n.ts';

export type StockStatus = 'in_stock' | 'issued' | 'installed' | 'rma' | 'scrapped';
export type MovementType = 'receive' | 'transfer' | 'issue' | 'return' | 'install' | 'rma' | 'scrap';
export const ITEM_TYPES = ['onu', 'sfp', 'splitter', 'cable', 'connector', 'other'] as const;

export interface StockItem {
  id: string; item_type: string; sku: string; serial_number: string | null; quantity: number; status: StockStatus;
  onu_model: string | null; warehouse_id: string | null; warehouse_name: string | null; technician_id: string | null; technician_name: string | null;
  installed_ref: string | null; installed_on: { type: 'onu' | 'sfp_module'; id: string; serial_number?: string; external_ref?: string | null; olt_id?: string; port?: string } | null;
  notes: string | null; created_at: string; updated_at: string; version: number;
}
export interface Movement {
  id: string; type: MovementType; stock_item_id: string; to_stock_item_id: string | null; item_type: string; sku: string; serial_number: string | null; quantity: number;
  from_status: StockStatus | null; to_status: StockStatus; from_warehouse_name: string | null; to_warehouse_name: string | null; from_technician_name: string | null; to_technician_name: string | null;
  installed_ref: string | null; reference: string | null; note: string | null; automatic: boolean; actor_type: string; occurred_at: string;
}
export interface Warehouse { id: string; name: string; site_id: string | null; site_name: string | null; stock: { items: number; serialised: number; quantity: number }; created_at: string }
export interface Technician { id: string; name: string; phone: string | null; user_id: string | null; user_name: string | null; active: boolean; notes: string | null; items_held: number }
export interface FiberRef { id: string; cable_id: string; cable_code: string; fiber_no: number; tube_no: number | null; color: string | null; status: string }
export interface OdfPort { id: string; node_id: string; panel: string; port_no: number; connector: string | null; status: string; label: string | null; fiber_id: string | null; fiber: FiberRef | null; olt_port_id: string | null; olt_port: { id: string; name: string; olt_id: string; olt_name: string } | null }
export interface Splice { id: string; node_id: string; node_code: string; fiber_a: FiberRef; fiber_b: FiberRef; loss_db: number | null; spliced_at: string | null; technician_id: string | null; technician_name: string | null; notes: string | null }
export type TraceStep = { kind: 'fiber'; fiber: FiberRef & { length_m: number | null } } | { kind: 'splice'; node_code: string | null; loss_db: number | null }
  | { kind: 'odf_port'; node_code: string | null; port: OdfPort } | { kind: 'end'; node_code: string | null; reason: 'open' | 'unplaced' | 'loop' | 'limit' };
export interface FiberTrace { fiber: FiberRef; path: TraceStep[]; ends: string[]; splices: number; length_m: number; estimated_loss_db: number }

export const STOCK_STATUS: Record<StockStatus, { level: Level; label: string }> = {
  in_stock: { level: 'good', label: tk('In stock') },
  issued: { level: 'warning', label: tk('With technician') },
  installed: { level: 'neutral', label: tk('Installed') },
  rma: { level: 'serious', label: tk('At vendor (RMA)') },
  scrapped: { level: 'neutral', label: tk('Scrapped') },
};
export const MOVEMENT_LABEL: Record<MovementType, string> = {
  receive: tk('Receive'), transfer: tk('Transfer'), issue: tk('Issue to technician'), return: tk('Return to warehouse'),
  install: tk('Install'), rma: tk('Send to RMA'), scrap: tk('Scrap'),
};
export const ITEM_TYPE_LABEL: Record<string, string> = { onu: tk('ONU'), sfp: tk('SFP module'), splitter: tk('Splitter'), cable: tk('Cable'), connector: tk('Connector'), other: tk('Other') };

/** The movements an item can make from its status (D143): serialised items move whole; quantity stock is never sent to RMA or returned once installed. */
export function movesFor(item: Pick<StockItem, 'status' | 'serial_number' | 'quantity'>): Exclude<MovementType, 'receive'>[] {
  if (item.serial_number === null && item.quantity < 1) return [];
  const serial = item.serial_number !== null;
  switch (item.status) {
    case 'in_stock': return serial ? ['issue', 'transfer', 'install', 'rma', 'scrap'] : ['issue', 'transfer', 'install', 'scrap'];
    case 'issued': return serial ? ['install', 'return', 'rma', 'scrap'] : ['install', 'return', 'scrap'];
    case 'installed': return serial ? ['return', 'rma', 'scrap'] : [];
    case 'rma': return ['return', 'scrap'];
    default: return [];
  }
}
/** What a movement asks for besides the item. */
export const needs = (m: MovementType) => ({ warehouse: m === 'transfer' || m === 'return' || m === 'receive', technician: m === 'issue' });

/** Serial numbers pasted or scanned one per line (or separated by commas or spaces): trimmed, upper-cased, duplicates reported. */
export function parseSerials(text: string): { serials: string[]; duplicates: string[] } {
  const seen = new Set<string>(), dup = new Set<string>();
  for (const raw of text.split(/[\s,;]+/)) {
    const s = raw.trim().toUpperCase();
    if (!s) continue;
    if (seen.has(s)) dup.add(s); else seen.add(s);
  }
  return { serials: [...seen], duplicates: [...dup] };
}

/** Where an item is, in words. */
export function whereIs(i: Pick<StockItem, 'status' | 'warehouse_name' | 'technician_name' | 'installed_on'>): string {
  if (i.status === 'in_stock') return i.warehouse_name ?? '';
  if (i.status === 'issued') return i.technician_name ?? '';
  if (i.status === 'installed') return i.installed_on ? (i.installed_on.type === 'onu' ? i.installed_on.external_ref ?? i.installed_on.serial_number ?? '' : i.installed_on.port ?? '') : '';
  return '';
}

/** "F-1 · 3 (green)" */
export const fiberName = (f: Pick<FiberRef, 'cable_code' | 'fiber_no' | 'color'>) => `${f.cable_code} · ${f.fiber_no}${f.color ? ` (${f.color})` : ''}`;
export const PANEL_KINDS = new Set(['odf', 'cabinet', 'fdt', 'fat', 'building', 'other']);
