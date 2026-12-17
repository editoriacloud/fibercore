/**
 * Column choice and saved views for list pages (FC-P9-004 §5–6, D133). The
 * visible columns live in the URL (`cols`), like every other piece of view
 * state (D39); a saved view is a name for a set of URL parameters, stored
 * on the server for the user and optionally shared with the tenant.
 */
export interface ColumnDef { key: string; label: string; width: string; always?: boolean }

/** Valid column keys from a `cols` value, in order, without duplicates; the default when nothing valid is left. */
export function parseCols(value: string | undefined, all: readonly ColumnDef[], defaults: readonly string[]): string[] {
  if (!value) return [...defaults];
  const known = new Set(all.map((c) => c.key));
  const out = [...new Set(value.split(',').map((x) => x.trim()).filter((k) => known.has(k)))];
  for (const c of all) if (c.always && !out.includes(c.key)) out.unshift(c.key);
  return out.length ? out : [...defaults];
}

/** `cols` for the URL: omitted when it is the default. */
export const colsParam = (keys: readonly string[], defaults: readonly string[]) => (keys.join(',') === defaults.join(',') ? undefined : keys.join(','));

/** CSS grid columns for the chosen keys, after any fixed leading columns. */
export function gridColumns(keys: readonly string[], all: readonly ColumnDef[], lead: readonly string[] = []): string {
  const by = new Map(all.map((c) => [c.key, c]));
  return [...lead, ...keys.map((k) => by.get(k)?.width ?? '120px')].join(' ');
}

export function move<T>(list: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x!);
  return out;
}

export interface SavedView { id: string; page: string; name: string; query: Record<string, string | number | boolean>; columns: string[] | null; shared: boolean; mine: boolean; owner_name?: string; version: number }

/** Normalise URL search params for comparing views: empty values dropped, keys sorted, values as strings. */
export function normalise(q: Record<string, unknown>, ignore: readonly string[] = []): string {
  return JSON.stringify(Object.keys(q).filter((k) => !ignore.includes(k) && q[k] !== undefined && q[k] !== null && q[k] !== '').sort().map((k) => [k, String(q[k])]));
}

/** Whether the current URL search shows exactly this saved view (filters and columns). */
export function viewMatches(search: Record<string, unknown>, v: Pick<SavedView, 'query' | 'columns'>, defaults: readonly string[]): boolean {
  const { cols, ...rest } = search as { cols?: string };
  const want = v.columns?.length ? v.columns.join(',') : defaults.join(',');
  const have = cols ?? defaults.join(',');
  return normalise(rest) === normalise(v.query) && want === have;
}

/** The URL search that shows a saved view. */
export function searchFor(v: Pick<SavedView, 'query' | 'columns'>, defaults: readonly string[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, x] of Object.entries(v.query)) out[k] = String(x);
  out.cols = v.columns?.length ? colsParam(v.columns, defaults) : undefined;
  return out;
}
