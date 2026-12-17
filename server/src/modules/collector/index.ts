/**
 * Module 8e: remote collectors (FC-P8-008). Registration and tokens, the
 * endpoints collectors call (heartbeat, forwarded traps), status tracking.
 * The agent itself (FC_ROLE=collector) is in agent.ts.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import type { FcModule } from '../../platform/modules.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import { idParams, UUID } from '../iam/http.ts';
import { assertTenantWide } from '../inventory/scope.ts';
import { trapHandler, type Notification } from '../faults/traps.ts';
import type { ForwardedTrap } from './agent.ts';

export { startCollectorAgent } from './agent.ts';

const hash = (s: string) => createHash('sha256').update(s).digest();
const newToken = (id: string) => { const secret = randomBytes(32).toString('base64url'); return { token: `fcc_${id}.${secret}`, hash: hash(secret) }; };
const VIEW = sql`SELECT id, name, site_id, CASE WHEN status = 'connected' AND last_seen_at < now() - interval '3 minutes' THEN 'disconnected' ELSE status END AS status,
  software_version, hostname, host(last_ip) AS last_ip, last_seen_at, capabilities, stats, created_at, revoked_at FROM ops.collector`;

/** Collector requests carry `Authorization: Bearer fcc_<id>.<secret>`. */
async function collectorOf(db: Database, req: FastifyRequest) {
  const m = /^Bearer fcc_([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,})$/.exec(String(req.headers.authorization ?? ''));
  if (!m) throw new Problem('unauthenticated', 'Send the collector token as a bearer token.');
  const c = await db.system(async (tx) => (await sql<{ id: string; tenant_id: string; status: string; enrollment_token_hash: Buffer | null }>`SELECT id, tenant_id, status, enrollment_token_hash FROM ops.collector WHERE id = ${m[1]}`.execute(tx)).rows[0]);
  const want = c?.enrollment_token_hash;
  if (!c || !want || c.status === 'revoked' || !timingSafeEqual(want, hash(m[2]!))) throw new Problem('unauthenticated', 'Unknown or revoked collector token.');
  return c;
}

export const collectorModule: FcModule = {
  name: 'collector',
  register(ctx) {
    const db = ctx.db;
    const handlers = new Map<string, ReturnType<typeof trapHandler>>();
    ctx.routes((api: FastifyInstance) => {
      // ---- Called by collectors ----
      api.post('/collector/heartbeat', {
        config: { permission: 'public' },
        schema: { body: { type: 'object', additionalProperties: false, properties: { version: { type: 'string', maxLength: 50 }, hostname: { type: 'string', maxLength: 255 }, stats: { type: 'object', maxProperties: 30 }, capabilities: { type: 'object', maxProperties: 30 } } } },
      }, async (req) => {
        const c = await collectorOf(db, req);
        const b = req.body as { version?: string; hostname?: string; stats?: object; capabilities?: object };
        await db.tenant(c.tenant_id, (tx) => sql`UPDATE ops.collector SET status = 'connected', last_seen_at = now(), last_ip = ${req.ip ?? null}::inet, software_version = ${b.version ?? null},
          hostname = ${b.hostname ?? null}, stats = ${JSON.stringify(b.stats ?? {})}, capabilities = ${JSON.stringify(b.capabilities ?? {})} WHERE id = ${c.id}`.execute(tx));
        return { ok: true, server_time: new Date().toISOString() };
      });
      api.post('/collector/traps', {
        config: { permission: 'public' },
        bodyLimit: 4 * 1024 * 1024,
        schema: { body: { type: 'object', additionalProperties: false, required: ['traps'], properties: { traps: { type: 'array', maxItems: 500, items: { type: 'object', required: ['source', 'pdu'], properties: {
          source: { type: 'string', maxLength: 64 }, received_at: { type: 'string', maxLength: 40 }, pdu: { type: 'object', required: ['type'], properties: { varbinds: { type: 'array', maxItems: 50 } } } } } } } } },
      }, async (req) => {
        const c = await collectorOf(db, req);
        let h = handlers.get(c.id);
        if (!h) { h = trapHandler(db, ctx.log, c.tenant_id); handlers.set(c.id, h); }
        const traps = (req.body as { traps: ForwardedTrap[] }).traps;
        for (const t of traps) await h.handle({ pdu: t.pdu, rinfo: { address: t.source, port: 0 } } as Notification);
        await db.tenant(c.tenant_id, (tx) => sql`UPDATE ops.collector SET status = 'connected', last_seen_at = now() WHERE id = ${c.id}`.execute(tx));
        return { accepted: traps.length };
      });

      // ---- Administration ----
      api.get('/collectors', { config: { permission: 'platform:status' } }, async (req) => {
        const p = principalOf(req);
        return db.tenant(p.tenantId, async (tx) => ({ data: (await sql`${VIEW} ORDER BY name`.execute(tx)).rows }));
      });
      api.post('/collectors', {
        config: { permission: 'collector:manage' },
        schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, site_id: { ...UUID, type: ['string', 'null'] } } } },
      }, async (req, reply) => {
        const p = principalOf(req);
        assertTenantWide(p, 'collector:manage');
        const b = req.body as { name: string; site_id?: string | null };
        const r = await db.tenant(p.tenantId, async (tx) => {
          const id = (await sql<{ id: string }>`INSERT INTO ops.collector (tenant_id, name, site_id) VALUES (${p.tenantId}, ${b.name}, ${b.site_id ?? null}) RETURNING id`.execute(tx)).rows[0]!.id;
          const t = newToken(id);
          await sql`UPDATE ops.collector SET enrollment_token_hash = ${t.hash} WHERE id = ${id}`.execute(tx);
          await auditInTx(req, tx, { action: 'collector.create', targetType: 'collector', targetId: id, metadata: { name: b.name } });
          return { ...((await sql`${VIEW} WHERE id = ${id}`.execute(tx)).rows[0] as object), token: t.token };
        });
        return reply.code(201).send(r);
      });
      api.post('/collectors/:id/rotate-token', { config: { permission: 'collector:manage' }, schema: { params: idParams() } }, async (req) => {
        const p = principalOf(req);
        assertTenantWide(p, 'collector:manage');
        return db.tenant(p.tenantId, async (tx) => {
          const id = (req.params as { id: string }).id;
          const t = newToken(id);
          const n = (await sql`UPDATE ops.collector SET enrollment_token_hash = ${t.hash}, status = CASE WHEN status = 'revoked' THEN 'pending_enrollment' ELSE status END, revoked_at = NULL WHERE id = ${id} RETURNING id`.execute(tx)).rows.length;
          if (!n) throw new Problem('not_found', 'No such collector.');
          await auditInTx(req, tx, { action: 'collector.rotate_token', targetType: 'collector', targetId: id });
          return { token: t.token };
        });
      });
      api.delete('/collectors/:id', { config: { permission: 'collector:manage' }, schema: { params: idParams() } }, async (req, reply) => {
        const p = principalOf(req);
        assertTenantWide(p, 'collector:manage');
        await db.tenant(p.tenantId, async (tx) => {
          const id = (req.params as { id: string }).id;
          const n = (await sql`UPDATE ops.collector SET status = 'revoked', revoked_at = now(), enrollment_token_hash = NULL WHERE id = ${id} RETURNING id`.execute(tx)).rows.length;
          if (!n) throw new Problem('not_found', 'No such collector.');
          await auditInTx(req, tx, { action: 'collector.revoke', targetType: 'collector', targetId: id });
        });
        handlers.delete((req.params as { id: string }).id);
        return reply.code(204).send();
      });
    });
    ctx.periodic('collector.status', 60_000, async () => {
      await db.system((tx) => sql`UPDATE ops.collector SET status = 'disconnected' WHERE status = 'connected' AND last_seen_at < now() - interval '3 minutes'`.execute(tx));
    });
  },
};
