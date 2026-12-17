/** Fibre network (ODN) data and rules for the UI (FC-P9-004 §2–3); the views are in components/odn.tsx. */
import { t } from './i18n.ts';

export interface TreeSplitter { id: string; code: string; ratio_out: number; node_id: string | null; insertion_loss_db: number | null }
export interface TreeOnu { id: string; serial_number: string | null; external_ref: string | null; oper_state: string; pon_port_id: string; onu_rx_dbm: number | null; olt_rx_dbm: number | null }
export interface TreeNode {
  id: string; kind: 'pon_port' | 'splitter' | 'onu'; parent_id: string | null; parent_port_no: number | null; depth: number;
  splitter: TreeSplitter | null; onu: TreeOnu | null; children: TreeNode[]; summary?: { onus: number; down: number };
}
export interface PonTree { pon_port: { id: string; name: string; olt_id: string; olt_name: string }; tree: TreeNode | null; undocumented_onus: number }

/** Typical PLC splitter losses (dB), the same table the server uses when a splitter has no measured loss. */
export const SPLITTER_LOSS_DB: Record<number, number> = { 2: 3.8, 4: 7.4, 8: 10.7, 16: 13.9, 32: 17.2, 64: 20.5, 128: 23.8 };

/** Every splitter in a tree, depth first, with its free output ports. */
export function splitters(root: TreeNode | null): { node: TreeNode; used: Set<number>; free: number[]; path: string }[] {
  const out: { node: TreeNode; used: Set<number>; free: number[]; path: string }[] = [];
  const walk = (n: TreeNode, path: string) => {
    if (n.kind === 'splitter' && n.splitter) {
      const used = new Set(n.children.map((c) => c.parent_port_no).filter((x): x is number => x != null));
      const free = Array.from({ length: n.splitter.ratio_out }, (_, i) => i + 1).filter((p) => !used.has(p));
      out.push({ node: n, used, free, path });
    }
    for (const c of n.children) walk(c, n.kind === 'splitter' && n.splitter ? `${path} › ${n.splitter.code}` : path);
  };
  if (root) walk(root, '');
  return out;
}

/** ONU ids that are already documented in a tree. */
export function documentedOnus(root: TreeNode | null): Set<string> {
  const s = new Set<string>();
  const walk = (n: TreeNode) => { if (n.onu) s.add(n.onu.id); n.children.forEach(walk); };
  if (root) walk(root);
  return s;
}

export interface Hop { depth: number; kind: string; name?: string; code?: string; ratio?: string; loss_db?: number; parent_port_no: number | null; fibre_in: { loss_db: number; length_m: number } | null }
export interface OpticalPath {
  documented: boolean; hops: Hop[]; estimated_loss_db: number | null; note?: string; fibre_documented?: boolean;
  budget?: { class: string; budget_db: number; margin_db: number }; olt_tx_dbm?: number; expected_onu_rx_dbm?: number;
  measured: { onu_rx_dbm: number | null; olt_rx_dbm: number | null; at?: string | null } | null; excess_loss_db?: number | null;
}

/** Above this many dB worse than the documented path, the path is flagged (the server uses the same 3 dB). */
export const EXCESS_DB = 3;

export function pathVerdict(p: OpticalPath): { level: 'good' | 'warning' | 'critical' | 'neutral'; text: string } {
  if (!p.documented) return { level: 'neutral', text: t('The fibre path is not documented.') };
  if (p.budget && p.budget.margin_db < 0) return { level: 'critical', text: t('The documented path needs more than the {cls} budget allows.', { cls: p.budget.class }) };
  if (p.excess_loss_db != null && p.excess_loss_db > EXCESS_DB) return { level: 'warning', text: t('Measured Rx is {db} dB worse than the path predicts: check connectors, bends and the documentation.', { db: p.excess_loss_db.toFixed(1) }) };
  if (p.excess_loss_db != null) return { level: 'good', text: t('Measured Rx matches the documented path.') };
  return { level: 'neutral', text: t('No recent reading to compare with.') };
}
