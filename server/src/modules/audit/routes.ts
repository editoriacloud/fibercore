/** GET /audit-entries (+ export, verify) and GET /device-commands (P4 §12, FR-AUD-002/003/004). */
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { principalOf } from '../iam/guard.ts';

const ts = { type: 'string', format: 'date-time' } as const;
const uuid = { type: 'string', format: 'uuid' } as const;
const FILTERS = {
  actor_id: uuid, actor_type: { type: 'string', enum: ['user', 'api_key', 'oauth_client', 'collector', 'system'] },
  action: { type: 'string', maxLength: 100, pattern: '^[a-z0-9_.]+\\*?$' }, outcome: { type: 'string', enum: ['success', 'failure', 'denied'] },
  target_type: { type: 'string', maxLength: 50 }, target_id: uuid, request_id: { type: 'string', maxLength: 128 }, from: ts, to: ts,
} as const;
type Filters = { actor_id?: string; actor_type?: string; action?: string; outcome?: string; target_type?: string; target_id?: string; request_id?: string; from?: string; to?: string };

function where(f: Filters): RawBuilder<unknown> {
  const c: RawBuilder<unknown>[] = [sql`true`];
  if (f.actor_id) c.push(sql`actor_id = ${f.actor_id}`);
  if (f.actor_type) c.push(sql`actor_type = ${f.actor_type}`);
  if (f.action) c.push(f.action.endsWith('*') ? sql`action LIKE ${f.action.slice(0, -1).replace(/_/g, '\\_') + '%'}` : sql`action = ${f.action}`);
  if (f.outcome) c.push(sql`outcome = ${f.outcome}`);
  if (f.target_type) c.push(sql`target_type = ${f.target_type}`);
  if (f.target_id) c.push(sql`target_id = ${f.target_id}`);
  if (f.request_id) c.push(sql`request_id = ${f.request_id}`);
  if (f.from) c.push(sql`occurred_at >= ${f.from}::timestamptz`);
  if (f.to) c.push(sql`occurred_at < ${f.to}::timestamptz`);
  return sql.join(c, sql` AND `);
}

type Row = Record<string, unknown> & { id: string; us: string };
const SELECT = sql`SELECT id, occurred_at, (extract(epoch FROM occurred_at) * 1000000)::bigint::text AS us, actor_type, actor_id, actor_label, action, outcome,
  target_type, target_id, changes, metadata, host(ip) AS ip, user_agent, request_id, seq, encode(hash, 'hex') AS hash FROM audit.entry`;
const shape = (r: Row) => ({
  id: r.id, occurred_at: r.occurred_at, actor: { type: r.actor_type, id: r.actor_id, label: r.actor_label }, action: r.action, outcome: r.outcome,
  target: r.target_type || r.target_id ? { type: r.target_type, id: r.target_id } : null, changes: r.changes, metadata: r.metadata,
  ip: r.ip, user_agent: r.user_agent, request_id: r.request_id, seq: r.seq === null ? null : Number(r.seq), hash: r.hash,
});
const after = (c: { us: string; id: string } | undefined) => c ? sql`AND (occurred_at, id) < (timestamptz 'epoch' + (${c.us} || ' microseconds')::interval, ${c.id}::uuid)` : sql``;

const CSV_COLS = ['id', 'occurred_at', 'actor_type', 'actor_id', 'actor_label', 'action', 'outcome', 'target_type', 'target_id', 'changes', 'metadata', 'ip', 'user_agent', 'request_id', 'seq', 'hash'] as const;
const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const EXPORT_MAX = 1_000_000;

export function auditRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    api.get('/audit-entries', {
      config: { permission: 'audit:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...FILTERS, limit: LIMIT_SCHEMA, cursor: { type: 'string' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as Filters & { limit: number; cursor?: string };
      const c = cursors.decode<{ us: string; id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<Row>`${SELECT} WHERE ${where(q)} ${after(c ?? undefined)} ORDER BY occurred_at DESC, id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      const out = page(rows, q.limit, (l) => cursors.encode({ us: l.us, id: l.id }));
      return { ...out, data: out.data.map(shape) };
    });

    api.get('/audit-entries/export', {
      config: { permission: 'audit:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, required: ['format'], properties: { ...FILTERS, format: { type: 'string', enum: ['csv', 'json'] } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const q = req.query as Filters & { format: 'csv' | 'json' };
      async function* gen() {
        let c: { us: string; id: string } | undefined;
        let n = 0;
        yield q.format === 'csv' ? CSV_COLS.join(',') + '\r\n' : '[';
        for (;;) {
          const rows = await db.tenant(p.tenantId, async (tx) => (await sql<Row>`${SELECT} WHERE ${where(q)} ${after(c)} ORDER BY occurred_at DESC, id DESC LIMIT 1000`.execute(tx)).rows);
          for (const r of rows) {
            if (q.format === 'csv') yield CSV_COLS.map((k) => csvCell(r[k])).join(',') + '\r\n';
            else yield (n ? ',\n' : '\n') + JSON.stringify(shape(r));
            n++;
          }
          if (rows.length < 1000 || n >= EXPORT_MAX) break;
          const l = rows[rows.length - 1]!; c = { us: l.us, id: l.id };
        }
        if (q.format === 'json') yield '\n]\n';
      }
      const name = `audit-${new Date().toISOString().slice(0, 10)}.${q.format}`;
      return reply.type(q.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json').header('content-disposition', `attachment; filename="${name}"`).send(Readable.from(gen()));
    });

    api.get('/audit-entries/verify', {
      config: { permission: 'audit:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { from_seq: { type: 'integer', minimum: 1 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const fromSeq = (req.query as { from_seq?: number }).from_seq ?? null;
      return db.tenant(p.tenantId, (tx) => verifyChain(tx, p.tenantId, fromSeq));
    });

    api.get('/device-commands', {
      config: { permission: 'audit:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { olt_id: uuid, job_id: uuid, status: { type: 'string', enum: ['ok', 'error', 'timeout'] }, from: ts, to: ts, limit: LIMIT_SCHEMA, cursor: { type: 'string' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { olt_id?: string; job_id?: string; status?: string; from?: string; to?: string; limit: number; cursor?: string };
      const c = cursors.decode<{ us: string; id: string }>(q.cursor);
      const f: RawBuilder<unknown>[] = [sql`true`];
      if (q.olt_id) f.push(sql`olt_id = ${q.olt_id}`);
      if (q.job_id) f.push(sql`job_id = ${q.job_id}`);
      if (q.status) f.push(sql`status = ${q.status}`);
      if (q.from) f.push(sql`occurred_at >= ${q.from}::timestamptz`);
      if (q.to) f.push(sql`occurred_at < ${q.to}::timestamptz`);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<Row>`SELECT id, occurred_at, (extract(epoch FROM occurred_at) * 1000000)::bigint::text AS us, olt_id, job_id, job_step_id,
          transport, operation, command_redacted AS command, response_excerpt AS response, status, duration_ms, collector_id
        FROM audit.device_command WHERE ${sql.join(f, sql` AND `)} ${after(c ?? undefined)} ORDER BY occurred_at DESC, id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      const out = page(rows, q.limit, (l) => cursors.encode({ us: l.us, id: l.id }));
      return { ...out, data: out.data.map(({ us: _us, ...r }) => r) };
    });
  };
}

export interface VerifyResult { ok: boolean; checked: number; first_seq: number | null; last_seq: number | null; bad_seq: number | null; reason: string | null; unsealed: number }

export async function verifyChain(tx: Parameters<Parameters<Database['tenant']>[1]>[0], tenantId: string, fromSeq: number | null = null): Promise<VerifyResult> {
  const r = (await sql<Record<string, string | boolean | null>>`SELECT * FROM audit.verify(${tenantId}, ${fromSeq}::bigint)`.execute(tx)).rows[0]!;
  const num = (v: unknown) => (v === null ? null : Number(v));
  return { ok: r.ok === true, checked: Number(r.checked), first_seq: num(r.first_seq), last_seq: num(r.last_seq), bad_seq: num(r.bad_seq), reason: (r.reason as string | null) ?? null, unsealed: Number(r.unsealed) };
}

