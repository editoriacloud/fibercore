/**
 * Transactional outbox (P3 §8, D27). A state change and its event are written
 * in the same transaction with emit(); the dispatcher later hands committed
 * events to sinks (webhooks, notifications: later modules) and announces them
 * with NOTIFY so every API process can push them to its realtime clients.
 *
 * Ordering: a subject's events carry a per-subject `sequence`; with several
 * dispatchers, batches may be published out of global order, so receivers
 * order by sequence (P4 §10.1).
 */
import { sql } from 'kysely';
import pg from 'pg';
import type { Database, Tx } from './db.ts';

export interface NewEvent {
  readonly tenantId: string;
  readonly type: string;
  readonly subjectType: string; // singular: "onu", "olt", "job"
  readonly subjectId: string;
  readonly data: Record<string, unknown>;
}

export interface OutboxRow {
  id: string;
  event_id: string;
  tenant_id: string;
  type: string;
  subject_type: string;
  subject_id: string;
  subject_seq: string | number;
  occurred_at: Date;
  data: unknown;
}

export interface CloudEvent {
  specversion: '1.0';
  id: string;
  source: string;
  type: string;
  time: string;
  subject: string;
  tenantid: string;
  sequence: string;
  datacontenttype: 'application/json';
  data: unknown;
}

/** Write an event in the caller's transaction. */
export async function emit(tx: Tx, e: NewEvent): Promise<{ eventId: string; sequence: string }> {
  const r = await tx
    .insertInto('intg.outbox_event')
    .values({
      tenant_id: e.tenantId,
      type: e.type,
      subject_type: e.subjectType,
      subject_id: e.subjectId,
      subject_seq: sql<string>`intg.next_subject_seq(${e.tenantId}::uuid, ${e.subjectType}, ${e.subjectId}::uuid)`,
      data: JSON.stringify(e.data),
    })
    .returning(['event_id', 'subject_seq'])
    .executeTakeFirstOrThrow();
  return { eventId: r.event_id, sequence: String(r.subject_seq) };
}

export function toCloudEvent(row: OutboxRow, installationId: string): CloudEvent {
  return {
    specversion: '1.0',
    id: row.event_id,
    source: `/fibercore/${installationId}/tenants/${row.tenant_id}`,
    type: row.type,
    time: new Date(row.occurred_at).toISOString(),
    subject: `${row.subject_type}s/${row.subject_id}`,
    tenantid: row.tenant_id,
    sequence: String(row.subject_seq),
    datacontenttype: 'application/json',
    data: row.data,
  };
}

/** A consumer of committed events. Runs inside the dispatch transaction. */
export interface OutboxSink {
  readonly name: string;
  deliver(tx: Tx, events: readonly CloudEvent[]): Promise<void>;
}

export const NOTIFY_CHANNEL = 'fc_events';

interface Log { info(o: object, m?: string): void; warn(o: object, m?: string): void; error(o: object, m?: string): void }

export class OutboxDispatcher {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private stopped = false;
  private lastPurge = Date.now(); // first purge 10 min after start, not on every restart
  published = 0;

  private readonly db: Database;
  private readonly sinks: readonly OutboxSink[];
  private readonly installationId: string;
  private readonly log: Log;
  private readonly o: { batch?: number; intervalMs?: number; retainMs?: number };

  constructor(db: Database, sinks: readonly OutboxSink[], installationId: string, log: Log, o: { batch?: number; intervalMs?: number; retainMs?: number } = {}) {
    this.db = db; this.sinks = sinks; this.installationId = installationId; this.log = log; this.o = o;
  }

  start() { this.schedule(0); }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick()
        .then((n) => this.schedule(n === (this.o.batch ?? 200) ? 0 : (this.o.intervalMs ?? 250)))
        .catch((err) => { this.log.warn({ err: (err as Error).message }, 'outbox dispatch failed; retrying'); this.schedule(2000); });
    }, ms);
    this.timer.unref();
  }

  /** Publish one batch; returns how many events it published. */
  async tick(): Promise<number> {
    const n = await this.db.system(async (tx) => {
      const rows = (await sql<OutboxRow>`
        SELECT id, event_id, tenant_id, type, subject_type, subject_id, subject_seq, occurred_at, data
          FROM intg.outbox_event
         WHERE published_at IS NULL
         ORDER BY id
         LIMIT ${this.o.batch ?? 200}
         FOR UPDATE SKIP LOCKED`.execute(tx)).rows;
      if (!rows.length) return 0;
      const events = rows.map((r) => toCloudEvent(r, this.installationId));
      for (const s of this.sinks) await s.deliver(tx, events);
      const ids = rows.map((r) => r.id);
      await sql`UPDATE intg.outbox_event SET published_at = now() WHERE id = ANY(${ids}::bigint[])`.execute(tx);
      // Delivered to listeners only when this transaction commits.
      await sql`SELECT pg_notify(${NOTIFY_CHANNEL}, ${JSON.stringify({ ids })})`.execute(tx);
      return rows.length;
    });
    this.published += n;
    if (Date.now() - this.lastPurge > 600_000) await this.purge();
    return n;
  }

  /** Delete published events after the retention window (default 24 h). */
  async purge(): Promise<number> {
    this.lastPurge = Date.now();
    const retainSec = Math.round((this.o.retainMs ?? 86_400_000) / 1000);
    return this.db.system(async (tx) => {
      const r = await sql`DELETE FROM intg.outbox_event WHERE id IN (
        SELECT id FROM intg.outbox_event WHERE published_at < now() - make_interval(secs => ${retainSec}) LIMIT 10000)`.execute(tx);
      return Number(r.numAffectedRows ?? 0);
    });
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }
}

/**
 * Receives published events in an API process (LISTEN on a session
 * connection, DATABASE_SESSION_URL) and hands them to a callback, e.g. the
 * realtime gateway. Best effort: after a reconnect clients reconcile through
 * the REST API, using `sequence` to spot gaps.
 */
export class EventListener {
  private client: pg.Client | null = null;
  private stopped = false;
  private retry: NodeJS.Timeout | null = null;
  connected = false;

  private readonly sessionUrl: string;
  private readonly db: Database;
  private readonly installationId: string;
  private readonly onEvents: (events: CloudEvent[]) => void;
  private readonly log: Log;

  constructor(sessionUrl: string, db: Database, installationId: string, onEvents: (events: CloudEvent[]) => void, log: Log) {
    this.sessionUrl = sessionUrl; this.db = db; this.installationId = installationId; this.onEvents = onEvents; this.log = log;
  }

  async start(): Promise<void> {
    if (this.stopped) return;
    const c = new pg.Client({ connectionString: this.sessionUrl, application_name: 'fibercore-events' });
    c.on('error', () => this.reconnect());
    c.on('end', () => this.reconnect());
    c.on('notification', (n) => { if (n.channel === NOTIFY_CHANNEL && n.payload) void this.fetch(n.payload); });
    try {
      await c.connect();
      await c.query(`LISTEN ${NOTIFY_CHANNEL}`);
      this.client = c;
      this.connected = true;
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'event listener connect failed; retrying');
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

  private async fetch(payload: string) {
    try {
      const { ids } = JSON.parse(payload) as { ids: string[] };
      const rows = await this.db.system(async (tx) => (await sql<OutboxRow>`
        SELECT id, event_id, tenant_id, type, subject_type, subject_id, subject_seq, occurred_at, data
          FROM intg.outbox_event WHERE id = ANY(${ids}::bigint[]) ORDER BY id`.execute(tx)).rows);
      if (rows.length) this.onEvents(rows.map((r) => toCloudEvent(r, this.installationId)));
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'could not load announced events');
    }
  }

  async stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    const c = this.client; this.client = null; this.connected = false;
    if (c) { c.removeAllListeners(); await c.end().catch(() => undefined); }
  }
}
