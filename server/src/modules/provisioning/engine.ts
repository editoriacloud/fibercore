/**
 * Provisioning engine (FR-PRV-001…012, FC-P5-001 §7):
 *   request → ONU record + reserved index → job: connect → plan (driver) →
 *   execute step by step (persisted in ops.job_step) → verify by read-back →
 *   commit, or roll back on the device and release everything.
 * Discovery feeds prov.unauthorized_onu and starts zero-touch provisioning
 * from pre-registrations and auto-authorization rules.
 */
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, JobOutcome, RetryableError, type JobContext, type JobRow } from '../../platform/jobs.ts';
import { emit } from '../../platform/outbox.ts';
import { redactSecrets } from '../audit/service.ts';
import { connect, connectionError, type Connection } from '../drivers/runtime.ts';
import type { DriverRegistry } from '../drivers/registry.ts';
import { driverProblem, oltTarget, type ServiceDeps } from '../drivers/service.ts';
import {
  DriverError, KeyedMutex, PlanExecutor,
  type ActionRunner, type ExecutionStore, type OnuAction, type OnuConfigSnapshot, type OnuTarget, type Plan, type PlanAction, type PlanningContext, type ProvisionIntent, type ResourceUse, type StepRecord,
} from '../drivers/sdk.ts';
import { linkStockBySerial, matchModel, normalizeSerial, setOnuOperState } from '../inventory/index.ts';
import { globToRegExp } from '../inventory/models.ts';
import { resolveTemplate, type ServiceIntent } from './catalog.ts';

export interface EngineDeps extends ServiceDeps { registry: DriverRegistry }

// ---------------------------------------------------------------------------
// Serials, positions, pools
// ---------------------------------------------------------------------------

type PortRow = { id: string; shelf: number; slot: number; port: number; technology: string; name: string };
const ponOf = (p: PortRow) => ({ frame: p.shelf, slot: p.slot, port: p.port });
const ponKey = (p: PortRow) => `${p.shelf}/${p.slot}/${p.port}`;

interface Pool { min: number; max: number }
function poolOf(registry: DriverRegistry, driverId: string | null, settings: Record<string, unknown>, kind: string): Pool {
  const own = (settings.resource_pools as Record<string, Partial<Pool>> | undefined)?.[kind];
  const spec = (driverId ? registry.get(driverId)?.manifest.resource_pools?.find((r) => r.kind === kind) : undefined) ?? { min: 0, max: kind === 'onu_id' ? 127 : 65535 };
  const min = Number.isInteger(own?.min) ? Math.max(spec.min, own!.min!) : spec.min;
  const max = Number.isInteger(own?.max) ? Math.min(spec.max, own!.max!) : spec.max;
  return { min, max };
}

/** Reserves a value in prov.resource_allocation (lowest free, or the preferred one). */
export async function allocate(tx: Tx, a: { tenantId: string; oltId: string; kind: string; scopeKey: string; pool: Pool; preferred?: number; onuId?: string | null; jobId?: string | null; exclude?: readonly number[] }): Promise<number> {
  const ins = (v: number) => sql<{ v: number }>`INSERT INTO prov.resource_allocation (tenant_id, olt_id, resource_type, scope_key, resource_value, onu_id, job_id)
    VALUES (${a.tenantId}, ${a.oltId}, ${a.kind}, ${a.scopeKey}, ${v}, ${a.onuId ?? null}, ${a.jobId ?? null}) ON CONFLICT DO NOTHING RETURNING resource_value AS v`.execute(tx);
  if (a.preferred !== undefined) {
    if (a.preferred < a.pool.min || a.preferred > a.pool.max) throw new Problem('resource_exhausted', `${a.kind} ${a.preferred} is outside ${a.pool.min}–${a.pool.max}.`);
    if (a.exclude?.includes(a.preferred) || !(await ins(a.preferred)).rows.length) throw new Problem('resource_exhausted', `${a.kind} ${a.preferred} is already in use on ${a.scopeKey}.`);
    return a.preferred;
  }
  for (let i = 0; i < 5; i++) {
    const v = await lowestFree(tx, a.oltId, a.kind, a.scopeKey, a.pool, [...(a.exclude ?? [])]);
    if (v === null) throw new Problem('resource_exhausted', `No free ${a.kind} on ${a.scopeKey} (${a.pool.min}–${a.pool.max}).`);
    if ((await ins(v)).rows.length) return v;
  }
  throw new Problem('unavailable', `Could not reserve a ${a.kind}; try again.`, { retryable: true });
}

async function lowestFree(tx: Tx, oltId: string, kind: string, scopeKey: string, pool: Pool, also: readonly number[]): Promise<number | null> {
  return (await sql<{ v: number | null }>`SELECT min(g)::int AS v FROM generate_series(${pool.min}::int, ${pool.max}::int) g
    WHERE g <> ALL(${[...also]}::int[]) AND NOT EXISTS (SELECT 1 FROM prov.resource_allocation r WHERE r.olt_id = ${oltId} AND r.resource_type = ${kind} AND r.scope_key = ${scopeKey} AND r.resource_value = g)`.execute(tx)).rows[0]!.v;
}

// ---------------------------------------------------------------------------
// Execution plumbing
// ---------------------------------------------------------------------------

/** Plan actions over the session's audited channels. */
class ChannelRunner implements ActionRunner {
  private readonly conn: Connection;
  constructor(conn: Connection) { this.conn = conn; }
  async run(_olt: string, action: PlanAction, signal: AbortSignal): Promise<string> {
    if (action.type === 'cli') {
      if (!this.conn.cli) throw new DriverError('unsupported', 'No CLI session for this plan.', { retryable: false });
      const out: string[] = [];
      for (const c of action.commands) {
        if (signal.aborted) throw new DriverError('timeout', 'job cancelled', { retryable: false });
        out.push(await this.conn.cli.run(c, { ...(action.mode ? { mode: action.mode } : {}), ...(action.confirm ? { confirm: action.confirm } : {}) }));
      }
      return out.join('\n');
    }
    if (action.type === 'snmp.set') {
      if (!this.conn.snmp) throw new DriverError('unsupported', 'No SNMP session for this plan.', { retryable: false });
      await this.conn.snmp.set(action.varbinds);
      return '';
    }
    throw new DriverError('unsupported', `Driver operation ${action.op} is not available.`, { retryable: false });
  }
}

const commandsOf = (a: PlanAction | undefined): string[] => !a ? [] : a.type === 'cli' ? a.commands.map((c) => redactSecrets(c.text)) : a.type === 'snmp.set' ? a.varbinds.map((v) => `SET ${v.oid}`) : [`driver:${a.op}`];
const planView = (plan: Plan) => plan.steps.map((s, i) => ({ seq: i + 1, id: s.id, name: s.description, kind: 'device', mode: s.action.type === 'cli' ? s.action.mode ?? null : null, commands: commandsOf(s.action), compensation: commandsOf(s.compensation) }));
const STATUS: Record<StepRecord['status'], string> = { pending: 'pending', running: 'running', compensating: 'running', succeeded: 'succeeded', failed: 'failed', compensation_failed: 'failed', compensated: 'compensated', skipped: 'skipped' };

/** ExecutionStore on ops.job_step: the executor's records survive a worker crash. */
export class JobStepStore implements ExecutionStore {
  private readonly db: Database; private readonly tenantId: string; private readonly plan: Plan;
  constructor(db: Database, tenantId: string, plan: Plan) { this.db = db; this.tenantId = tenantId; this.plan = plan; }
  async load(jobId: string): Promise<readonly StepRecord[] | null> {
    const rows = await this.db.tenant(this.tenantId, async (tx) => (await sql<{ record: StepRecord | null }>`SELECT record FROM ops.job_step WHERE job_id = ${jobId} AND kind = 'device' ORDER BY seq`.execute(tx)).rows);
    return rows.length && rows.every((r) => r.record) ? rows.map((r) => r.record!) : null;
  }
  async save(jobId: string, records: readonly StepRecord[]): Promise<void> {
    await this.db.tenant(this.tenantId, async (tx) => {
      for (let i = 0; i < records.length; i++) {
        const r = records[i]!; const s = this.plan.steps[i]!;
        await sql`INSERT INTO ops.job_step (tenant_id, job_id, seq, name, kind, status, command_redacted, output_excerpt, error, started_at, finished_at, record)
          VALUES (${this.tenantId}, ${jobId}, ${i + 1}, ${s.description}, 'device', ${STATUS[r.status]}, ${commandsOf(s.action).join('\n')}, ${r.output ? redactSecrets(r.output).slice(0, 2000) : null},
                  ${r.error ? JSON.stringify(r.error) : null}::jsonb, ${r.started_at ?? null}, ${r.finished_at ?? null}, ${JSON.stringify(r)}::jsonb)
          ON CONFLICT (job_id, seq) DO UPDATE SET status = excluded.status, output_excerpt = excluded.output_excerpt, error = excluded.error,
            started_at = excluded.started_at, finished_at = excluded.finished_at, record = excluded.record`.execute(tx);
      }
    });
  }
}

/** Runs a plan (or previews it for a dry run). */
async function runPlan(deps: EngineDeps, ctx: JobContext, conn: Connection, plan: Plan, verify?: () => Promise<OnuConfigSnapshot>) {
  await ctx.tx((tx) => sql`UPDATE ops.job SET plan = ${JSON.stringify(planView(plan))}::jsonb WHERE id = ${ctx.job.id}`.execute(tx));
  const exec = new PlanExecutor({ runner: new ChannelRunner(conn), lock: new KeyedMutex(), store: new JobStepStore(deps.db, ctx.job.tenant_id, plan) });
  return exec.execute(plan, { job_id: ctx.job.id, dry_run: ctx.job.dry_run, signal: ctx.signal, ...(verify ? { verify } : {}) });
}

async function openSession(deps: EngineDeps, ctx: JobContext, oltId: string) {
  const { olt, target } = await ctx.tx((tx) => oltTarget(tx, deps.master, oltId, ctx.job.id));
  const conn = await connect(deps, target, ctx.signal);
  return { olt, conn };
}

/** A connection failure: retried while attempts remain (nothing was changed), else a problem. */
function connectFailure(ctx: JobContext, conn: Connection): Error {
  const err = connectionError(conn);
  if (err.retryable && ctx.job.attempts < ctx.job.max_attempts) return new RetryableError(err.message, 30_000);
  return driverProblem(err) as Error;
}

const outcomeProblem = (r: { error?: { code: string; message: string }; drift: boolean }, what: string) =>
  new Problem('device_error', `${what}: ${r.error?.message ?? 'failed'}${r.drift ? ' The device may differ from FiberCore; check it before retrying.' : ''}`, { driver_code: r.error?.code ?? null, drift: r.drift });

// ---------------------------------------------------------------------------
// Provisioning requests
// ---------------------------------------------------------------------------

export interface ProvisionRequest {
  tenantId: string; actor: { type: JobRow['requested_by_type']; id: string | null }; requestId: string | null;
  oltId: string; ponPortId: string; serial: string; onuIndex?: number;
  templateId: string; templateVersion?: number; overrides?: Record<string, unknown>;
  modelId?: string; description?: string; externalRef?: string; address?: string; location?: { lat: number; lng: number }; tags?: string[];
  unauthorizedId?: string; expectedId?: string; dryRun?: boolean; priority?: number;
}

/** Validates, reserves the ONU index, creates the ONU and queues its provisioning job (all in the caller's transaction). */
export async function createProvision(tx: Tx, deps: EngineDeps, r: ProvisionRequest): Promise<{ job: JobRow; onuId: string | null; warnings: string[] }> {
  const olt = (await sql<{ id: string; lifecycle: string; capabilities: Record<string, { support: string }>; driver_id: string | null; driver_settings: Record<string, unknown> }>`
    SELECT id, lifecycle, capabilities, driver_id, driver_settings FROM inv.olt WHERE id = ${r.oltId} AND deleted_at IS NULL`.execute(tx)).rows[0];
  if (!olt) throw new Problem('not_found', 'No such OLT.');
  if (!['staging', 'active', 'maintenance'].includes(olt.lifecycle)) throw new Problem('conflict', `The OLT is ${olt.lifecycle}.`);
  if (!olt.capabilities['onu.provision'] || olt.capabilities['onu.provision'].support === 'none') throw new Problem('capability_not_supported', olt.driver_id ? 'The OLT\'s driver cannot provision ONUs.' : 'Synchronise the OLT first, so its driver and capabilities are known.');
  const port = (await sql<PortRow>`SELECT id, shelf, slot, port, technology, name FROM inv.olt_port WHERE id = ${r.ponPortId} AND olt_id = ${r.oltId} AND kind = 'pon' AND removed_at IS NULL`.execute(tx)).rows[0];
  if (!port) throw new Problem('validation_failed', 'The PON port is not on this OLT.', { errors: [{ path: '/pon_port_id', code: 'unknown_port', message: 'not a PON port of the OLT' }] });
  const serial = normalizeSerial(r.serial);
  if (!serial) throw new Problem('validation_failed', 'Not a GPON serial number.', { errors: [{ path: '/serial_number', code: 'invalid', message: 'expected e.g. HWTC1A2B3C4D' }] });
  const { intent, hash, warnings } = await resolveTemplate(tx, r.templateId, r.templateVersion, r.overrides);
  const tech = intent.technology;
  const ok = tech === 'any' || port.technology === tech || (port.technology === 'combo_gpon_xgspon' && (tech === 'gpon' || tech === 'xgspon')) || (tech === 'epon' && port.technology === '10gepon');
  if (!ok) throw new Problem('template_incompatible', `The template is for ${tech}; port ${port.name} is ${port.technology}.`);
  const synced = (await sql<{ kind: string; name: string }>`SELECT kind, name FROM svc.vendor_profile WHERE olt_id = ${r.oltId} AND removed_at IS NULL AND kind IN ('line', 'service')`.execute(tx)).rows;
  for (const k of ['line', 'service'] as const) {
    const want = intent.olt_profiles[k];
    if (want && synced.some((p) => p.kind === k) && !synced.some((p) => p.kind === k && p.name === want)) throw new Problem('template_incompatible', `The OLT has no ${k} profile named "${want}" (last profile sync).`);
  }
  if ((await sql`SELECT 1 FROM inv.onu WHERE serial_number = ${serial} AND deleted_at IS NULL`.execute(tx)).rows.length) throw new Problem('duplicate_identifier', `An ONU with serial ${serial} already exists.`, { field: 'serial_number' });
  const pool = poolOf(deps.registry, olt.driver_id, olt.driver_settings ?? {}, 'onu_id');
  const base = { tenantId: r.tenantId, kind: '', oltId: r.oltId, target: null, requestedBy: r.actor, requestId: r.requestId, priority: r.priority ?? 3 } as const;

  // The model gives the ONU's type on the OLT (ZTE needs it, D156): named, or matched from the equipment id the OLT reported.
  const equipment = r.unauthorizedId ? (await sql<{ e: string | null }>`SELECT equipment_id AS e FROM prov.unauthorized_onu WHERE id = ${r.unauthorizedId}`.execute(tx)).rows[0]?.e ?? null : null;
  const model = r.modelId ? { id: r.modelId } : await matchModel(tx, serial, equipment);

  if (r.dryRun) {
    const job = await enqueue(tx, { ...base, kind: 'onu.provision', dryRun: true, maxAttempts: 1,
      input: { dry: { pon_port_id: port.id, serial, onu_index: r.onuIndex ?? null, description: r.description ?? null, model_id: model?.id ?? null }, intent, warnings } });
    return { job, onuId: null, warnings };
  }

  const onuId = (await sql<{ id: string }>`SELECT fc.uuid_v7() AS id`.execute(tx)).rows[0]!.id;
  const index = await allocate(tx, { tenantId: r.tenantId, oltId: r.oltId, kind: 'onu_id', scopeKey: ponKey(port), pool, ...(r.onuIndex !== undefined ? { preferred: r.onuIndex } : {}) });
  try {
    await sql`INSERT INTO inv.onu (id, tenant_id, olt_id, pon_port_id, onu_index, serial_number, vendor_code, model_id, description, external_ref, address, lat, lng, tags, provisioning_status, management_mode)
      VALUES (${onuId}, ${r.tenantId}, ${r.oltId}, ${port.id}, ${index}, ${serial}, ${serial.slice(0, 4)}, ${model?.id ?? null}, ${r.description ?? null}, ${r.externalRef ?? null}, ${r.address ?? null},
              ${r.location?.lat ?? null}, ${r.location?.lng ?? null}, ${r.tags ?? []}::text[], 'provisioning', 'managed')`.execute(tx);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new Problem('duplicate_identifier', 'An ONU with this serial number, position or external reference already exists.');
    if ((e as { code?: string }).code === '23503') throw new Problem('validation_failed', 'The ONU model does not exist.', { errors: [{ path: '/model_id', code: 'unknown_model', message: 'not found' }] });
    throw e;
  }
  await sql`UPDATE prov.resource_allocation SET onu_id = ${onuId} WHERE olt_id = ${r.oltId} AND resource_type = 'onu_id' AND scope_key = ${ponKey(port)} AND resource_value = ${index}`.execute(tx);
  await linkStockBySerial(tx, r.tenantId, 'onu', serial, onuId, r.actor);
  await sql`INSERT INTO prov.onu_service_state (onu_id, tenant_id, template_version_id, intent, intent_hash) VALUES (${onuId}, ${r.tenantId}, ${intent.template_version_id}, ${JSON.stringify(intent)}::jsonb, ${hash})`.execute(tx);
  const job = await enqueue(tx, { ...base, kind: 'onu.provision', target: { type: 'onu', id: onuId }, maxAttempts: 2,
    input: { onu_id: onuId, unauthorized_onu_id: r.unauthorizedId ?? null, expected_onu_id: r.expectedId ?? null, index_requested: r.onuIndex !== undefined, warnings } });
  if (r.unauthorizedId) await sql`UPDATE prov.unauthorized_onu SET status = 'authorizing' WHERE id = ${r.unauthorizedId}`.execute(tx);
  if (r.expectedId) await sql`UPDATE prov.expected_onu SET status = 'matched', matched_onu_id = ${onuId}, matched_at = now(), job_id = ${job.id}, updated_at = now(), version = version + 1 WHERE id = ${r.expectedId}`.execute(tx);
  await emit(tx, { tenantId: r.tenantId, type: 'onu.provisioning_started', subjectType: 'onu', subjectId: onuId, data: { onu_id: onuId, olt_id: r.oltId, pon_port_id: port.id, onu_index: index, serial_number: serial, job_id: job.id, template_id: r.templateId, version_no: intent.version_no } });
  return { job, onuId, warnings };
}

type OnuRow = { id: string; tenant_id: string; olt_id: string; serial_number: string | null; model_id: string | null; onu_index: number; provisioning_status: string; admin_state: string; description: string | null; deleted_at: Date | null } & PortRow & { port_id: string };
async function loadOnuRow(tx: Tx, id: string): Promise<OnuRow | undefined> {
  return (await sql<OnuRow>`SELECT u.id, u.tenant_id, u.olt_id, u.serial_number, u.model_id, u.onu_index, u.provisioning_status, u.admin_state, u.description, u.deleted_at,
      p.id AS port_id, p.shelf, p.slot, p.port, p.technology, p.name FROM inv.onu u JOIN inv.olt_port p ON p.id = u.pon_port_id WHERE u.id = ${id}`.execute(tx)).rows[0];
}
const targetOf = (o: OnuRow): OnuTarget => ({ pon: ponOf(o), onu_id: o.onu_index, serial: o.serial_number ?? '' });

/** Removes the ONU record and everything reserved for it. */
async function forgetOnu(tx: Tx, onu: { id: string; tenant_id: string; olt_id: string }, event: string, data: Record<string, unknown>) {
  await sql`UPDATE inv.onu SET deleted_at = now(), updated_at = now(), version = version + 1 WHERE id = ${onu.id} AND deleted_at IS NULL`.execute(tx);
  await sql`DELETE FROM prov.resource_allocation WHERE onu_id = ${onu.id}`.execute(tx);
  await sql`DELETE FROM prov.onu_service_state WHERE onu_id = ${onu.id}`.execute(tx);
  await emit(tx, { tenantId: onu.tenant_id, type: event, subjectType: 'onu', subjectId: onu.id, data: { onu_id: onu.id, olt_id: onu.olt_id, ...data } });
}

/** Provisioning failed without leaving anything on the device: undo the request. */
async function abandonProvision(tx: Tx, onu: OnuRow, input: { unauthorized_onu_id: string | null; expected_onu_id: string | null; job_id: string }, reason: string) {
  await sql`DELETE FROM prov.resource_allocation WHERE job_id = ${input.job_id}`.execute(tx);
  await forgetOnu(tx, onu, 'onu.provisioning_failed', { serial_number: onu.serial_number, reason, rolled_back: true });
  if (input.unauthorized_onu_id) await sql`UPDATE prov.unauthorized_onu SET status = 'pending' WHERE id = ${input.unauthorized_onu_id} AND status = 'authorizing'`.execute(tx);
  if (input.expected_onu_id) await sql`UPDATE prov.expected_onu SET status = 'failed', updated_at = now(), version = version + 1 WHERE id = ${input.expected_onu_id}`.execute(tx);
}

/** The ONU type the model declares for this OLT vendor (`vendor_type_profiles`, D156), if any. */
async function onuTypeFor(tx: Tx, modelId: string, vendor: string): Promise<string | null> {
  return (await sql<{ t: string | null }>`SELECT vendor_type_profiles -> ${vendor} ->> 'onu_type' AS t FROM inv.onu_model WHERE id = ${modelId}`.execute(tx)).rows[0]?.t ?? null;
}

function toProvisionIntent(intent: ServiceIntent, pon: { frame: number; slot: number; port: number }, serial: string, index: number | undefined, description: string | null, onuType: string | null = null): ProvisionIntent {
  return {
    target: { pon, serial, ...(index !== undefined ? { onu_id: index } : {}) },
    auth: { method: 'sn' },
    ...(description ? { description } : {}),
    ...(onuType ? { onu_type: onuType } : {}),
    service: {
      ...(intent.olt_profiles.line ? { line_profile: intent.olt_profiles.line } : {}),
      ...(intent.olt_profiles.service ? { service_profile: intent.olt_profiles.service } : {}),
      flows: intent.services.map((s) => ({
        name: s.name, mode: s.kind === 'internet' ? 'routing' as const : 'bridging' as const, svlan: s.svlan, ...(s.cvlan !== null ? { cvlan: s.cvlan } : {}), gemport: s.gemport,
        ...(s.upstream_kbps ? { upstream_kbps: s.upstream_kbps } : {}), ...(s.downstream_kbps ? { downstream_kbps: s.downstream_kbps } : {}), ...(s.uni_ports ? { uni_ports: s.uni_ports } : {}),
      })),
    },
  };
}

/**
 * Planning context backed by prov.resource_allocation (or a read-only preview
 * for dry runs). Values the device reports as used (created outside FiberCore)
 * are never handed out.
 */
/**
 * D153: the ONU index reserved when the request arrived may already be taken on
 * the device by an ONU FiberCore does not manage (configured on the CLI, not
 * imported). Read the device at that index; a different serial there is a
 * conflict. An index the operator chose is refused; an automatic one moves to
 * the lowest index free both here and on the device. The ONU's own entry (a
 * resumed job) is not a conflict.
 */
async function claimDeviceIndex(deps: EngineDeps, ctx: JobContext, conn: Connection, olt: { id: string; driver_settings: unknown }, onu: OnuRow, serial: string, requested: boolean): Promise<{ warning?: string }> {
  const lc = conn.session!.lifecycle!;
  const pon = ponOf(onu), scope = ponKey(onu), old = onu.onu_index;
  const here = await lc.readOnuConfig({ pon, onu_id: old, serial });
  if (!here.exists || !here.serial || normalizeSerial(here.serial) === normalizeSerial(serial)) return {};
  if (requested) throw new Problem('resource_exhausted', `ONU index ${old} on PON ${scope} is used on the device by ${here.serial}, an ONU FiberCore does not manage. Choose another index, or import that ONU first.`);
  const inv = conn.session!.inventory;
  const used = inv?.readUsedResources ? (await inv.readUsedResources()).filter((u) => u.kind === 'onu_id' && u.scope_key === scope).map((u) => u.value) : [];
  const pool = poolOf(deps.registry, conn.driver!.manifest.id, (olt.driver_settings ?? {}) as Record<string, unknown>, 'onu_id');
  const next = await ctx.tx(async (tx) => {
    const v = await allocate(tx, { tenantId: onu.tenant_id, oltId: onu.olt_id, kind: 'onu_id', scopeKey: scope, pool, onuId: onu.id, jobId: ctx.job.id, exclude: [...used, old] });
    await sql`DELETE FROM prov.resource_allocation WHERE olt_id = ${onu.olt_id} AND resource_type = 'onu_id' AND scope_key = ${scope} AND resource_value = ${old} AND onu_id = ${onu.id}`.execute(tx);
    await sql`UPDATE inv.onu SET onu_index = ${v}, updated_at = now(), version = version + 1 WHERE id = ${onu.id}`.execute(tx);
    return v;
  });
  onu.onu_index = next;
  return { warning: `ONU index ${old} on PON ${scope} is used on the device by ${here.serial}, which FiberCore does not manage; index ${next} was used instead. Import that ONU to manage it.` };
}

function planning(deps: EngineDeps, ctx: JobContext, olt: { id: string; driver_id: string | null; driver_settings: Record<string, unknown> }, fixed: Record<string, number>, onuId: string | null, conn?: Connection): PlanningContext {
  const taken = new Map<string, number[]>();
  let used: Promise<readonly ResourceUse[]> | null = null;
  const deviceUsed = async (kind: string, scope: string) => {
    const inv = conn?.session?.inventory;
    const read = inv?.readUsedResources;
    if (!read) return [];
    used ??= read.call(inv).catch((e) => { throw asProblem(e); });
    return (await used).filter((u) => u.kind === kind && u.scope_key === scope).map((u) => u.value);
  };
  return {
    olt_id: olt.id, known: {},
    async allocate(kind, scope, preferred) {
      if (fixed[kind] !== undefined) return fixed[kind]!;
      const pool = poolOf(deps.registry, olt.driver_id, olt.driver_settings ?? {}, kind);
      const exclude = await deviceUsed(kind, scope);
      if (ctx.job.dry_run) {
        const k = `${kind}:${scope}`;
        const v = preferred ?? await ctx.tx((tx) => lowestFree(tx, olt.id, kind, scope, pool, [...exclude, ...(taken.get(k) ?? [])]));
        if (v === null) throw new DriverError('resource_exhausted', `No free ${kind} on ${scope}.`, { retryable: false });
        taken.set(k, [...(taken.get(k) ?? []), v]);
        return v;
      }
      return ctx.tx((tx) => allocate(tx, { tenantId: ctx.job.tenant_id, oltId: olt.id, kind, scopeKey: scope, pool, ...(preferred !== undefined ? { preferred } : {}), onuId, jobId: ctx.job.id, exclude }));
    },
  };
}

const asProblem = (e: unknown): unknown => (e instanceof DriverError ? driverProblem(e) : e);

// ---------------------------------------------------------------------------
// Job: onu.provision
// ---------------------------------------------------------------------------

export async function provisionOnu(deps: EngineDeps, ctx: JobContext) {
  const input = ctx.job.input as { onu_id?: string; unauthorized_onu_id: string | null; expected_onu_id: string | null; index_requested?: boolean; warnings?: string[]; dry?: { pon_port_id: string; serial: string; onu_index: number | null; description: string | null; model_id?: string | null }; intent?: ServiceIntent };
  const ids = { unauthorized_onu_id: input.unauthorized_onu_id ?? null, expected_onu_id: input.expected_onu_id ?? null, job_id: ctx.job.id };
  // What to provision: the stored ONU, or (dry run) the request itself.
  let onu: OnuRow | undefined;
  let intent: ServiceIntent;
  let pon: { frame: number; slot: number; port: number };
  if (ctx.job.dry_run) {
    const port = await ctx.tx(async (tx) => (await sql<PortRow>`SELECT id, shelf, slot, port, technology, name FROM inv.olt_port WHERE id = ${input.dry!.pon_port_id}`.execute(tx)).rows[0]);
    if (!port) throw new Problem('not_found', 'The PON port no longer exists.');
    pon = ponOf(port); intent = input.intent!;
  } else {
    const row = await ctx.tx(async (tx) => {
      const o = await loadOnuRow(tx, input.onu_id!);
      const st = (await sql<{ intent: ServiceIntent }>`SELECT intent FROM prov.onu_service_state WHERE onu_id = ${input.onu_id!}`.execute(tx)).rows[0];
      return o && st && !o.deleted_at ? { o, intent: st.intent } : null;
    });
    if (!row) throw new Problem('not_found', 'The ONU was removed before it could be provisioned.');
    onu = row.o; intent = row.intent; pon = ponOf(onu);
  }
  const fail = async (reason: string) => { if (onu) await ctx.tx((tx) => abandonProvision(tx, onu!, ids, reason)); };

  const { olt, conn } = await openSession(deps, ctx, ctx.job.olt_id!);
  try {
    if (!conn.session) {
      const e = connectFailure(ctx, conn);
      if (!(e instanceof RetryableError)) await fail(e.message);
      throw e;
    }
    const lc = conn.session.lifecycle;
    if (!lc) { await fail('no lifecycle support'); throw new Problem('capability_not_supported', 'The OLT\'s driver cannot provision ONUs.'); }
    const serial = onu?.serial_number ?? input.dry!.serial;
    const moved: string[] = [];
    if (onu) {
      try {
        const r = await claimDeviceIndex(deps, ctx, conn, olt, onu, serial, input.index_requested === true);
        if (r.warning) moved.push(r.warning);
      } catch (e) { await fail((e as Error).message); throw asProblem(e); }
    }
    const index = onu?.onu_index ?? input.dry?.onu_index ?? undefined;
    const modelId = onu ? onu.model_id : input.dry?.model_id ?? null;
    const onuType = modelId ? await ctx.tx((tx) => onuTypeFor(tx, modelId, conn.driver!.manifest.vendor)) : null;
    const pi = toProvisionIntent(intent, pon, serial, index, onu ? onu.description : input.dry!.description, onuType);
    let plan: Plan;
    try {
      plan = await lc.planProvision(pi, planning(deps, ctx, { id: olt.id, driver_id: conn.driver!.manifest.id, driver_settings: (olt.driver_settings ?? {}) as Record<string, unknown> }, index !== undefined ? { onu_id: index } : {}, onu?.id ?? null, conn));
    } catch (e) { await fail((e as Error).message); throw asProblem(e); }
    await ctx.progress(20);
    const target: OnuTarget = { pon, onu_id: index ?? plan.allocations.find((a) => a.kind === 'onu_id')?.value ?? 0, serial };
    const res = await runPlan(deps, ctx, conn, plan, () => lc.readOnuConfig(target));
    const warnings = [...(input.warnings ?? []), ...moved, ...res.warnings];
    if (res.status === 'dry_run') return { dry_run: true, onu_index: target.onu_id, plan: planView(plan), allocations: plan.allocations, intent, warnings };

    const result = { onu_id: onu!.id, onu_index: onu!.onu_index, steps: res.steps.map((s) => ({ id: s.step_id, status: s.status })), warnings };
    if (res.status === 'succeeded' || res.status === 'succeeded_with_warnings') {
      const online = await lc.readOnuConfig(target).then((c) => c.online === true).catch(() => false);
      await ctx.tx(async (tx) => {
        await sql`UPDATE inv.onu SET provisioning_status = 'provisioned', admin_state = 'enabled', updated_at = now(), version = version + 1 WHERE id = ${onu!.id}`.execute(tx);
        await sql`UPDATE prov.resource_allocation SET onu_id = ${onu!.id} WHERE job_id = ${ctx.job.id}`.execute(tx);
        await sql`UPDATE prov.onu_service_state SET applied_intent_hash = intent_hash, applied_at = now(), drift_status = 'in_sync', drift_details = NULL, updated_at = now(), version = version + 1 WHERE onu_id = ${onu!.id}`.execute(tx);
        await sql`DELETE FROM prov.unauthorized_onu WHERE olt_id = ${olt.id} AND serial_number = ${serial}`.execute(tx);
        if (ids.expected_onu_id) await sql`UPDATE prov.expected_onu SET status = 'provisioned', updated_at = now(), version = version + 1 WHERE id = ${ids.expected_onu_id}`.execute(tx);
        await emit(tx, { tenantId: onu!.tenant_id, type: 'onu.provisioned', subjectType: 'onu', subjectId: onu!.id, data: { onu_id: onu!.id, olt_id: olt.id, serial_number: serial, job_id: ctx.job.id, template_id: intent.template_id, version_no: intent.version_no } });
        await setOnuOperState(tx, { onuId: onu!.id, state: online ? 'online' : 'offline', source: 'engine', cause: 'provisioned' });
      });
      return warnings.length ? new JobOutcome('succeeded_with_warnings', result) : result;
    }
    if (res.status === 'rolled_back') {
      await fail(res.error?.message ?? 'rolled back');
      return new JobOutcome('rolled_back', result, outcomeProblem(res, 'Provisioning was rolled back'));
    }
    // Failed with drift: keep the ONU so it can be inspected and deleted (which cleans the device).
    await ctx.tx(async (tx) => {
      await sql`UPDATE inv.onu SET provisioning_status = 'failed', updated_at = now(), version = version + 1 WHERE id = ${onu!.id}`.execute(tx);
      await sql`UPDATE prov.onu_service_state SET drift_status = 'drift', drift_details = ${JSON.stringify({ job_id: ctx.job.id, warnings })}::jsonb WHERE onu_id = ${onu!.id}`.execute(tx);
      if (ids.unauthorized_onu_id) await sql`DELETE FROM prov.unauthorized_onu WHERE id = ${ids.unauthorized_onu_id}`.execute(tx);
      if (ids.expected_onu_id) await sql`UPDATE prov.expected_onu SET status = 'failed' WHERE id = ${ids.expected_onu_id}`.execute(tx);
      await emit(tx, { tenantId: onu!.tenant_id, type: 'onu.provisioning_failed', subjectType: 'onu', subjectId: onu!.id, data: { onu_id: onu!.id, olt_id: olt.id, reason: res.error?.message ?? null, drift: true } });
    });
    return new JobOutcome('failed', result, outcomeProblem(res, 'Provisioning failed'));
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// Jobs: onu.delete and onu.action
// ---------------------------------------------------------------------------

export async function deleteOnu(deps: EngineDeps, ctx: JobContext) {
  const input = ctx.job.input as { onu_id: string; force?: boolean; previous_status: string };
  const onu = await ctx.tx((tx) => loadOnuRow(tx, input.onu_id));
  if (!onu || onu.deleted_at) return { onu_id: input.onu_id, already_deleted: true };
  const restore = () => ctx.tx((tx) => sql`UPDATE inv.onu SET provisioning_status = ${input.previous_status} WHERE id = ${onu.id} AND provisioning_status = 'deprovisioning'`.execute(tx));
  const { conn } = await openSession(deps, ctx, onu.olt_id);
  try {
    const warnings: string[] = [];
    let device: 'removed' | 'absent' | 'skipped' = 'skipped';
    if (!conn.session || !conn.session.lifecycle) {
      if (!input.force) { await restore(); throw conn.session ? new Problem('capability_not_supported', 'The OLT\'s driver cannot delete ONUs.') : driverProblem(connectionError(conn)); }
      warnings.push('The OLT was not contacted (force): the ONU may still be configured on the device.');
    } else {
      const lc = conn.session.lifecycle;
      const t = targetOf(onu);
      const cfg = await lc.readOnuConfig(t);
      if (cfg.exists && (!cfg.serial || !onu.serial_number || cfg.serial === onu.serial_number)) {
        const plan = await lc.planDelete(t, planning(deps, ctx, { id: onu.olt_id, driver_id: conn.driver!.manifest.id, driver_settings: {} }, {}, onu.id)).catch((e) => { throw asProblem(e); });
        const res = await runPlan(deps, ctx, conn, plan, () => lc.readOnuConfig(t));
        if (res.status === 'dry_run') return { dry_run: true, plan: planView(plan) };
        if (res.status !== 'succeeded' && res.status !== 'succeeded_with_warnings') {
          await restore();
          return new JobOutcome('failed', { onu_id: onu.id, steps: res.steps }, outcomeProblem(res, 'Deleting the ONU on the device failed'));
        }
        device = 'removed';
        warnings.push(...res.warnings);
      } else {
        if (ctx.job.dry_run) return { dry_run: true, plan: [] };
        device = 'absent';
        if (cfg.exists) warnings.push(`Another ONU (${cfg.serial}) occupies this position on the device; it was left untouched.`);
      }
    }
    await ctx.tx((tx) => forgetOnu(tx, onu, 'onu.deleted', { serial_number: onu.serial_number, device, job_id: ctx.job.id }));
    const result = { onu_id: onu.id, device, warnings };
    return warnings.length ? new JobOutcome('succeeded_with_warnings', result) : result;
  } finally {
    await conn.close();
  }
}

export const ACTIONS = { enable: 'enable', disable: 'disable', suspend: 'disable', resume: 'enable', reboot: 'reboot' } as const satisfies Record<string, OnuAction>;
const ADMIN: Record<string, string | null> = { enable: 'enabled', disable: 'disabled', suspend: 'suspended', resume: 'enabled', reboot: null };

export async function onuAction(deps: EngineDeps, ctx: JobContext) {
  const input = ctx.job.input as { onu_id: string; action: keyof typeof ACTIONS };
  const onu = await ctx.tx((tx) => loadOnuRow(tx, input.onu_id));
  if (!onu || onu.deleted_at) throw new Problem('not_found', 'The ONU no longer exists.');
  const { conn } = await openSession(deps, ctx, onu.olt_id);
  try {
    if (!conn.session) throw connectFailure(ctx, conn);
    const lc = conn.session.lifecycle;
    if (!lc) throw new Problem('capability_not_supported', 'The OLT\'s driver cannot change ONUs.');
    const t = targetOf(onu);
    const plan = await lc.planAction(t, ACTIONS[input.action], planning(deps, ctx, { id: onu.olt_id, driver_id: conn.driver!.manifest.id, driver_settings: {} }, {}, onu.id)).catch((e) => { throw asProblem(e); });
    const res = await runPlan(deps, ctx, conn, plan, plan.expect ? () => lc.readOnuConfig(t) : undefined);
    if (res.status === 'dry_run') return { dry_run: true, plan: planView(plan) };
    if (res.status !== 'succeeded' && res.status !== 'succeeded_with_warnings') return new JobOutcome(res.status === 'rolled_back' ? 'rolled_back' : 'failed', { onu_id: onu.id, steps: res.steps }, outcomeProblem(res, `${input.action} failed`));
    const admin = ADMIN[input.action];
    await ctx.tx(async (tx) => {
      if (admin) await sql`UPDATE inv.onu SET admin_state = ${admin}, updated_at = now(), version = version + 1 WHERE id = ${onu.id}`.execute(tx);
      await emit(tx, { tenantId: onu.tenant_id, type: admin ? 'onu.admin_state_changed' : 'onu.rebooted', subjectType: 'onu', subjectId: onu.id, data: { onu_id: onu.id, olt_id: onu.olt_id, action: input.action, ...(admin ? { from: onu.admin_state, to: admin } : {}), job_id: ctx.job.id } });
    });
    const result = { onu_id: onu.id, action: input.action, ...(admin ? { admin_state: admin } : {}), warnings: res.warnings };
    return res.warnings.length ? new JobOutcome('succeeded_with_warnings', result) : result;
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// Job: olt.discover — the unconfigured-ONU feed and zero-touch provisioning
// ---------------------------------------------------------------------------

export async function discover(deps: EngineDeps, ctx: JobContext) {
  const { olt, conn } = await openSession(deps, ctx, ctx.job.olt_id!);
  try {
    if (!conn.session) throw driverProblem(connectionError(conn));
    if (!conn.session.discovery) throw new Problem('capability_not_supported', 'The OLT\'s driver cannot list unconfigured ONUs.');
    const found = await conn.session.discovery.discover().catch((e) => { throw asProblem(e); });
    return ctx.tx((tx) => applyDiscovery(tx, deps, { id: olt.id, tenant_id: olt.tenant_id }, found, ctx.job.id));
  } finally {
    await conn.close();
  }
}

type Rule = { id: string; name: string; match: { olt_ids?: string[]; pon_port_ids?: string[]; sn_prefixes?: string[]; models?: string[] }; action: { template_id: string; description_pattern?: string } };

export async function applyDiscovery(tx: Tx, deps: EngineDeps, olt: { id: string; tenant_id: string }, found: readonly { pon: { frame: number; slot: number; port: number }; serial: string; model?: string; firmware?: string; loid?: string }[], jobId: string) {
  const ports = new Map((await sql<PortRow>`SELECT id, shelf, slot, port, technology, name FROM inv.olt_port WHERE olt_id = ${olt.id} AND kind = 'pon' AND removed_at IS NULL`.execute(tx)).rows.map((p) => [ponKey(p), p]));
  const fresh: { id: string; serial: string; port: PortRow; model: string | null }[] = [];
  const unknownPorts = new Set<string>();
  let known = 0;
  for (const d of found) {
    const key = `${d.pon.frame}/${d.pon.slot}/${d.pon.port}`;
    const port = ports.get(key);
    if (!port) { unknownPorts.add(key); continue; }
    const serial = normalizeSerial(d.serial);
    if (!serial) continue;
    if ((await sql`SELECT 1 FROM inv.onu WHERE serial_number = ${serial} AND deleted_at IS NULL`.execute(tx)).rows.length) { known++; continue; }
    const r = (await sql<{ id: string; status: string; fresh: boolean }>`
      INSERT INTO prov.unauthorized_onu (tenant_id, olt_id, pon_port_id, serial_number, loid, vendor_code, equipment_id, firmware_version, last_job_id)
      VALUES (${olt.tenant_id}, ${olt.id}, ${port.id}, ${serial}, ${d.loid ?? null}, ${serial.slice(0, 4)}, ${d.model ?? null}, ${d.firmware ?? null}, ${jobId})
      ON CONFLICT (olt_id, pon_port_id, identity_key) DO UPDATE SET last_seen_at = now(), last_job_id = excluded.last_job_id,
        equipment_id = coalesce(excluded.equipment_id, prov.unauthorized_onu.equipment_id), firmware_version = coalesce(excluded.firmware_version, prov.unauthorized_onu.firmware_version),
        status = CASE WHEN prov.unauthorized_onu.status = 'gone' OR (prov.unauthorized_onu.status = 'ignored' AND prov.unauthorized_onu.ignored_until < now()) THEN 'pending' ELSE prov.unauthorized_onu.status END,
        first_seen_at = CASE WHEN prov.unauthorized_onu.status = 'gone' THEN now() ELSE prov.unauthorized_onu.first_seen_at END
      RETURNING id, status, first_seen_at >= now() AS fresh`.execute(tx)).rows[0]!;
    if (r.fresh && r.status === 'pending') fresh.push({ id: r.id, serial, port, model: d.model ?? null });
  }
  const gone = await sql`UPDATE prov.unauthorized_onu SET status = 'gone' WHERE olt_id = ${olt.id} AND status = 'pending' AND last_job_id IS DISTINCT FROM ${jobId}`.execute(tx);

  const auto: { serial: string; via: string; job_id?: string; error?: string }[] = [];
  const rules = (await sql<Rule>`SELECT id, name, match, action FROM prov.auto_auth_rule WHERE enabled ORDER BY priority, created_at`.execute(tx)).rows;
  for (const f of fresh) {
    await emit(tx, { tenantId: olt.tenant_id, type: 'onu.discovered', subjectType: 'unauthorized_onu', subjectId: f.id, data: { olt_id: olt.id, pon_port_id: f.port.id, pon_port: f.port.name, serial_number: f.serial, equipment_id: f.model } });
    const site = (await sql<{ site_id: string | null }>`SELECT site_id FROM inv.olt WHERE id = ${olt.id}`.execute(tx)).rows[0]?.site_id ?? null;
    const exp = (await sql<{ id: string; template_id: string; overrides: Record<string, unknown>; description: string | null; external_ref: string | null }>`
      SELECT id, template_id, overrides, description, external_ref FROM prov.expected_onu
       WHERE status = 'waiting' AND serial_number = ${f.serial} AND (expires_at IS NULL OR expires_at > now())
         AND (scope_type = 'tenant' OR (scope_type = 'olt' AND scope_id = ${olt.id}) OR (scope_type = 'pon_port' AND scope_id = ${f.port.id}) OR (scope_type = 'site' AND scope_id = ${site}::uuid))
       LIMIT 1`.execute(tx)).rows[0];
    let req: Omit<ProvisionRequest, 'tenantId' | 'requestId' | 'oltId' | 'ponPortId' | 'serial'> | null = null;
    let via = '';
    if (exp) {
      req = { actor: { type: 'system', id: null }, templateId: exp.template_id, overrides: exp.overrides, ...(exp.description ? { description: exp.description } : {}), ...(exp.external_ref ? { externalRef: exp.external_ref } : {}), expectedId: exp.id };
      via = `expected:${exp.id}`;
    } else {
      const rule = rules.find((r) => (!r.match.olt_ids?.length || r.match.olt_ids.includes(olt.id)) && (!r.match.pon_port_ids?.length || r.match.pon_port_ids.includes(f.port.id))
        && (!r.match.sn_prefixes?.length || r.match.sn_prefixes.some((p) => f.serial.startsWith(p.toUpperCase())))
        && (!r.match.models?.length || (f.model !== null && r.match.models.some((m) => globToRegExp(m).test(f.model!)))));
      if (rule) {
        const desc = rule.action.description_pattern?.replace(/\{serial\}/g, f.serial).replace(/\{port\}/g, f.port.name).replace(/[^A-Za-z0-9 _.,:@#()+\-/]/g, '').slice(0, 64);
        req = { actor: { type: 'rule', id: rule.id }, templateId: rule.action.template_id, ...(desc ? { description: desc } : {}), priority: 4 };
        via = `rule:${rule.name}`;
        await sql`UPDATE prov.auto_auth_rule SET hit_count = hit_count + 1, last_hit_at = now() WHERE id = ${rule.id}`.execute(tx);
      }
    }
    if (!req) continue;
    try {
      // A savepoint keeps one bad match from undoing the whole discovery round.
      const r = req;
      const { job } = await withSavepoint(tx, () => createProvision(tx, deps, { ...r, tenantId: olt.tenant_id, requestId: null, oltId: olt.id, ponPortId: f.port.id, serial: f.serial, unauthorizedId: f.id }));
      auto.push({ serial: f.serial, via, job_id: job.id });
    } catch (e) {
      if (exp) await sql`UPDATE prov.expected_onu SET status = 'failed', updated_at = now(), version = version + 1 WHERE id = ${exp.id}`.execute(tx);
      auto.push({ serial: f.serial, via, error: (e as Error).message });
    }
  }
  return {
    seen: found.length, new: fresh.length, known, gone: Number(gone.numAffectedRows ?? 0), auto_provisioned: auto,
    warnings: unknownPorts.size ? [`ONUs on ports not in the inventory were skipped (${[...unknownPorts].join(', ')}); synchronise the OLT inventory.`] : [],
  };
}

let sp = 0;
async function withSavepoint<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const name = sql.raw(`fc_sp_${++sp}`);
  await sql`SAVEPOINT ${name}`.execute(tx);
  try { const r = await fn(); await sql`RELEASE SAVEPOINT ${name}`.execute(tx); return r; } catch (e) { await sql`ROLLBACK TO SAVEPOINT ${name}`.execute(tx); throw e; }
}
