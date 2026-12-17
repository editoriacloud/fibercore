/**
 * Keeps only known parameters as strings, so a hand-edited URL cannot inject odd
 * values into API queries. The router parses `?z=16` or `?q=12345` as numbers;
 * finite numbers are kept as their text.
 */
export function pick<K extends string>(s: Record<string, unknown>, keys: readonly K[], max = 200): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const k of keys) {
    const raw = s[k];
    const v = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : raw;
    if (typeof v === 'string' && v.length > 0 && v.length <= max) out[k] = v;
  }
  return out;
}

/** A number for the URL: written bare (`z=16`), read back as text by pick(). */
export const urlNumber = (n: number) => n as unknown as string;

