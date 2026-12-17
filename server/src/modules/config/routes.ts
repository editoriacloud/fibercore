/** Configuration backups (FC-P4-001 "Configuration"): snapshots, content, diff, backup now. */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, type JobRow } from '../../platform/jobs.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { idParams, UUID } from '../iam/http.ts';
import { loadOlt } from '../inventory/olts.ts';
import { canOnOlt } from '../inventory/scope.ts';
import { sendJob } from '../jobs/index.ts';
import { readContent } from './backup.ts';
import { unifiedDiff } from './diff.ts';

const SNAP_SQL = sql`SELECT s.id, s.olt_id, s.captured_at, s.trigger, s.changed, b.size_bytes, b.line_count, s.diff_summary, s.job_id, s.created_by
  FROM cfg.config_snapshot s JOIN cfg.config_blob b ON b.tenant_id = s.tenant_id AND b.content_hash = s.content_hash`;

/** Viewing and taking backups both need olt:backup on the OLT (configurations hold secrets such as SNMP communities). */
async function olt(tx: Tx, p: Principal, id: string) {
  const o = await loadOlt(tx, p, id);
  if (!canOnOlt(p, 'olt:backup', o)) throw new Problem('permission_denied', 'This needs the olt:backup permission for this OLT.', { permission: 'olt:backup' });
  return o as typeof o & { name: string };
}
async function snapshot(tx: Tx, oltId: string, id: string) {
  const s = (await sql<{ id: string; content_hash: Buffer; captured_at: Date }>`SELECT id, content_hash, captured_at FROM cfg.config_snapshot WHERE id = ${id} AND olt_id = ${oltId}`.execute(tx)).rows[0];
  if (!s) throw new Problem('not_found', 'No such snapshot for this OLT.');
  return s;
}

export function configRoutes(db: Database, cursors: Cursors, poke: () => void) {
  return async (api: FastifyInstance) => {
    api.get('/olts/:id/backups', {
      config: { permission: 'olt:backup' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, changed_only: { type: 'boolean', default: false } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; changed_only: boolean };
      const c = cursors.decode<{ t: string; id: string }>(q.cursor);
      return db.tenant(p.tenantId, async (tx) => {
        const o = await olt(tx, p, (req.params as { id: string }).id);
        const rows = (await sql<{ id: string; captured_at: Date }>`${SNAP_SQL} WHERE s.olt_id = ${o.id} ${q.changed_only ? sql`AND s.changed` : sql``}
          ${c ? sql`AND (s.captured_at, s.id) < (${c.t}::timestamptz, ${c.id}::uuid)` : sql``} ORDER BY s.captured_at DESC, s.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows;
        return page(rows, q.limit, (r) => cursors.encode({ t: new Date(r.captured_at).toISOString(), id: r.id }));
      });
    });

    api.post('/olts/:id/backups', {
      config: { permission: 'olt:backup' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { wait: { type: 'integer', minimum: 0, maximum: 60, default: 0 } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const job = await db.tenant(p.tenantId, async (tx) => {
        const o = await olt(tx, p, (req.params as { id: string }).id);
        if (o.lifecycle === 'planned' || o.lifecycle === 'decommissioned') throw new Problem('conflict', `The OLT is ${o.lifecycle}; it has no configuration to back up.`);
        const running = (await sql<JobRow>`SELECT * FROM ops.job WHERE olt_id = ${o.id} AND kind = 'olt.backup' AND status IN ('queued', 'running') ORDER BY queued_at LIMIT 1`.execute(tx)).rows[0];
        if (running) return running;
        const j = await enqueue(tx, { tenantId: p.tenantId, kind: 'olt.backup', oltId: o.id, target: { type: 'olt', id: o.id }, priority: 4, maxAttempts: 1, requestedBy: { type: p.type, id: p.id }, requestId: String(req.id), input: { trigger: 'manual' } });
        await auditInTx(req, tx, { action: 'olt.backup', targetType: 'olt', targetId: o.id, metadata: { job_id: j.id } });
        return j;
      });
      poke();
      return sendJob(db, p.tenantId, reply, job, (req.query as { wait: number }).wait);
    });

    api.get('/olts/:id/backups/diff', {
      config: { permission: 'olt:backup' },
      schema: { params: idParams(), querystring: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: { from: UUID, to: UUID } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { from: string; to: string };
      return db.tenant(p.tenantId, async (tx) => {
        const o = await olt(tx, p, (req.params as { id: string }).id);
        const [a, b] = [await snapshot(tx, o.id, q.from), await snapshot(tx, o.id, q.to)];
        const d = unifiedDiff(await readContent(tx, a.content_hash), await readContent(tx, b.content_hash),
          [`${o.name} ${new Date(a.captured_at).toISOString()}`, `${o.name} ${new Date(b.captured_at).toISOString()}`]);
        return { from: a.id, to: b.id, added_lines: d.added_lines, removed_lines: d.removed_lines, sections: d.sections, unified_diff: d.unified_diff };
      });
    });

    api.get('/olts/:id/backups/:snapshot_id', {
      config: { permission: 'olt:backup' },
      schema: { params: { type: 'object', required: ['id', 'snapshot_id'], properties: { id: UUID, snapshot_id: UUID } } },
    }, async (req) => {
      const p = principalOf(req);
      const prm = req.params as { id: string; snapshot_id: string };
      return db.tenant(p.tenantId, async (tx) => {
        const o = await olt(tx, p, prm.id);
        const r = (await sql`${SNAP_SQL} WHERE s.olt_id = ${o.id} AND s.id = ${prm.snapshot_id}`.execute(tx)).rows[0];
        if (!r) throw new Problem('not_found', 'No such snapshot for this OLT.');
        return r;
      });
    });

    api.get('/olts/:id/backups/:snapshot_id/content', {
      config: { permission: 'olt:backup' },
      schema: { params: { type: 'object', required: ['id', 'snapshot_id'], properties: { id: UUID, snapshot_id: UUID } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const prm = req.params as { id: string; snapshot_id: string };
      const { name, at, text } = await db.tenant(p.tenantId, async (tx) => {
        const o = await olt(tx, p, prm.id);
        const s = await snapshot(tx, o.id, prm.snapshot_id);
        return { name: o.name, at: new Date(s.captured_at), text: await readContent(tx, s.content_hash) };
      });
      const file = `${name.replace(/[^A-Za-z0-9._-]+/g, '_')}-${at.toISOString().replace(/[:.]/g, '').slice(0, 15)}.cfg`;
      return reply.type('text/plain; charset=utf-8').header('content-disposition', `attachment; filename="${file}"`).send(text);
    });
  };
}
