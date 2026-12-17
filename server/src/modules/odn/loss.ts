/**
 * Optical path and loss budget (FR-ODN-006): from the documented PON tree,
 * the splitters an ONU sits behind and the fibre paths between them, the
 * expected end-to-end loss is compared with the measured receive power.
 */
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';

/** Typical maximum insertion loss of PLC splitters (ITU-T G.671 class figures), used when a splitter has none. */
export const SPLITTER_LOSS_DB: Readonly<Record<number, number>> = { 2: 3.8, 4: 7.4, 8: 10.7, 16: 13.9, 32: 17.2, 64: 20.5, 128: 23.8 };
export const CONNECTOR_DB = 0.5;
export const SPLICE_DB = 0.1;
/** GPON class B+ budget; OLT transmit power assumed when the OLT's driver_settings do not say (olt_tx_dbm). */
export const CLASS_BPLUS_DB = 28;
export const DEFAULT_OLT_TX_DBM = 3;

const TIA598 = ['blue', 'orange', 'green', 'brown', 'slate', 'white', 'red', 'black', 'yellow', 'violet', 'rose', 'aqua'];
export const fiberColor = (n: number) => TIA598[(n - 1) % 12]! + (n > 12 ? `/${Math.ceil(n / 12) - 1}` : '');

export async function opticalPath(tx: Tx, onuId: string) {
  const hops = (await sql<{ depth: number; kind: string; splitter_id: string | null; code: string | null; ratio_out: number | null; insertion_loss_db: number | null; fiber_path_id: string | null; parent_port_no: number | null; pon_port_id: string | null; port_name: string | null }>`
    SELECT t.depth, t.kind, t.splitter_id, s.code, s.ratio_out, s.insertion_loss_db::float8 AS insertion_loss_db, t.fiber_path_id, t.parent_port_no, t.pon_port_id, pp.name AS port_name
      FROM odn.tree_node me JOIN odn.tree_closure c ON c.descendant_id = me.id JOIN odn.tree_node t ON t.id = c.ancestor_id
      LEFT JOIN odn.splitter s ON s.id = t.splitter_id LEFT JOIN inv.olt_port pp ON pp.id = t.pon_port_id
     WHERE me.onu_id = ${onuId} ORDER BY t.depth`.execute(tx)).rows;
  const measured = (await sql<{ onu_rx_dbm: number | null; olt_rx_dbm: number | null; optical_ts: Date | null; olt_tx: string | null }>`SELECT l.onu_rx_dbm, l.olt_rx_dbm, l.optical_ts, o.driver_settings->>'olt_tx_dbm' AS olt_tx
    FROM inv.onu u JOIN inv.olt o ON o.id = u.olt_id LEFT JOIN tel.onu_latest l ON l.onu_id = u.id WHERE u.id = ${onuId}`.execute(tx)).rows[0];
  if (!hops.length) return { documented: false, hops: [], estimated_loss_db: null, measured: measured ?? null, note: 'The ONU is not in a documented PON tree.' };

  const paths = hops.map((h) => h.fiber_path_id).filter((x): x is string => !!x);
  const fibre = new Map<string, { loss: number; length_m: number }>();
  if (paths.length) {
    for (const r of (await sql<{ id: string; loss: number; length_m: number }>`SELECT fp.id,
        (coalesce(sum(coalesce(seg.length_m, c.length_m, 0) / 1000 * c.attenuation_db_per_km), 0) + fp.connectors * ${CONNECTOR_DB} + fp.extra_loss_db + greatest(count(seg.seq) - 1, 0) * ${SPLICE_DB})::float8 AS loss,
        coalesce(sum(coalesce(seg.length_m, c.length_m, 0)), 0)::float8 AS length_m
      FROM odn.fiber_path fp LEFT JOIN odn.fiber_path_segment seg ON seg.path_id = fp.id LEFT JOIN odn.fiber f ON f.id = seg.fiber_id LEFT JOIN odn.cable c ON c.id = f.cable_id
      WHERE fp.id = ANY(${paths}::uuid[]) GROUP BY fp.id`.execute(tx)).rows) fibre.set(r.id, { loss: r.loss, length_m: r.length_m });
  }
  let total = 2 * CONNECTOR_DB; // OLT and ONU connectors
  let undocumentedFibre = false;
  const out = hops.map((h) => {
    const f = h.fiber_path_id ? fibre.get(h.fiber_path_id) : undefined;
    if (h.depth > 0 && !f) undocumentedFibre = true;
    const split = h.kind === 'splitter' ? (h.insertion_loss_db ?? SPLITTER_LOSS_DB[h.ratio_out ?? 0] ?? 0) : 0;
    total += split + (f?.loss ?? 0);
    return { depth: h.depth, kind: h.kind, ...(h.kind === 'pon_port' ? { pon_port_id: h.pon_port_id, name: h.port_name } : {}),
      ...(h.kind === 'splitter' ? { splitter_id: h.splitter_id, code: h.code, ratio: `1:${h.ratio_out}`, loss_db: round(split) } : {}),
      parent_port_no: h.parent_port_no, fibre_in: f ? { loss_db: round(f.loss), length_m: Math.round(f.length_m) } : null };
  });
  const tx0 = Number(measured?.olt_tx ?? DEFAULT_OLT_TX_DBM);
  const expected = round(tx0 - total);
  return {
    documented: true, hops: out, estimated_loss_db: round(total), fibre_documented: !undocumentedFibre,
    budget: { class: 'B+', budget_db: CLASS_BPLUS_DB, margin_db: round(CLASS_BPLUS_DB - total) },
    olt_tx_dbm: tx0, expected_onu_rx_dbm: expected,
    measured: measured ? { onu_rx_dbm: measured.onu_rx_dbm, olt_rx_dbm: measured.olt_rx_dbm, at: measured.optical_ts } : null,
    // More than 3 dB worse than the documented path suggests a dirty connector, a bend or wrong documentation.
    excess_loss_db: measured?.onu_rx_dbm != null ? round(expected - measured.onu_rx_dbm) : null,
  };
}
const round = (n: number) => Math.round(n * 100) / 100;
