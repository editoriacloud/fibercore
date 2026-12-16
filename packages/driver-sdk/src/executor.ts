/**
 * PlanExecutor: the only component that changes device state.
 *
 * Semantics (FC-P5-001 §6):
 *  - One writer per OLT at a time (OltLock). Reads do not take the lock.
 *  - Steps run in order. Every step's status is persisted before and after it
 *    runs, so a crashed worker can resume.
 *  - If a step fails, the compensations of the completed steps (and of the
 *    failed step itself, because a failed command can leave half a change
 *    behind) run in reverse order. Compensations must be idempotent ("undo if
 *    present"); the conformance suite checks this for every driver.
 *  - If a compensation fails, the job ends `failed` with `drift: true`: the
 *    device no longer matches the database and reconciliation is raised.
 *  - After the last step, `verify` reads the config back. A mismatch is a
 *    failure (rolled back). The ONU being offline is only a warning: a
 *    pre-provisioned ONU is valid.
 *  - Dry run renders every command without touching the device.
 */

import type { OnuConfigSnapshot, Plan, PlanAction, PlanStep, SafeCommand } from './types.ts';
import { DriverError } from './types.ts';

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'compensating' | 'compensated' | 'compensation_failed' | 'skipped';

export interface StepRecord {
  readonly step_id: string;
  status: StepStatus;
  output?: string;
  error?: { code: string; message: string };
  started_at?: string;
  finished_at?: string;
}

export type ExecutionStatus = 'succeeded' | 'succeeded_with_warnings' | 'rolled_back' | 'failed' | 'dry_run';

export interface ExecutionResult {
  readonly status: ExecutionStatus;
  readonly steps: readonly StepRecord[];
  /** True when the device may differ from the database. */
  readonly drift: boolean;
  readonly warnings: readonly string[];
  readonly error?: { code: string; message: string };
  /** Dry-run only: the exact commands that would run, per step. */
  readonly preview?: readonly { step_id: string; commands: readonly string[] }[];
}

/** Runs one action against the device. Implemented by the core over transports. */
export interface ActionRunner {
  run(oltId: string, action: PlanAction, signal: AbortSignal): Promise<string>;
}

/** Serialises writers per OLT. In-process here; pg advisory lock in production. */
export interface OltLock {
  acquire(oltId: string, signal: AbortSignal): Promise<() => void>;
}

/** Persists step records (prov.job_step in the database). */
export interface ExecutionStore {
  load(jobId: string): Promise<readonly StepRecord[] | null>;
  save(jobId: string, records: readonly StepRecord[]): Promise<void>;
}

export interface ExecuteOptions {
  readonly job_id: string;
  readonly dry_run?: boolean;
  readonly signal?: AbortSignal;
  /** Reads back device config after apply; omitted for plans with nothing to verify. */
  readonly verify?: () => Promise<OnuConfigSnapshot>;
}

export interface ExecutorDeps {
  readonly runner: ActionRunner;
  readonly lock: OltLock;
  readonly store: ExecutionStore;
  readonly now?: () => Date;
}

export class PlanExecutor {
  private readonly deps: ExecutorDeps;

  constructor(deps: ExecutorDeps) {
    this.deps = deps;
  }

  async execute(plan: Plan, options: ExecuteOptions): Promise<ExecutionResult> {
    assertPlanShape(plan);
    if (options.dry_run) return dryRun(plan);

    const signal = options.signal ?? new AbortController().signal;
    const release = await this.deps.lock.acquire(plan.olt_id, signal);
    try {
      return await this.applyLocked(plan, options, signal);
    } finally {
      release();
    }
  }

  private async applyLocked(plan: Plan, options: ExecuteOptions, signal: AbortSignal): Promise<ExecutionResult> {
    const now = () => (this.deps.now?.() ?? new Date()).toISOString();
    const records = await this.loadOrInit(plan, options.job_id);
    const persist = () => this.deps.store.save(options.job_id, records);
    const warnings: string[] = [];

    // A step left `running` by a crashed worker is in doubt: we do not know
    // whether the device applied it. Idempotent steps are simply re-run;
    // for the rest we roll back, including that step's compensation.
    const inDoubt = records.findIndex((r) => r.status === 'running');
    if (inDoubt >= 0 && !plan.steps[inDoubt]!.idempotent) {
      records[inDoubt]!.status = 'failed';
      records[inDoubt]!.error = { code: 'in_doubt', message: 'worker stopped during a non-idempotent step' };
      records[inDoubt]!.finished_at = now();
      await persist();
      return this.rollback(plan, records, inDoubt, records[inDoubt]!.error!, persist, now, warnings);
    }

    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i]!;
      const rec = records[i]!;
      if (rec.status === 'succeeded') continue;

      rec.status = 'running';
      rec.started_at = now();
      delete rec.error;
      await persist();
      try {
        if (signal.aborted) throw new DriverError('timeout', 'job cancelled', { retryable: false });
        rec.output = await this.deps.runner.run(plan.olt_id, step.action, signal);
        rec.status = 'succeeded';
        rec.finished_at = now();
        await persist();
      } catch (err) {
        rec.status = 'failed';
        rec.error = toError(err);
        rec.finished_at = now();
        await persist();
        return this.rollback(plan, records, i, rec.error, persist, now, warnings);
      }
    }

    if (options.verify && plan.expect) {
      let snapshot: OnuConfigSnapshot;
      try {
        snapshot = await options.verify();
      } catch (err) {
        // Applied but unreadable: do not roll back a change we cannot see.
        warnings.push(`verify read failed: ${toError(err).message}`);
        return { status: 'succeeded_with_warnings', steps: records, drift: true, warnings };
      }
      const mismatch = compareExpected(plan.expect, snapshot);
      if (mismatch.length > 0) {
        const error = { code: 'verify_failed', message: `config read-back mismatch: ${mismatch.join('; ')}` };
        return this.rollback(plan, records, plan.steps.length, error, persist, now, warnings);
      }
      if (snapshot.online === false && !plan.allow_offline) warnings.push('ONU configured but not online');
    }

    return { status: warnings.length > 0 ? 'succeeded_with_warnings' : 'succeeded', steps: records, drift: false, warnings };
  }

  /**
   * Compensates steps [0, failedIndex] in reverse. `failedIndex` equal to
   * steps.length means "all steps applied, verify failed".
   */
  private async rollback(
    plan: Plan,
    records: StepRecord[],
    failedIndex: number,
    error: { code: string; message: string },
    persist: () => Promise<void>,
    now: () => string,
    warnings: string[],
  ): Promise<ExecutionResult> {
    let drift = false;
    // Compensation runs even if the job was cancelled, so it gets a fresh signal.
    const compSignal = new AbortController().signal;

    for (let i = Math.min(failedIndex, plan.steps.length - 1); i >= 0; i--) {
      const step = plan.steps[i]!;
      const rec = records[i]!;
      if (rec.status !== 'succeeded' && rec.status !== 'failed') continue;
      // A single command the device refused outright changed nothing: there is nothing to undo.
      if (rec.status === 'failed' && rec.error?.code === 'command_rejected' && step.action.type === 'cli' && step.action.commands.length === 1) continue;
      if (!step.compensation) {
        if (rec.status === 'succeeded') {
          drift = true;
          warnings.push(`step ${step.id} has no compensation; change left on device`);
        }
        continue;
      }
      const prior = rec.status;
      rec.status = 'compensating';
      await persist();
      try {
        await this.deps.runner.run(plan.olt_id, step.compensation, compSignal);
        rec.status = 'compensated';
      } catch (err) {
        rec.status = 'compensation_failed';
        // Keep the original failure on the failed step; record this one as a warning.
        warnings.push(`compensation of ${step.id} failed: ${toError(err).message}`);
        // An in-doubt step whose undo failed may still be on the device.
        if (prior === 'succeeded' || rec.error?.code !== 'command_rejected') drift = true;
      }
      rec.finished_at = now();
      await persist();
    }

    for (let i = failedIndex + 1; i < records.length; i++) {
      if (records[i]!.status === 'pending') records[i]!.status = 'skipped';
    }
    await persist();

    return { status: drift ? 'failed' : 'rolled_back', steps: records, drift, warnings, error };
  }

  private async loadOrInit(plan: Plan, jobId: string): Promise<StepRecord[]> {
    const stored = await this.deps.store.load(jobId);
    if (stored) {
      const ids = plan.steps.map((s) => s.id).join('\u0000');
      if (stored.map((r) => r.step_id).join('\u0000') !== ids) {
        throw new DriverError('invalid_parameter', 'stored job steps do not match the plan; refusing to resume', { retryable: false });
      }
      return stored.map((r) => ({ ...r }));
    }
    const fresh = plan.steps.map((s): StepRecord => ({ step_id: s.id, status: 'pending' }));
    await this.deps.store.save(jobId, fresh);
    return fresh;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function assertPlanShape(plan: Plan): void {
  const seen = new Set<string>();
  for (const s of plan.steps) {
    if (seen.has(s.id)) throw new DriverError('invalid_parameter', `duplicate step id ${s.id}`, { retryable: false });
    seen.add(s.id);
  }
}

function commandsOf(action: PlanAction): string[] {
  switch (action.type) {
    case 'cli':
      return action.commands.map((c: SafeCommand) => (action.mode ? `[${action.mode}] ${c.text}` : c.text));
    case 'snmp.set':
      return action.varbinds.map((v) => `SET ${v.oid} = ${String(v.value)}`);
    case 'driver':
      return [`driver:${action.op} ${JSON.stringify(action.args)}`];
  }
}

function dryRun(plan: Plan): ExecutionResult {
  const preview = plan.steps.map((s: PlanStep) => ({ step_id: s.id, commands: commandsOf(s.action) }));
  const steps = plan.steps.map((s): StepRecord => ({ step_id: s.id, status: 'skipped' }));
  return { status: 'dry_run', steps, drift: false, warnings: [], preview };
}

function toError(err: unknown): { code: string; message: string } {
  if (err instanceof DriverError) return { code: err.code, message: err.message };
  if (err instanceof Error) return { code: 'internal', message: err.message };
  return { code: 'internal', message: String(err) };
}

/** Returns human-readable differences between the expected and actual snapshot. */
export function compareExpected(expect: Partial<OnuConfigSnapshot>, actual: OnuConfigSnapshot): string[] {
  const diffs: string[] = [];
  const scalar = ['exists', 'serial', 'admin_up', 'line_profile', 'service_profile'] as const;
  for (const k of scalar) {
    if (expect[k] !== undefined && expect[k] !== actual[k]) diffs.push(`${k}: expected ${String(expect[k])}, got ${String(actual[k])}`);
  }
  if (expect.flows) {
    const key = (f: { svlan: number; cvlan?: number; gemport?: number }) => `${f.svlan}/${f.cvlan ?? '-'}/${f.gemport ?? '-'}`;
    const have = new Set(actual.flows.map(key));
    for (const f of expect.flows) if (!have.has(key(f))) diffs.push(`flow ${key(f)} missing`);
  }
  return diffs;
}

/** In-process keyed mutex: FIFO per OLT, waits are cancellable. */
export class KeyedMutex implements OltLock {
  private readonly tails = new Map<string, Promise<void>>();

  async acquire(key: string, signal: AbortSignal): Promise<() => void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = prev.then(() => mine);
    this.tails.set(key, tail);

    let onAbort: (() => void) | undefined;
    const abort = new Promise<never>((_, reject) => {
      onAbort = () => reject(new DriverError('device_busy', 'cancelled while waiting for OLT lock'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    abort.catch(() => {}); // never leave an unhandled rejection behind
    try {
      await Promise.race([prev, abort]);
    } catch (err) {
      // Give up our place: release as soon as the previous holder finishes.
      void prev.then(release);
      throw err;
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    };
  }
}

/** Store for tests and single-process tools. */
export class MemoryExecutionStore implements ExecutionStore {
  readonly data = new Map<string, StepRecord[]>();
  async load(jobId: string) {
    const r = this.data.get(jobId);
    return r ? r.map((x) => ({ ...x })) : null;
  }
  async save(jobId: string, records: readonly StepRecord[]) {
    this.data.set(jobId, records.map((x) => ({ ...x })));
  }
}
