/** Webhook endpoints, secrets, test pings and the delivery log (FC-P4-001 "Webhooks"), plus the event catalogue. */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Keyring } from '../../platform/crypto.ts';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { etag, idParams, ifMatch, UUID } from '../iam/http.ts';
import { assertTenantWide } from '../inventory/scope.ts';
import { attempt, newSecret, sealSecret, urlProblem, type DeliveryRow, type EndpointRow } from './delivery.ts';
import { EVENT_TYPES } from './catalog.ts';

const TYPE_PATTERN = '^[a-z_]+(\\.[a-z_]+)*(\\.\\*)?$|^\\*$';
const FILTER = { type: 'object', additionalProperties: false, properties: {
  site_ids: { type: 'array', maxItems: 100, items: UUID }, olt_ids: { type: 'array', maxItems: 500, items: UUID }, tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } } } } as const;
const PROPS = {
  name: { type: 'string', minLength: 1, maxLength: 100 }, url: { type: 'string', minLength: 8, maxLength: 2048 },
  event_types: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', maxLength: 100, pattern: TYPE_PATTERN } },
  filter: FILTER, timeout_ms: { type: 'integer', minimum: 1000, maximum: 30000 },
  allow_http: { type: 'boolean' }, allow_private_target: { type: 'boolean' },
} as const;

const EP_SQL = sql`SELECT id, name, url, event_types, filter, status, allow_http, allow_private_target, timeout_ms, consecutive_failures, last_success_at, last_failure_at, disabled_at, created_by, created_at, updated_at, version FROM intg.webhook_endpoint`;
const DELIVERY_SQL = sql`SELECT d.id, d.event_id, d.event_type, d.status, d.attempts, d.next_attempt_at, d.last_response_status,
    (SELECT a.latency_ms FROM intg.webhook_attempt a WHERE a.delivery_id = d.id ORDER BY a.attempt DESC LIMIT 1) AS last_latency_ms, d.last_error, d.created_at, d.completed_at
  FROM intg.webhook_delivery d`;

/** Webhooks belong to the tenant: writing them needs webhook:write tenant-wide; HTTP and private targets also need tenant:update. */
function checkWrite(p: Principal, b: { url?: string; allow_http?: boolean; allow_private_target?: boolean }, cur?: { url: string; allow_http: boolean }) {
  assertTenantWide(p, 'webhook:write');
  if ((b.allow_http || b.allow_private_target) && !p.grants.canTenantWide('tenant:update')) {
    throw new Problem('permission_denied', 'Allowing plain HTTP or private targets needs the tenant:update permission (administrators).', { permission: 'tenant:update' });
  }
  const url = b.url ?? cur?.url;
  const why = url ? urlProblem(url, b.allow_http ?? cur?.allow_http ?? false) : null;
  if (why) throw new Problem('validation_failed', `The URL ${why}.`, { errors: [{ path: '/url', code: 'invalid', message: why }] });
}

async function load(tx: Tx, id: string, lock = false) {
  const r = (await sql<EndpointRow & { version: number }>`${EP_SQL} WHERE id = ${id} ${lock ? sql`FOR UPDATE` : sql``}`.execute(tx)).rows[0];
  if (!r) throw new Problem('not_found', 'No such webhook.');
  return r;
}

export function webhookRoutes(db: Database, master: Keyring, cursors: Cursors, deliver: { installationId(): Promise<string>; version: string; wake(): void }) {
  return async (api: FastifyInstance) => {
    api.get('/event-types', { config: { permission: 'authenticated' } }, async () => ({ data: EVENT_TYPES }));

    api.get('/webhooks', { config: { permission: 'webhook:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string };
      const c = cursors.decode<{ id: string }>(q.cursor);
      return db.tenant(p.tenantId, async (tx) => {
        const rows = (await sql<{ id: string }>`${EP_SQL} WHERE ${c ? sql`id > ${c.id}` : sql`true`} ORDER BY id LIMIT ${q.limit + 1}`.execute(tx)).rows;
        return page(rows, q.limit, (r) => cursors.encode({ id: r.id }));
      });
    });

    api.post('/webhooks', {
      config: { permission: 'webhook:write' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'url', 'event_types'], properties: PROPS } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as { name: string; url: string; event_types: string[]; filter?: object; timeout_ms?: number; allow_http?: boolean; allow_private_target?: boolean };
      checkWrite(p, b);
      const secret = newSecret();
      const out = await db.tenant(p.tenantId, async (tx) => {
        const id = (await sql<{ id: string }>`INSERT INTO intg.webhook_endpoint (tenant_id, name, url, event_types, filter, timeout_ms, allow_http, allow_private_target, created_by)
          VALUES (${p.tenantId}, ${b.name}, ${b.url}, ${b.event_types}::text[], ${JSON.stringify(b.filter ?? {})}, ${b.timeout_ms ?? 10000}, ${b.allow_http ?? false}, ${b.allow_private_target ?? false}, ${p.type === 'user' ? p.id : null})
          RETURNING id`.execute(tx)).rows[0]!.id;
        await sql`INSERT INTO intg.webhook_secret (tenant_id, endpoint_id, secret_enc) VALUES (${p.tenantId}, ${id}, ${sealSecret(master, id, secret)})`.execute(tx);
        await auditInTx(req, tx, { action: 'webhook.create', targetType: 'webhook', targetId: id, metadata: { url: b.url, event_types: b.event_types } });
        return load(tx, id);
      });
      return reply.code(201).header('location', `/api/v1/webhooks/${out.id}`).header('etag', etag(out.version)).send({ ...out, secret });
    });

    api.get('/webhooks/:id', { config: { permission: 'webhook:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, (tx) => load(tx, (req.params as { id: string }).id));
      return reply.header('etag', etag(r.version)).send(r);
    });

    api.patch('/webhooks/:id', {
      config: { permission: 'webhook:write' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { ...PROPS, status: { type: 'string', enum: ['active', 'paused'] } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as Partial<EndpointRow> & { status?: 'active' | 'paused' };
      const want = ifMatch(req);
      const r = await db.tenant(p.tenantId, async (tx) => {
        const cur = await load(tx, (req.params as { id: string }).id, true);
        if (want !== null && want !== cur.version) throw new Problem('version_mismatch', 'The webhook was changed by someone else; reload it.');
        checkWrite(p, b, cur);
        const sets = [
          b.name !== undefined && sql`name = ${b.name}`, b.url !== undefined && sql`url = ${b.url}`, b.event_types !== undefined && sql`event_types = ${b.event_types}::text[]`,
          b.filter !== undefined && sql`filter = ${JSON.stringify(b.filter)}`, b.timeout_ms !== undefined && sql`timeout_ms = ${b.timeout_ms}`,
          b.allow_http !== undefined && sql`allow_http = ${b.allow_http}`, b.allow_private_target !== undefined && sql`allow_private_target = ${b.allow_private_target}`,
          // Re-activating a disabled endpoint resets its failure count; its dead deliveries can be redelivered.
          b.status !== undefined && sql`status = ${b.status}, disabled_at = NULL${b.status === 'active' && cur.status !== 'active' ? sql`, consecutive_failures = 0` : sql``}`,
        ].filter((x): x is NonNullable<typeof x> & object => !!x);
        await sql`UPDATE intg.webhook_endpoint SET ${sql.join(sets, sql`, `)} WHERE id = ${cur.id}`.execute(tx);
        await auditInTx(req, tx, { action: 'webhook.update', targetType: 'webhook', targetId: cur.id, metadata: { fields: Object.keys(b) } });
        return load(tx, cur.id);
      });
      return reply.header('etag', etag(r.version)).send(r);
    });

    api.delete('/webhooks/:id', { config: { permission: 'webhook:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'webhook:write');
      await db.tenant(p.tenantId, async (tx) => {
        const cur = await load(tx, (req.params as { id: string }).id, true);
        await sql`UPDATE intg.webhook_delivery SET status = 'suppressed', next_attempt_at = NULL, completed_at = now(), last_error = 'endpoint deleted' WHERE endpoint_id = ${cur.id} AND status IN ('pending', 'retrying')`.execute(tx);
        await sql`DELETE FROM intg.webhook_endpoint WHERE id = ${cur.id}`.execute(tx);
        await auditInTx(req, tx, { action: 'webhook.delete', targetType: 'webhook', targetId: cur.id, metadata: { url: cur.url } });
      });
      return reply.code(204).send();
    });

    api.post('/webhooks/:id/rotate-secret', {
      config: { permission: 'webhook:write' },
      schema: { params: idParams(), body: { type: ['object', 'null'], additionalProperties: false, properties: { overlap_seconds: { type: 'integer', minimum: 0, maximum: 604800 } } } },
    }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'webhook:write');
      const overlap = (req.body as { overlap_seconds?: number } | null)?.overlap_seconds ?? 86400;
      const secret = newSecret();
      const expires = new Date(Date.now() + overlap * 1000);
      await db.tenant(p.tenantId, async (tx) => {
        const cur = await load(tx, (req.params as { id: string }).id, true);
        await sql`UPDATE intg.webhook_secret SET expires_at = least(coalesce(expires_at, 'infinity'), ${expires}) WHERE endpoint_id = ${cur.id}`.execute(tx);
        await sql`INSERT INTO intg.webhook_secret (tenant_id, endpoint_id, secret_enc) VALUES (${p.tenantId}, ${cur.id}, ${sealSecret(master, cur.id, secret)})`.execute(tx);
        await sql`DELETE FROM intg.webhook_secret WHERE endpoint_id = ${cur.id} AND expires_at < now()`.execute(tx);
        await auditInTx(req, tx, { action: 'webhook.rotate_secret', targetType: 'webhook', targetId: cur.id, metadata: { overlap_seconds: overlap } });
      });
      return { secret, previous_secret_expires_at: expires.toISOString() };
    });

    api.post('/webhooks/:id/test', { config: { permission: 'webhook:write' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'webhook:write');
      const d = await db.tenant(p.tenantId, async (tx) => {
        const cur = await load(tx, (req.params as { id: string }).id);
        const ev = await emit(tx, { tenantId: p.tenantId, type: 'fibercore.ping', subjectType: 'webhook', subjectId: cur.id, data: { webhook_id: cur.id, message: 'Test delivery from FiberCore.' } });
        // Held back from the worker (next_attempt_at in an hour) while this request delivers it.
        return (await sql<DeliveryRow>`INSERT INTO intg.webhook_delivery (tenant_id, endpoint_id, event_id, event_type, status, next_attempt_at)
          VALUES (${p.tenantId}, ${cur.id}, ${ev.eventId}, 'fibercore.ping', 'pending', now() + interval '1 hour') RETURNING *`.execute(tx)).rows[0]!;
      });
      // A paused endpoint still gets its test.
      await attempt(db, master, await deliver.installationId(), deliver.version, d, true);
      return db.tenant(p.tenantId, async (tx) => (await sql`${DELIVERY_SQL} WHERE d.id = ${d.id}`.execute(tx)).rows[0]);
    });

    api.get('/webhooks/:id/deliveries', {
      config: { permission: 'webhook:read' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: {
        limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: { type: 'string', pattern: '^(pending|retrying|succeeded|dead|suppressed)(,(pending|retrying|succeeded|dead|suppressed))*$' }, event_type: { type: 'string', maxLength: 100 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; status?: string; event_type?: string };
      const c = cursors.decode<{ t: string; id: string }>(q.cursor);
      return db.tenant(p.tenantId, async (tx) => {
        const ep = await load(tx, (req.params as { id: string }).id);
        const rows = (await sql<{ id: string; created_at: Date }>`${DELIVERY_SQL} WHERE d.endpoint_id = ${ep.id}
          ${q.status ? sql`AND d.status = ANY(${q.status.split(',')}::text[])` : sql``} ${q.event_type ? sql`AND d.event_type = ${q.event_type}` : sql``}
          ${c ? sql`AND (d.created_at, d.id) < (${c.t}::timestamptz, ${c.id}::uuid)` : sql``} ORDER BY d.created_at DESC, d.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows;
        return page(rows, q.limit, (r) => cursors.encode({ t: new Date(r.created_at).toISOString(), id: r.id }));
      });
    });

    api.get('/webhooks/:id/deliveries/:delivery_id/attempts', {
      config: { permission: 'webhook:read' },
      schema: { params: { type: 'object', required: ['id', 'delivery_id'], properties: { id: UUID, delivery_id: UUID } } },
    }, async (req) => {
      const p = principalOf(req);
      const prm = req.params as { id: string; delivery_id: string };
      return db.tenant(p.tenantId, async (tx) => {
        const d = (await sql`SELECT 1 FROM intg.webhook_delivery WHERE id = ${prm.delivery_id} AND endpoint_id = ${prm.id}`.execute(tx)).rows[0];
        if (!d) throw new Problem('not_found', 'No such delivery for this webhook.');
        return { data: (await sql`SELECT attempt, attempted_at, request_headers, response_status, response_headers, response_excerpt, latency_ms, error
          FROM intg.webhook_attempt WHERE delivery_id = ${prm.delivery_id} ORDER BY attempt`.execute(tx)).rows };
      });
    });

    api.post('/webhooks/:id/deliveries/:delivery_id/redeliver', {
      config: { permission: 'webhook:write' },
      schema: { params: { type: 'object', required: ['id', 'delivery_id'], properties: { id: UUID, delivery_id: UUID } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'webhook:write');
      const prm = req.params as { id: string; delivery_id: string };
      const r = await db.tenant(p.tenantId, async (tx) => {
        const ep = await load(tx, prm.id);
        const d = (await sql<DeliveryRow>`SELECT * FROM intg.webhook_delivery WHERE id = ${prm.delivery_id} AND endpoint_id = ${ep.id}`.execute(tx)).rows[0];
        if (!d) throw new Problem('not_found', 'No such delivery for this webhook.');
        if (!(await sql`SELECT 1 FROM intg.outbox_event WHERE event_id = ${d.event_id}`.execute(tx)).rows.length) throw new Problem('conflict', 'The event is older than the 7-day retention and can no longer be delivered.');
        const n = (await sql<{ id: string }>`INSERT INTO intg.webhook_delivery (tenant_id, endpoint_id, event_id, event_type, status, next_attempt_at)
          VALUES (${p.tenantId}, ${ep.id}, ${d.event_id}, ${d.event_type}, 'pending', now()) RETURNING id`.execute(tx)).rows[0]!;
        await auditInTx(req, tx, { action: 'webhook.redeliver', targetType: 'webhook', targetId: ep.id, metadata: { delivery_id: d.id, event_id: d.event_id } });
        return (await sql`${DELIVERY_SQL} WHERE d.id = ${n.id}`.execute(tx)).rows[0];
      });
      deliver.wake();
      return reply.code(202).send(r);
    });
  };
}
