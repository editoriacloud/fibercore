/**
 * Fixed-window rate limiter (P4 §9). In-memory, so limits are per process;
 * the Redis-backed store (standard/large tiers) plugs in behind the same API.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { n: number; reset: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private sweep = Date.now();
  constructor(limit: number, windowMs: number) { this.limit = limit; this.windowMs = windowMs; }

  /** Count a hit. Returns null when allowed, or the seconds to wait. */
  hit(key: string, now = Date.now()): number | null {
    if (now - this.sweep > this.windowMs) { for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k); this.sweep = now; }
    let e = this.hits.get(key);
    if (!e || e.reset <= now) { e = { n: 0, reset: now + this.windowMs }; this.hits.set(key, e); }
    e.n++;
    return e.n > this.limit ? Math.ceil((e.reset - now) / 1000) : null;
  }
  get size() { return this.hits.size; }
}

/** Counts hits by name; in a cluster the supervisor counts for every process (FC-P10-008). */
export interface Limiter { hit(key: string): Promise<number | null> }
type SharedHit = (name: string, limit: number, windowMs: number, key: string) => Promise<number | null>;
let shared: SharedHit | null = null;

/** Installed by a cluster child: hits go to the supervisor. */
export function useSharedLimits(fn: SharedHit | null) { shared = fn; }

/** A limiter that is shared across the processes of a cluster, and local otherwise or when the supervisor does not answer. */
export function limiter(name: string, limit: number, windowMs: number): Limiter {
  const local = new RateLimiter(limit, windowMs);
  return { hit: async (key) => (shared ? shared(name, limit, windowMs, key).catch(() => local.hit(key)) : local.hit(key)) };
}
