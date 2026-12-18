/**
 * One LISTEN connection per process (DATABASE_SESSION_URL) for every channel
 * the process needs: committed events for the realtime gateway, and the
 * collector call queue (FC-P10-009). It reconnects after a failure and tells
 * subscribers, who must then look for anything they missed: NOTIFY is
 * delivered only to connected listeners.
 */
import pg from 'pg';

type Log = { warn(o: object, m?: string): void };

export class PgListener {
  private client: pg.Client | null = null;
  private stopped = false;
  private retry: NodeJS.Timeout | null = null;
  private readonly handlers = new Map<string, ((payload: string) => void)[]>();
  private readonly reconnected: (() => void)[] = [];
  private readonly sessionUrl: string;
  private readonly log: Log;
  private everConnected = false;
  connected = false;

  constructor(sessionUrl: string, log: Log) { this.sessionUrl = sessionUrl; this.log = log; }

  /** Subscribe before start(). */
  on(channel: string, fn: (payload: string) => void) {
    if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error(`bad channel name ${channel}`);
    const h = this.handlers.get(channel);
    if (h) h.push(fn); else this.handlers.set(channel, [fn]);
  }

  /** Called after every reconnect (not the first connect). */
  onReconnect(fn: () => void) { this.reconnected.push(fn); }

  get channels() { return [...this.handlers.keys()]; }

  async start(): Promise<void> {
    if (this.stopped || !this.handlers.size) return;
    const again = this.everConnected;
    const c = new pg.Client({ connectionString: this.sessionUrl, application_name: 'fibercore-events' });
    c.on('error', () => this.reconnect());
    c.on('end', () => this.reconnect());
    c.on('notification', (n) => { for (const fn of this.handlers.get(n.channel) ?? []) { try { fn(n.payload ?? ''); } catch (e) { this.log.warn({ channel: n.channel, err: (e as Error).message }, 'notification handler failed'); } } });
    try {
      await c.connect();
      for (const ch of this.handlers.keys()) await c.query(`LISTEN ${ch}`);
      this.client = c;
      this.connected = true;
      if (again) for (const fn of this.reconnected) fn();
      this.everConnected = true;
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'listener connect failed; retrying');
      c.end().catch(() => undefined);
      this.reconnect();
    }
  }

  private reconnect() {
    this.connected = false;
    if (this.stopped || this.retry) return;
    const c = this.client; this.client = null;
    c?.removeAllListeners(); c?.end().catch(() => undefined);
    this.retry = setTimeout(() => { this.retry = null; void this.start(); }, 2000);
    this.retry.unref();
  }

  async stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    const c = this.client; this.client = null; this.connected = false;
    if (c) { c.removeAllListeners(); await c.end().catch(() => undefined); }
  }
}
