/**
 * Durable jobs (P4 §7, D24, D31, D44). ops.job is both the record behind
 * /api/v1/jobs and the queue: workers claim with FOR UPDATE SKIP LOCKED, hold
 * a lease they renew while working, and finish with a write that only succeeds
 * if they still own the job (worker_node + status), so a worker whose lease
 * expired cannot overwrite the job's new owner.
 *
 *   enqueue (in the caller's tenant transaction, with its outbox events)
 *     -> queued -> running (lease) -> succeeded | failed | cancelled
 *                         \-> lease expired / retryable error -> queued (back-off)
 *
 * One writer per OLT: jobs with olt_id run one at a time per OLT, enforced by
 * a unique index (migration 200), not by luck.
 * Priority: 0 is most urgent, default 5.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database, Tx } from './db.ts';
import { isUniqueViolation } from './db.ts';
import { emit } from './outbox.ts';
import { Problem, toProblem } from './errors.ts';
import type { JobTable } from './schema.ts';
import type { Selectable } from 'kysely';

export type JobRow = Selectable<JobTable>;

export interface EnqueueInput {
  readonly tenantId: string;
  readonly kind: string;
  readonly input?: Record<string, unknown>;
  readonly requestedBy: { readonly type: JobTable['requested_by_type']; readonly id?: string | null };
  readonly requestId?: string | null;
  readonly priority?: number;
  readonly oltId?: string | null;
  readonly target?: { readonly type: string; readonly id: string } | null;
  readonly parentJobId?: string | null;
  readonly dryRun?: boolean;
  readonly maxAttempts?: number;
  readonly runAfter?: Date;
}

/** Create a job in the caller's (tenant) transaction. Returns the job row. */
export async function enqueue(tx: Tx, j: EnqueueInput): Promise<JobRow> {
  if (j.priority !== undefined && (!Number.isInteger(j.priority) || j.priority < 0 || j.priority > 9)) throw new RangeError('priority must be 0..9');
  return tx.insertInto('ops.job').values({
    tenant_id: j.tenantId,
    kind: j.kind,
    input: JSON.stringify(j.input ?? {}),
    requested_by_type: j.requestedBy.type,
    requested_by_id: j.requestedBy.id ?? null,
    request_id: j.requestId ?? null,
    priority: j.priority ?? 5,
    olt_id: j.oltId ?? null,
    target_type: j.target?.type ?? null,
    target_id: j.target?.id ?? null,
    parent_job_id: j.parentJobId ?? null,
    dry_run: j.dryRun ?? false,
    max_attempts: j.maxAttempts ?? 3,
    ...(j.runAfter ? { run_after: j.runAfter } : {}),
    plan: null, result: null, error: null, worker_node: null, started_at: null, finished_at: null, cancel_requested_at: null, lease_expires_at: null,
  }).returningAll().executeTakeFirstOrThrow();
}

/** Ask a job to stop. Queued jobs are cancelled at once; running ones see ctx.signal. */
export async function requestCancel(tx: Tx, jobId: string): Promise<JobRow> {
  const cur = await tx.selectFrom('ops.job').selectAll().where('id', '=', jobId).forUpdate().executeTakeFirst();
  if (!cur) throw new Problem('not_found', 'No such job.');
  if (cur.status === 'queued') {
    const row = await tx.updateTable('ops.job').set({ status: 'cancelled', cancel_requested_at: sql`now()`, finished_at: sql`now()` }).where('id', '=', jobId).returningAll().executeTakeFirstOrThrow();
    await emit(tx, { tenantId: row.tenant_id, type: 'job.failed', subjectType: 'job', subjectId: row.id, data: jobEventData(row) });
    return row;
  }
  if (cur.status !== 'running') throw new Problem('job_not_cancellable', `Job is already ${cur.status}.`);
  return tx.updateTable('ops.job').set({ cancel_requested_at: sql`coalesce(cancel_requested_at, now())` }).where('id', '=', jobId).returningAll().executeTakeFirstOrThrow();
}

export function jobEventData(j: JobRow) {
  return { job: { id: j.id, kind: j.kind, status: j.status, target_type: j.target_type, target_id: j.target_id, olt_id: j.olt_id, attempts: j.attempts, result: j.result, error: j.error } };
}

/** What a handler gets. Database work for the job's tenant goes through ctx.tx. */
export interface JobContext {
  readonly job: JobRow;
  readonly signal: AbortSignal;
  /** Run fn in a transaction scoped to the job's tenant. */
  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Report progress 0..100 (persisted, throttled). */
  progress(pct: number): Promise<void>;
  readonly log: Log;
}
export type JobHandler = (ctx: JobContext) => Promise<unknown>;

/**
 * Return this from a handler to end a job with a status other than plain
 * success: `succeeded_with_warnings`, or `rolled_back` / `failed` with a
 * result (what was done and undone) and a problem.
 */
export class JobOutcome {
  readonly status: 'succeeded_with_warnings' | 'rolled_back' | 'failed';
  readonly result: unknown;
  readonly error: Problem | null;
  constructor(status: JobOutcome['status'], result: unknown, error: Problem | null = null) { this.status = status; this.result = result; this.error = error; }
}

/** Throw this (or a Problem with extra.retryable) for transient failures. */
export class RetryableError extends Error {
  readonly delayMs: number | undefined;
  constructor(message: string, delayMs?: number) { super(message); this.name = 'RetryableError'; this.delayMs = delayMs; }
}

interface Log { info(o: object, m?: string): void; warn(o: object, m?: string): void; error(o: object, m?: string): void }

export interface RunnerOptions {
  readonly nodeId: string;
  readonly concurrency?: number; // parallel jobs in this process
  readonly leaseMs?: number; // lease length; renewed every leaseMs/3
  readonly pollMs?: number; // idle poll interval
  readonly reapEveryMs?: number; // how often to recover expired leases
  readonly backoffBaseMs?: number; // retry delay = base * 2^(attempt-1), max 5 min
}

export class JobRunner {
  private readonly handlers = new Map<string, JobHandler>();
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private stopped = true;
  private loop: NodeJS.Timeout | null = null;
  private renew: NodeJS.Timeout | null = null;
  private lastReap = 0;
  private wake: (() => void) | null = null;
  readonly stats = { claimed: 0, succeeded: 0, failed: 0, retried: 0, cancelled: 0, recovered: 0, claimConflicts: 0 };
  private readonly o: Required<RunnerOptions>;
  private readonly db: Database;
  private readonly log: Log;

  constructor(db: Database, log: Log, o: RunnerOptions) {
    this.db = db;
    this.log = log;
    this.o = { concurrency: 4, leaseMs: 60_000, pollMs: 1000, reapEveryMs: 15_000, backoffBaseMs: 5_000, ...o };
  }

  register(kind: string, handler: JobHandler) {
    if (this.handlers.has(kind)) throw new Error(`job kind ${kind} already has a handler`);
    this.handlers.set(kind, handler);
  }

  get kinds() { return [...this.handlers.keys()]; }
  get running() { return this.active.size; }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.renew = setInterval(() => void this.renewLeases(), Math.max(250, Math.floor(this.o.leaseMs / 3)));
    this.renew.unref();
    void this.pump();
  }

  /** Wake the claim loop now (e.g. right after enqueue in this process). */
  poke() { this.wake?.(); }

  private async pump() {
    while (!this.stopped) {
      try {
        if (Date.now() - this.lastReap > this.o.reapEveryMs) await this.reap();
        let claimed = 0;
        while (!this.stopped && this.active.size < this.o.concurrency) {
          const job = await this.claim();
          if (!job) break;
          claimed++;
          this.run(job);
        }
        if (claimed && this.active.size < this.o.concurrency) continue;
      } catch (err) {
        this.log.warn({ err: (err as Error).message }, 'job claim failed');
      }
      await new Promise<void>((r) => { this.wake = r; this.loop = setTimeout(r, this.o.pollMs); this.loop.unref(); });
      this.wake = null;
    }
  }

  /** Claim one due job this runner can handle, or null. */
  async claim(): Promise<JobRow | null> {
    const kinds = this.kinds;
    if (!kinds.length) return null;
    try {
      return await this.db.system(async (tx) => {
        const r = await sql<JobRow>`
          WITH cand AS (
            SELECT j.id FROM ops.job j
             WHERE j.status = 'queued' AND j.run_after <= now() AND j.kind = ANY(${kinds}::text[])
               AND (j.olt_id IS NULL OR NOT EXISTS (
                     SELECT 1 FROM ops.job b WHERE b.olt_id = j.olt_id AND b.status = 'running'))
             ORDER BY j.priority, j.run_after, j.id
             LIMIT 1
             FOR UPDATE SKIP LOCKED)
          UPDATE ops.job j
             SET status = 'running', attempts = j.attempts + 1, worker_node = ${this.o.nodeId},
                 started_at = coalesce(j.started_at, now()),
                 lease_expires_at = now() + make_interval(secs => ${this.o.leaseMs / 1000})
            FROM cand WHERE j.id = cand.id
          RETURNING j.*`.execute(tx);
        return r.rows[0] ?? null;
      });
    } catch (err) {
      // Another worker just started a job for the same OLT (unique index).
      if (isUniqueViolation(err)) { this.stats.claimConflicts++; return null; }
      throw err;
    }
  }

  private run(job: JobRow) {
    this.stats.claimed++;
    const abort = new AbortController();
    const log = { info: (o: object, m?: string) => this.log.info({ job_id: job.id, kind: job.kind, ...o }, m), warn: (o: object, m?: string) => this.log.warn({ job_id: job.id, kind: job.kind, ...o }, m), error: (o: object, m?: string) => this.log.error({ job_id: job.id, kind: job.kind, ...o }, m) };
    let lastProgress = 0;
    const ctx: JobContext = {
      job,
      signal: abort.signal,
      log,
      tx: (fn) => this.db.tenant(job.tenant_id, fn),
      progress: async (pct) => {
        const p = Math.max(0, Math.min(99, Math.round(pct)));
        if (Date.now() - lastProgress < 1000) return;
        lastProgress = Date.now();
        await this.db.system((tx) => tx.updateTable('ops.job').set({ progress: p }).where('id', '=', job.id).where('worker_node', '=', this.o.nodeId).where('status', '=', 'running').execute());
      },
    };
    const handler = this.handlers.get(job.kind)!;
    const done = (async () => {
      try {
        const result = await handler(ctx);
        if (result instanceof JobOutcome) await this.finish(job, result.status, result.result ?? null, result.error ? result.error.toJSON() : null);
        else if (abort.signal.aborted && abort.signal.reason === 'cancel') await this.finish(job, 'cancelled', null, null);
        else await this.finish(job, 'succeeded', result ?? null, null);
      } catch (err) {
        await this.fail(job, err, abort.signal);
      }
    })()
      .catch((err) => log.error({ err: (err as Error).message }, 'could not record job outcome (lease will expire and the job will be retried)'))
      .finally(() => { this.active.delete(job.id); this.poke(); });
    this.active.set(job.id, { abort, done });
  }

  private async fail(job: JobRow, err: unknown, signal: AbortSignal) {
    if (signal.aborted && signal.reason === 'cancel') { await this.finish(job, 'cancelled', null, null); return; }
    const p = err instanceof RetryableError ? new Problem('unavailable', err.message) : toProblem(err);
    const retryable = err instanceof RetryableError || p.extra.retryable === true;
    if (!(err instanceof Problem) && !(err instanceof RetryableError)) this.log.error({ job_id: job.id, kind: job.kind, err: (err as Error)?.stack ?? String(err) }, 'job handler threw');
    if (retryable && job.attempts < job.max_attempts && !signal.aborted) {
      const delay = err instanceof RetryableError && err.delayMs !== undefined ? err.delayMs : this.backoff(job.attempts);
      const ok = await this.db.system(async (tx) => {
        const r = await tx.updateTable('ops.job')
          .set({ status: 'queued', worker_node: null, lease_expires_at: null, run_after: sql`now() + make_interval(secs => ${delay / 1000})`, error: JSON.stringify(p.toJSON()) })
          .where('id', '=', job.id).where('worker_node', '=', this.o.nodeId).where('status', '=', 'running').executeTakeFirst();
        return Number(r.numUpdatedRows) === 1;
      });
      if (ok) { this.stats.retried++; this.log.info({ job_id: job.id, attempt: job.attempts, retry_in_ms: delay, reason: p.detail }, 'job will be retried'); }
      return;
    }
    await this.finish(job, 'failed', null, p.toJSON());
  }

  private backoff(attempt: number) { return Math.min(300_000, this.o.backoffBaseMs * 2 ** Math.max(0, attempt - 1)); }

  /** Final write, fenced on ownership. Emits job.succeeded / job.failed. */
  private async finish(job: JobRow, status: 'succeeded' | 'succeeded_with_warnings' | 'rolled_back' | 'failed' | 'cancelled', result: unknown, error: unknown) {
    const row = await this.db.system(async (tx) => {
      const r = await tx.updateTable('ops.job')
        .set({ status, result: result === null ? null : JSON.stringify(result), error: error === null ? null : JSON.stringify(error), progress: status.startsWith('succeeded') ? 100 : sql`progress`, finished_at: sql`now()`, lease_expires_at: null })
        .where('id', '=', job.id).where('worker_node', '=', this.o.nodeId).where('status', '=', 'running')
        .returningAll().executeTakeFirst();
      if (r) await emit(tx, { tenantId: r.tenant_id, type: status.startsWith('succeeded') ? 'job.succeeded' : 'job.failed', subjectType: 'job', subjectId: r.id, data: jobEventData(r) });
      return r;
    });
    if (!row) { this.log.warn({ job_id: job.id }, 'job outcome discarded: this worker no longer owns the job (lease expired)'); return; }
    this.stats[status.startsWith('succeeded') ? 'succeeded' : status === 'cancelled' ? 'cancelled' : 'failed']++;
  }

  /** Renew leases of running jobs and pass on cancellation requests. */
  private async renewLeases() {
    if (!this.active.size) return;
    try {
      const ids = [...this.active.keys()];
      const rows = await this.db.system(async (tx) => (await sql<{ id: string; cancel: boolean }>`
        UPDATE ops.job SET lease_expires_at = now() + make_interval(secs => ${this.o.leaseMs / 1000})
         WHERE id = ANY(${ids}::uuid[]) AND worker_node = ${this.o.nodeId} AND status = 'running'
        RETURNING id, cancel_requested_at IS NOT NULL AS cancel`.execute(tx)).rows);
      const owned = new Set(rows.map((r) => r.id));
      for (const r of rows) if (r.cancel) this.active.get(r.id)?.abort.abort('cancel');
      // Lost ownership (lease expired and someone else took over): stop working on it.
      for (const id of ids) if (!owned.has(id)) this.active.get(id)?.abort.abort('lost');
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'lease renewal failed');
    }
  }

  /** Recover jobs whose worker died: requeue, or fail after max_attempts. */
  async reap(): Promise<number> {
    this.lastReap = Date.now();
    const rows = await this.db.system(async (tx) => {
      const r = await sql<JobRow>`
        UPDATE ops.job SET
          status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
          worker_node = NULL, lease_expires_at = NULL,
          run_after = now(),
          finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END,
          error = CASE WHEN attempts < max_attempts THEN error ELSE ${JSON.stringify(new Problem('unavailable', 'The worker running this job stopped responding and the attempt limit was reached.').toJSON())}::jsonb END
         WHERE id IN (SELECT id FROM ops.job WHERE status = 'running' AND lease_expires_at < now() LIMIT 500 FOR UPDATE SKIP LOCKED)
        RETURNING *`.execute(tx);
      for (const j of r.rows) if (j.status === 'failed') await emit(tx, { tenantId: j.tenant_id, type: 'job.failed', subjectType: 'job', subjectId: j.id, data: jobEventData(j) });
      return r.rows;
    });
    if (rows.length) { this.stats.recovered += rows.length; this.log.warn({ jobs: rows.map((r) => r.id) }, 'recovered jobs from expired leases'); }
    return rows.length;
  }

  /** Stop claiming; give running jobs until the deadline, then abandon them (their leases expire and they are retried). */
  async stop(deadlineMs = 25_000) {
    this.stopped = true;
    if (this.loop) clearTimeout(this.loop);
    this.wake?.();
    const all = Promise.all([...this.active.values()].map((a) => a.done));
    let t: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise((r) => { t = setTimeout(r, deadlineMs); })]);
    clearTimeout(t);
    if (this.renew) clearInterval(this.renew);
    for (const a of this.active.values()) a.abort.abort('shutdown');
  }
}

export const newNodeId = (hostname: string) => `${hostname}:${process.pid}:${randomUUID().slice(0, 8)}`;
