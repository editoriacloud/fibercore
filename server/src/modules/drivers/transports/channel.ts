/**
 * A ByteChannel that keeps what arrives before anyone listens, so the login
 * banner can be read (for detection) and then thrown away before the CLI
 * engine takes over with a clean prompt.
 */
import type { ByteChannel } from '../sdk.ts';

export class BufferedChannel implements ByteChannel {
  private buf: string[] = [];
  private readonly data = new Set<(c: string) => void>();
  private readonly closed = new Set<(r?: Error) => void>();
  private closeReason: Error | undefined;
  private isClosed = false;
  private lastData = Date.now();
  private readonly writer: (s: string) => void;
  constructor(writer: (s: string) => void) { this.writer = writer; }

  /** Called by the transport for every decoded chunk. */
  push(chunk: string) {
    this.lastData = Date.now();
    if (this.data.size === 0) this.buf.push(chunk);
    else for (const l of [...this.data]) l(chunk);
  }
  end(reason?: Error) {
    if (this.isClosed) return;
    this.isClosed = true;
    this.closeReason = reason;
    for (const l of [...this.closed]) l(reason);
  }
  write(s: string) { if (!this.isClosed) this.writer(s); }
  onData(l: (c: string) => void) {
    this.data.add(l);
    if (this.buf.length) { const b = this.buf; this.buf = []; for (const c of b) l(c); }
    return () => this.data.delete(l);
  }
  onClose(l: (r?: Error) => void) {
    if (this.isClosed) { queueMicrotask(() => l(this.closeReason)); return () => {}; }
    this.closed.add(l);
    return () => this.closed.delete(l);
  }
  get text() { return this.buf.join(''); }

  /**
   * Wait until the device has been quiet for quietMs (or maxMs passed), then
   * return and drop everything buffered: the banner and first prompt.
   */
  async settle(quietMs = 300, maxMs = 5000): Promise<string> {
    const start = Date.now();
    this.lastData = Math.max(this.lastData, start);
    while (!this.isClosed && Date.now() - start < maxMs) {
      const idle = Date.now() - this.lastData;
      if (idle >= quietMs && this.buf.length) break;
      await new Promise((r) => setTimeout(r, Math.max(10, Math.min(50, quietMs - idle))));
    }
    if (this.isClosed) throw Object.assign(new Error(`connection closed: ${this.closeReason?.message ?? 'eof'}`), { closed: true });
    const t = this.text;
    this.buf = [];
    return t;
  }
}
