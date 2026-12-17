/**
 * Short-lived shared results (FC-P10-007).
 *
 * An aggregate that many clients ask for at once (the dashboard reports: the
 * web UI refetches them within a second of every ONU, OLT and alarm event) is
 * computed once and shared: callers with the same key within `ttlMs` get the
 * same promise, including while it is still running, so a burst of identical
 * requests costs one query. A failed load is not kept. Per process and
 * bounded; the oldest entry goes first.
 *
 * The key must hold everything that decides the answer (tenant, the caller's
 * scope for the permission involved, the parameters); see reports.
 */
export class SharedResults<T> {
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly entries = new Map<string, { at: number; value: Promise<T> }>();
  hits = 0;
  misses = 0;

  constructor(ttlMs: number, max = 500) { this.ttlMs = ttlMs; this.max = max; }

  get(key: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
    if (this.ttlMs <= 0) return load();
    const e = this.entries.get(key);
    if (e && now - e.at < this.ttlMs) { this.hits++; return e.value; }
    this.misses++;
    const value = load();
    this.entries.delete(key);
    this.entries.set(key, { at: now, value });
    value.catch(() => { if (this.entries.get(key)?.value === value) this.entries.delete(key); });
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }

  get size() { return this.entries.size; }
}
