/** Keeps only known string parameters, so a hand-edited URL cannot inject odd values into API queries. */
export function pick<K extends string>(s: Record<string, unknown>, keys: readonly K[], max = 200): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const k of keys) { const v = s[k]; if (typeof v === 'string' && v.length > 0 && v.length <= max) out[k] = v; }
  return out;
}

