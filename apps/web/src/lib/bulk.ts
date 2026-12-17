/** Run one request per item with a small concurrency limit (D119): no server bulk endpoint, each item stays its own audited job. Pure: unit-tested. */
export interface BulkResult<T> { item: T; ok: boolean; error?: string }

export async function runPool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<unknown>,
  onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<BulkResult<T>[]> {
  const out: BulkResult<T>[] = new Array(items.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const item = items[i]!;
      if (signal?.aborted) { out[i] = { item, ok: false, error: 'cancelled' }; }
      else {
        try { await fn(item); out[i] = { item, ok: true }; }
        catch (e) { out[i] = { item, ok: false, error: e instanceof Error ? e.message : String(e) }; }
      }
      onProgress?.(++done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** Retry a call that the server refused with 429, waiting the advised `retry_after` seconds (default 2), at most `tries` times. */
export async function with429Retry<R>(call: () => Promise<R>, tries = 3, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<R> {
  for (let i = 0; ; i++) {
    try { return await call(); }
    catch (e) {
      const x = e as { status?: number; problem?: { retry_after?: number } };
      if (x.status !== 429 || i >= tries) throw e;
      await sleep(Math.min(30, x.problem?.retry_after ?? 2) * 1000);
    }
  }
}
