/**
 * Jobs API (P4 /jobs, FR-OPS): list, read (with long-poll `wait` and
 * `include=steps`) and cancel. A job tied to an OLT is visible to whoever may
 * read jobs on that OLT; other jobs to tenant-wide readers and to their requester.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { requestCancel, type JobRow } from '../../platform/jobs.ts';
import type { FcModule } from '../../platform/modules.ts';
import { Cursors, LIMIT_SCHEMA, page } from '../../platform/pagination.ts';
import type { Principal } from '../iam/grants.ts';
import { principalOf } from '../iam/guard.ts';
import { idParams, UUID } from '../iam/http.ts';
import { oltScope } from '../inventory/scope.ts';

const STATUSES = ['queued', 'running', 'succeeded', 'succeeded_with_warnings', 'failed', 'rolled_back', 'cancelled'] as const;
const DONE = new Set(['succeeded', 'succeeded_with_warnings', 'failed', 'rolled_back', 'cancelled']);

/** Visibility condition on ops.job j. */
function jobScope(p: Principal, perm: 'job:read' | 'job:cancel') {
  const tenantWide = p.grants.canTenantWide(perm);
  return sql`((j.olt_id IS NULL AND (${tenantWide} OR j.requested_by_id = ${p.id}::uuid))
    OR (j.olt_id IS NOT NULL AND EXISTS (SELECT 1 FROM inv.olt o WHERE o.id = j.olt_id AND ${oltScope(p, perm)})))`;
}

export function jobView(j: JobRow, steps?: unknown[]) {
  const result = (j.result ?? null) as Record<string, unknown> | null;
  return {
    id: j.id, kind: j.kind, status: j.status, dry_run: j.dry_run,
    target: j.target_type && j.target_id ? { type: j.target_type, id: j.target_id } : null,
    olt_id: j.olt_id, requested_by: { type: j.requested_by_type, id: j.requested_by_id ?? null }, parent_job_id: j.parent_job_id, progress: j.progress,
    children: j.children_total ? { total: j.children_total, done: j.children_done, failed: j.children_failed } : null,
    plan: j.plan ?? null, ...(steps ? { steps } : {}),
    result, error: j.error ?? null,
    warnings: Array.isArray(result?.warnings) ? result!.warnings : [],
    attempts: j.attempts, queued_at: j.queued_at, started_at: j.started_at, finished_at: j.finished_at,
  };
}

async function loadJob(tx: Tx, p: Principal, id: string, perm: 'job:read' | 'job:cancel' = 'job:read') {
  const r = (await sql<JobRow>`SELECT j.* FROM ops.job j WHERE j.id = ${id} AND ${jobScope(p, perm)}`.execute(tx)).rows[0];
  if (!r) throw new Problem('not_found', 'No such job.');
  return r;
}

/** Wait up to `waitS` seconds for a job to finish; 200 when finished, else 202 with Location. */
export async function sendJob(db: Database, tenantId: string, reply: FastifyReply, job: JobRow, waitS = 0, steps = false, accepted = true) {
  let j = job;
  const until = Date.now() + Math.min(60, Math.max(0, waitS)) * 1000;
  while (!DONE.has(j.status) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 200));
    j = await db.tenant(tenantId, async (tx) => (await sql<JobRow>`SELECT * FROM ops.job WHERE id = ${j.id}`.execute(tx)).rows[0] ?? j);
  }
  const st = steps ? await db.tenant(tenantId, async (tx) => (await sql`SELECT seq, name, kind, status, compensates_seq, command_redacted, output_excerpt, error, started_at, finished_at FROM ops.job_step WHERE job_id = ${j.id} ORDER BY seq`.execute(tx)).rows) : undefined;
  if (!DONE.has(j.status) && accepted) reply.code(202).header('location', `/api/v1/jobs/${j.id}`);
  return reply.send(jobView(j, st));
}

export function jobRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    api.get('/jobs', {
      config: { permission: 'job:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: {
        limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: { type: 'string', maxLength: 200 }, kind: { type: 'string', maxLength: 64 },
        olt_id: UUID, target_id: UUID, parent_job_id: UUID } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; status?: string; kind?: string; olt_id?: string; target_id?: string; parent_job_id?: string };
      const statuses = q.status ? q.status.split(',') : null;
      if (statuses?.some((s) => !(STATUSES as readonly string[]).includes(s))) throw new Problem('validation_failed', `status must be among ${STATUSES.join(', ')}.`);
      const c = cursors.decode<{ id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<JobRow>`SELECT j.* FROM ops.job j WHERE ${jobScope(p, 'job:read')}
        ${statuses ? sql`AND j.status = ANY(${statuses}::text[])` : sql``} ${q.kind ? sql`AND j.kind = ${q.kind}` : sql``}
        ${q.olt_id ? sql`AND j.olt_id = ${q.olt_id}` : sql``} ${q.target_id ? sql`AND j.target_id = ${q.target_id}` : sql``} ${q.parent_job_id ? sql`AND j.parent_job_id = ${q.parent_job_id}` : sql``}
        ${c ? sql`AND j.id < ${c.id}::uuid` : sql``} ORDER BY j.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      const pg = page(rows, q.limit, (l) => cursors.encode({ id: l.id }));
      return { ...pg, data: pg.data.map((j) => jobView(j)) };
    });

    api.get('/jobs/:id', {
      config: { permission: 'job:read' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { wait: { type: 'integer', minimum: 0, maximum: 60, default: 0 }, include: { type: 'string', enum: ['steps'] } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const q = req.query as { wait: number; include?: string };
      const j = await db.tenant(p.tenantId, (tx) => loadJob(tx, p, (req.params as { id: string }).id));
      return sendJob(db, p.tenantId, reply, j, q.wait, q.include === 'steps', false);
    });

    api.post('/jobs/:id/cancel', { config: { permission: 'job:cancel' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const j = await db.tenant(p.tenantId, async (tx) => { const cur = await loadJob(tx, p, (req.params as { id: string }).id, 'job:cancel'); return requestCancel(tx, cur.id); });
      return reply.code(202).send(jobView(j));
    });
  };
}

export const jobsModule: FcModule = {
  name: 'jobs',
  register(ctx) {
    ctx.routes(jobRoutes(ctx.db, new Cursors(ctx.cfg.masterKey!)));
  },
};
