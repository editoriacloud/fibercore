/**
 * Leader election for singleton roles (scheduler; NFR-SCAL-003) with a
 * session-level PostgreSQL advisory lock on a dedicated connection.
 *
 * If the leader's process or connection dies, PostgreSQL releases the lock
 * and another instance takes over at its next attempt. No extra service
 * (no Redis, no etcd) is needed, so this also works on cPanel, where
 * Passenger may run several copies of the app.
 */

import pg from 'pg';

export const LEADER_KEY = [0x46437265, 2] as const; // 'FCre', 2 = scheduler

export interface LeaderOptions {
  readonly databaseUrl: string;
  readonly retryMs?: number;
  readonly heartbeatMs?: number;
  readonly onChange?: (leader: boolean) => void;
  readonly log: { info(o: object, m?: string): void; warn(o: object, m?: string): void };
}

export class LeaderElector {
  private client: pg.Client | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  leader = false;
  private readonly o: Required<Omit<LeaderOptions, 'onChange'>> & Pick<LeaderOptions, 'onChange'>;

  constructor(o: LeaderOptions) {
    this.o = { retryMs: 5_000, heartbeatMs: 5_000, ...o };
  }

  start(): void { void this.attempt(); }

  private set(v: boolean) {
    if (v !== this.leader) {
      this.leader = v;
      this.o.log.info({ leader: v }, v ? 'became scheduler leader' : 'lost scheduler leadership');
      this.o.onChange?.(v);
    }
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => void (this.leader ? this.heartbeat() : this.attempt()), ms);
    this.timer.unref();
  }

  private async attempt() {
    try {
      if (!this.client) {
        const c = new pg.Client({ connectionString: this.o.databaseUrl, application_name: 'fibercore-leader' });
        c.on('error', () => this.drop());
        await c.connect();
        this.client = c;
      }
      const { rows } = await this.client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS ok', [LEADER_KEY[0], LEADER_KEY[1]]);
      this.set(rows[0]!.ok);
    } catch (err) {
      this.o.log.warn({ err: (err as Error).message }, 'leader election attempt failed');
      this.drop();
    }
    this.schedule(this.leader ? this.o.heartbeatMs : this.o.retryMs);
  }

  private async heartbeat() {
    try {
      await this.client!.query('SELECT 1');
    } catch {
      this.drop();
    }
    this.schedule(this.leader ? this.o.heartbeatMs : this.o.retryMs);
  }

  private drop() {
    this.set(false);
    const c = this.client;
    this.client = null;
    c?.end().catch(() => undefined);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const c = this.client;
    this.client = null;
    if (c) {
      if (this.leader) await c.query('SELECT pg_advisory_unlock($1, $2)', [LEADER_KEY[0], LEADER_KEY[1]]).catch(() => undefined);
      await c.end().catch(() => undefined);
    }
    this.set(false);
  }
}
