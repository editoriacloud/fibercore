/**
 * Master-key rotation (FC-P7-001 §11.2, FC-P10-013). Every module declares
 * where it keeps values sealed with the master key (FcModule.sealed); this
 * file re-wraps them under the current key and reports what is left.
 *
 * Only the wrapped data key changes (crypto.rewrap), so a rotation never
 * re-encrypts a secret and a row is touched once. Work goes in batches of
 * short transactions with row locks, so it runs beside live traffic; it is
 * idempotent (values already under the current key are skipped) and can be
 * stopped and started again at any point.
 */
import { sql } from 'kysely';
import type { Config } from './config.ts';
import type { Keyring, Sealed } from './crypto.ts';
import type { Database } from './db.ts';

/** A table column holding sealed values: JSON text in bytea, or jsonb (optionally under one key, e.g. ops.job.input.sealed). */
export interface SealedColumn {
  /** schema.table */
  readonly table: string;
  /** A unique column, to update one row. */
  readonly id: string;
  readonly column: string;
  readonly storage: 'bytea' | 'jsonb';
  /** Inside a jsonb column: the key holding the sealed value. */
  readonly path?: string;
  /** The column whose value names the context; defaults to `id`. */
  readonly contextColumn?: string;
  /** The AAD context the value was sealed with (crypto.seal). */
  context(value: string): string;
  /** A column recording the wrapping key's id, kept in step (inv.credential_set.kek_id). */
  readonly kidColumn?: string;
}

/** Sealed files outside the database (encrypted database backups). */
export interface SealedFiles {
  readonly label: string;
  /** Each file and the id of the key that wraps it. */
  list(cfg: Config): Array<{ name: string; kid: string }>;
  /** Re-wrap one file under the current key; false if it already was. */
  rewrap(cfg: Config, keys: Keyring, name: string): Promise<boolean>;
}

export interface SealedValues { readonly columns?: readonly SealedColumn[]; readonly files?: readonly SealedFiles[] }

const ident = (dotted: string) => sql.id(...dotted.split('.'));
const sealedExpr = (c: SealedColumn) => {
  const col = sql.ref(c.column);
  const json = c.storage === 'bytea' ? sql`convert_from(${col}, 'UTF8')::jsonb` : col;
  return c.path ? sql`(${json} -> ${c.path})` : json;
};
const label = (c: SealedColumn) => `${c.table}.${c.column}${c.path ? `.${c.path}` : ''}`;

export interface KeyUse { readonly where: string; readonly kids: Record<string, number> }
export interface KeyStatus {
  readonly current: string;
  readonly held: readonly string[];
  readonly uses: readonly KeyUse[];
  /** Columns that look sealed (`*_enc`, `*_sealed`) but no module declares, with their count of values: a rotation cannot reach them. */
  readonly undeclared: readonly KeyUse[];
  /** Values still wrapped by another key than the current one. */
  readonly remaining: number;
  /** Of those, values wrapped by a key this process does not hold: they cannot be opened. */
  readonly unopenable: number;
}

export async function keyStatus(db: Database, cfg: Config, keys: Keyring, values: SealedValues): Promise<KeyStatus> {
  const uses: KeyUse[] = [];
  await db.system(async (tx) => {
    for (const c of values.columns ?? []) {
      const e = sealedExpr(c);
      const rows = (await sql<{ kid: string; n: string }>`SELECT ${e} ->> 'kid' AS kid, count(*) AS n FROM ${ident(c.table)} WHERE ${e} IS NOT NULL GROUP BY 1`.execute(tx)).rows;
      uses.push({ where: label(c), kids: Object.fromEntries(rows.map((r) => [r.kid, Number(r.n)])) });
    }
  });
  for (const f of values.files ?? []) {
    const kids: Record<string, number> = {};
    for (const x of f.list(cfg)) kids[x.kid] = (kids[x.kid] ?? 0) + 1;
    uses.push({ where: f.label, kids });
  }
  const declared = new Set((values.columns ?? []).map((c) => `${c.table}.${c.column}`));
  const undeclared: KeyUse[] = [];
  await db.system(async (tx) => {
    const cols = (await sql<{ s: string; t: string; c: string }>`
      SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS c FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE t.table_type = 'BASE TABLE' AND (c.column_name LIKE '%\\_enc' OR c.column_name LIKE '%\\_sealed')
         AND c.table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2, 3`.execute(tx)).rows;
    for (const x of cols) {
      if (declared.has(`${x.s}.${x.t}.${x.c}`)) continue;
      const n = Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.id(x.s, x.t)} WHERE ${sql.ref(x.c)} IS NOT NULL`.execute(tx)).rows[0]!.n);
      undeclared.push({ where: `${x.s}.${x.t}.${x.c}`, kids: n ? { unknown: n } : {} });
    }
  });
  let remaining = 0, unopenable = 0;
  for (const u of uses) for (const [kid, n] of Object.entries(u.kids)) {
    if (kid === keys.kid) continue;
    remaining += n;
    if (!keys.keys.has(kid)) unopenable += n;
  }
  return { current: keys.kid, held: keys.kids, uses, undeclared, remaining, unopenable };
}

export interface RotationResult { readonly where: string; readonly rewrapped: number; readonly failed: number; readonly errors: readonly string[] }

/**
 * Re-wrap every value not under the current key. A value no held key opens
 * is counted as failed and left alone (never deleted or overwritten).
 */
export async function rotateSealed(db: Database, cfg: Config, keys: Keyring, values: SealedValues, o: { batch?: number; onProgress?: (r: RotationResult) => void } = {}): Promise<RotationResult[]> {
  const batch = o.batch ?? 200;
  const out: RotationResult[] = [];
  for (const c of values.columns ?? []) {
    const e = sealedExpr(c), id = sql.ref(c.id), ctxCol = sql.ref(c.contextColumn ?? c.id);
    let after = '', rewrapped = 0, failed = 0;
    const errors: string[] = [];
    for (;;) {
      const n = await db.system(async (tx) => {
        const rows = (await sql<{ id: string; ctx: string; v: Sealed }>`
          SELECT ${id}::text AS id, ${ctxCol}::text AS ctx, ${e} AS v FROM ${ident(c.table)}
           WHERE ${e} IS NOT NULL AND ${e} ->> 'kid' IS DISTINCT FROM ${keys.kid} AND ${id}::text > ${after}
           ORDER BY ${id}::text LIMIT ${batch} FOR UPDATE`.execute(tx)).rows;
        for (const r of rows) {
          after = r.id;
          let next: Sealed | null;
          try { next = keys.rewrap(r.v, c.context(r.ctx)); } catch (err) { failed++; if (errors.length < 5) errors.push(`${r.id}: ${(err as Error).message}`); continue; }
          if (!next) continue;
          const json = JSON.stringify(next);
          const value = c.storage === 'bytea' ? sql`${Buffer.from(json)}` : c.path ? sql`jsonb_set(${sql.ref(c.column)}, ${`{${c.path}}`}::text[], ${json}::jsonb)` : sql`${json}::jsonb`;
          await sql`UPDATE ${ident(c.table)} SET ${sql.ref(c.column)} = ${value}${c.kidColumn ? sql`, ${sql.ref(c.kidColumn)} = ${keys.kid}` : sql``} WHERE ${id}::text = ${r.id}`.execute(tx);
          rewrapped++;
        }
        return rows.length;
      });
      if (n < batch) break;
    }
    const r = { where: label(c), rewrapped, failed, errors };
    out.push(r); o.onProgress?.(r);
  }
  for (const f of values.files ?? []) {
    let rewrapped = 0, failed = 0;
    const errors: string[] = [];
    for (const x of f.list(cfg)) {
      if (x.kid === keys.kid) continue;
      try { if (await f.rewrap(cfg, keys, x.name)) rewrapped++; } catch (err) { failed++; if (errors.length < 5) errors.push(`${x.name}: ${(err as Error).message}`); }
    }
    const r = { where: f.label, rewrapped, failed, errors };
    out.push(r); o.onProgress?.(r);
  }
  return out;
}

const fmtKids = (kids: Record<string, number>, current: string) =>
  Object.entries(kids).map(([k, n]) => `${n} ${k === current ? `${k} (current)` : k}`).join(', ') || '-';

export function printStatus(s: KeyStatus, write: (line: string) => void) {
  write(`current key ${s.current}; held: ${s.held.join(', ')}`);
  for (const u of s.uses) write(`  ${u.where.padEnd(44)} ${fmtKids(u.kids, s.current)}`);
  for (const u of s.undeclared) if (Object.keys(u.kids).length) write(`  ${u.where.padEnd(44)} ${fmtKids(u.kids, s.current)}  <- no module declares this column; a rotation cannot reach it`);
  write(s.remaining === 0 ? 'every value uses the current key: keys other than FC_MASTER_KEY can be removed.'
    : `${s.remaining} value(s) still use an older key${s.unopenable ? `, ${s.unopenable} of them a key this process does not hold` : ''}: run "node server.js rotate-key".`);
}
