import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeyedMutex, MemoryExecutionStore, PlanExecutor } from '../src/executor.ts';
import type { ActionRunner } from '../src/executor.ts';
import type { OnuConfigSnapshot, Plan, PlanAction, PlanStep } from '../src/types.ts';
import { DriverError } from '../src/types.ts';
import { cmd } from '../src/tokens.ts';

/** Records commands; fails any command whose text is in `failOn`. */
class FakeRunner implements ActionRunner {
  readonly log: string[] = [];
  failOn = new Set<string>();
  timeoutOn = new Set<string>();
  delayMs = 0;
  async run(_olt: string, action: PlanAction): Promise<string> {
    if (action.type !== 'cli') throw new Error('cli only');
    for (const c of action.commands) {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      this.log.push(c.text);
      if (this.failOn.has(c.text)) throw new DriverError('command_rejected', `rejected ${c.text}`);
      if (this.timeoutOn.has(c.text)) throw new DriverError('timeout', `no answer to ${c.text}`);
    }
    return 'ok';
  }
}

const step = (id: string, opts: Partial<PlanStep> & { comp?: string | null } = {}): PlanStep => ({
  id,
  description: id,
  action: { type: 'cli', commands: [mk(`do ${id}`)] },
  ...(opts.comp === null ? {} : { compensation: { type: 'cli', commands: [mk(opts.comp ?? `undo ${id}`)] } }),
  idempotent: opts.idempotent ?? false,
});

// Test-only: build a SafeCommand from a known-safe literal.
function mk(text: string) {
  const parts = Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray;
  return cmd(parts);
}

const plan = (steps: PlanStep[], extra: Partial<Plan> = {}): Plan => ({ kind: 'onu.provision', olt_id: 'olt-1', steps, allocations: [], ...extra });

function setup() {
  const runner = new FakeRunner();
  const store = new MemoryExecutionStore();
  const exec = new PlanExecutor({ runner, store, lock: new KeyedMutex() });
  return { runner, store, exec };
}

test('applies all steps in order', async () => {
  const { runner, exec } = setup();
  const r = await exec.execute(plan([step('a'), step('b'), step('c')]), { job_id: 'j1' });
  assert.equal(r.status, 'succeeded');
  assert.deepEqual(runner.log, ['do a', 'do b', 'do c']);
  assert.ok(r.steps.every((s) => s.status === 'succeeded'));
});

test('failure compensates completed steps in reverse; a single command the device refused is not undone', async () => {
  const { runner, exec } = setup();
  runner.failOn.add('do c');
  const r = await exec.execute(plan([step('a'), step('b'), step('c'), step('d')]), { job_id: 'j2' });
  assert.equal(r.status, 'rolled_back');
  assert.equal(r.drift, false);
  assert.equal(r.error?.code, 'command_rejected');
  assert.deepEqual(runner.log, ['do a', 'do b', 'do c', 'undo b', 'undo a']);
  assert.deepEqual(r.steps.map((s) => s.status), ['compensated', 'compensated', 'failed', 'skipped']);
});

test('a step that timed out is in doubt and is compensated too', async () => {
  const { runner, exec } = setup();
  runner.timeoutOn.add('do b');
  const r = await exec.execute(plan([step('a'), step('b'), step('c')]), { job_id: 'j2t' });
  assert.equal(r.status, 'rolled_back');
  assert.deepEqual(runner.log, ['do a', 'do b', 'undo b', 'undo a']);
});

test('failed compensation ends failed with drift', async () => {
  const { runner, exec } = setup();
  runner.failOn.add('do b');
  runner.failOn.add('undo a');
  const r = await exec.execute(plan([step('a'), step('b')]), { job_id: 'j3' });
  assert.equal(r.status, 'failed');
  assert.equal(r.drift, true);
  assert.equal(r.error?.code, 'command_rejected');
  assert.match(r.warnings.join(), /compensation of a failed/);
});

test('a completed step without compensation is reported as drift on rollback', async () => {
  const { runner, exec } = setup();
  runner.failOn.add('do b');
  const r = await exec.execute(plan([step('a', { comp: null }), step('b')]), { job_id: 'j4' });
  assert.equal(r.status, 'failed');
  assert.equal(r.drift, true);
});

test('dry run previews commands and touches nothing', async () => {
  const { runner, store, exec } = setup();
  const r = await exec.execute(plan([step('a'), step('b')]), { job_id: 'j5', dry_run: true });
  assert.equal(r.status, 'dry_run');
  assert.deepEqual(r.preview?.map((p) => p.commands[0]), ['do a', 'do b']);
  assert.equal(runner.log.length, 0);
  assert.equal(store.data.size, 0);
});

test('verify mismatch rolls back; offline ONU is only a warning', async () => {
  const { runner, exec } = setup();
  const expect = { exists: true, flows: [{ svlan: 100, cvlan: 10, gemport: 1 }] };
  const bad: OnuConfigSnapshot = { exists: true, flows: [{ svlan: 100, cvlan: 11, gemport: 1 }], online: true };
  const r1 = await exec.execute(plan([step('a')], { expect }), { job_id: 'j6', verify: async () => bad });
  assert.equal(r1.status, 'rolled_back');
  assert.equal(r1.error?.code, 'verify_failed');
  assert.deepEqual(runner.log, ['do a', 'undo a']);

  const offline: OnuConfigSnapshot = { exists: true, flows: [{ svlan: 100, cvlan: 10, gemport: 1 }], online: false };
  const r2 = await exec.execute(plan([step('a')], { expect }), { job_id: 'j7', verify: async () => offline });
  assert.equal(r2.status, 'succeeded_with_warnings');
  assert.match(r2.warnings[0]!, /not online/);
  const r3 = await exec.execute(plan([step('a')], { expect, allow_offline: true }), { job_id: 'j8', verify: async () => offline });
  assert.equal(r3.status, 'succeeded');
});

test('resume skips succeeded steps and re-runs an in-doubt idempotent step', async () => {
  const { runner, store, exec } = setup();
  const p = plan([step('a'), step('b', { idempotent: true }), step('c')]);
  await store.save('j9', [
    { step_id: 'a', status: 'succeeded' },
    { step_id: 'b', status: 'running' },
    { step_id: 'c', status: 'pending' },
  ]);
  const r = await exec.execute(p, { job_id: 'j9' });
  assert.equal(r.status, 'succeeded');
  assert.deepEqual(runner.log, ['do b', 'do c']);
});

test('resume rolls back when a non-idempotent step is in doubt', async () => {
  const { runner, store, exec } = setup();
  const p = plan([step('a'), step('b'), step('c')]);
  await store.save('j10', [
    { step_id: 'a', status: 'succeeded' },
    { step_id: 'b', status: 'running' },
    { step_id: 'c', status: 'pending' },
  ]);
  const r = await exec.execute(p, { job_id: 'j10' });
  assert.equal(r.status, 'rolled_back');
  assert.equal(r.error?.code, 'in_doubt');
  assert.deepEqual(runner.log, ['undo b', 'undo a']);
});

test('resume refuses a plan whose steps changed', async () => {
  const { store, exec } = setup();
  await store.save('j11', [{ step_id: 'x', status: 'succeeded' }]);
  await assert.rejects(exec.execute(plan([step('a')]), { job_id: 'j11' }), /do not match/);
});

test('writers to the same OLT are serialised; different OLTs run in parallel', async () => {
  const { runner, exec } = setup();
  runner.delayMs = 5;
  await Promise.all([
    exec.execute(plan([step('a1'), step('a2')]), { job_id: 'p1' }),
    exec.execute(plan([step('b1'), step('b2')]), { job_id: 'p2' }),
  ]);
  assert.deepEqual(runner.log, ['do a1', 'do a2', 'do b1', 'do b2']);

  runner.log.length = 0;
  await Promise.all([
    exec.execute(plan([step('x1'), step('x2')]), { job_id: 'p3' }),
    exec.execute({ ...plan([step('y1'), step('y2')]), olt_id: 'olt-2' }, { job_id: 'p4' }),
  ]);
  assert.deepEqual(runner.log, ['do x1', 'do y1', 'do x2', 'do y2']);
});

test('lock wait can be cancelled without blocking later writers', async () => {
  const lock = new KeyedMutex();
  const release = await lock.acquire('o', new AbortController().signal);
  const ac = new AbortController();
  const waiting = lock.acquire('o', ac.signal);
  ac.abort();
  await assert.rejects(waiting, /cancelled/);
  release();
  const r2 = await lock.acquire('o', new AbortController().signal);
  r2();
});

test('duplicate step ids are rejected', async () => {
  const { exec } = setup();
  await assert.rejects(exec.execute(plan([step('a'), step('a')]), { job_id: 'd' }), /duplicate/);
});
