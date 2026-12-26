/**
 * Module 8e: remote collectors (FC-P8-008). Registration and tokens, the
 * endpoints collectors call (heartbeat, forwarded traps, relayed device
 * calls, FC-P10-009), status tracking. Collectors enroll their keys once
 * and sign every request (FC-P10-012, identity.ts). The agent itself
 * (FC_ROLE=collector) is in agent.ts; the worker side of relayed calls is in
 * relay.ts.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import type { FcModule } from '../../platform/modules.ts';
import { auditInTx } from '../audit/hook.ts';
import { recordAudit } from '../audit/service.ts';
import { keyFingerprint, publicKeyOf, verifyWith } from '../../platform/crypto.ts';
import { principalOf } from '../iam/guard.ts';
import { idParams, UUID } from '../iam/http.ts';
import { assertTenantWide } from '../inventory/scope.ts';
import { trapHandler, type Notification } from '../faults/traps.ts';
import type { ForwardedTrap } from './agent.ts';
import { useRemoteLinks } from '../drivers/runtime.ts';
import { CollectorRelay } from './relay.ts';
import { CALL_CHANNEL, RESULT_CHANNEL, type WireCall } from './wire.ts';
import { fingerprintOf, MAX_SKEW_MS, newCollectorKeys, parseSignature, SIGNATURE_HEADER, signingString, type CollectorOp } from './identity.ts';

export { startCollectorAgent } from './agent.ts';

const hash = (s: string) => createHash('sha256').update(s).digest();
const newToken = (id: string) => { const secret = randomBytes(32).toString('base64url'); return { token: `fcc_${id}.${secret}`, hash: hash(secret) }; };
const VIEW = sql`SELECT id, name, site_id, CASE WHEN status = 'connected' AND last_seen_at < now() - interval '3 minutes' THEN 'disconnected' ELSE status END AS status,
  software_version, hostname, host(last_ip) AS last_ip, last_seen_at, capabilities, stats, created_at, revoked_at,
  key_fingerprint, enrolled_at, key_rejected_at, key_rejected_fingerprint FROM ops.collector`;
/** A different key trying to enroll is audited at most this often per collector (it retries). */
const REJECT_AUDIT_EVERY = '10 minutes';

type TokenHolder = { id: string; tenant_id: string; status: string; signing_key: string | null };
/** Raw request bytes, kept by the collector routes' JSON parser for the signature. */
type WithRaw = FastifyRequest & { rawBody?: Buffer };

/** The token step: `Authorization: Bearer fcc_<id>.<secret>`, a known collector, not revoked. */
async function tokenHolder(db: Database, req: FastifyRequest): Promise<TokenHolder> {
  const m = /^Bearer fcc_([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,})$/.exec(String(req.headers.authorization ?? ''));
  if (!m) throw new Problem('unauthenticated', 'Send the collector token as a bearer token.');
  const c = await db.system(async (tx) => (await sql<TokenHolder & { enrollment_token_hash: Buffer | null }>`SELECT id, tenant_id, status, enrollment_token_hash, signing_key FROM ops.collector WHERE id = ${m[1]}`.execute(tx)).rows[0]);
  const want = c?.enrollment_token_hash;
  if (!c || !want || c.status === 'revoked' || !timingSafeEqual(want, hash(m[2]!))) throw new Problem('unauthenticated', 'Unknown or revoked collector token.');
  return { id: c.id, tenant_id: c.tenant_id, status: c.status, signing_key: c.signing_key };
}

export const collectorModule: FcModule = {
  name: 'collector',
  commands: {
    'collector-keygen': {
      help: 'collector-keygen: print a new collector key (JSON) for FC_COLLECTOR_KEY or FC_COLLECTOR_KEY_FILE, e.g. a Kubernetes Secret; its fingerprint goes to stderr.',
      noDatabase: true,
      async run() {
        const k = newCollectorKeys();
        process.stdout.write(JSON.stringify(k) + '\n');
        process.stderr.write(`collector key fingerprint: ${fingerprintOf(k)}\n`);
        return 0;
      },
    },
  },
  register(ctx) {
    const db = ctx.db;
    const handlers = new Map<string, ReturnType<typeof trapHandler>>();

    // ---- Signed requests (FC-P10-012) ----
    const auth = { failures: 0 };
    /** Signatures seen in the skew window: a captured request cannot be sent again to this process. */
    const seen = new Map<string, number>();
    const refuse = (reason: string, detail: string, extra: Record<string, unknown> = {}): never => {
      auth.failures++;
      throw new Problem('unauthenticated', detail, { reason, ...extra });
    };
    /** Check the FC-Signature header against `key` (the pinned one, or the one being enrolled). */
    const checkSignature = (req: WithRaw, collectorId: string, op: CollectorOp, key: string) => {
      const sig = parseSignature(req.headers[SIGNATURE_HEADER]);
      if (!sig) return refuse('no_signature', 'Collector requests must be signed (FC-Signature header). Upgrade the collector to this FiberCore version.');
      const now = Date.now();
      if (Math.abs(now - sig.t) > MAX_SKEW_MS) return refuse('clock_skew', `The collector's clock is ${Math.round((sig.t - now) / 1000)} s off the server's; keep it in sync (NTP).`, { server_time: new Date(now).toISOString() });
      if (!verifyWith(key, signingString(collectorId, op, sig.t, req.rawBody ?? Buffer.alloc(0)), sig.s)) return refuse('bad_signature', 'The request signature does not match this collector\'s enrolled key.');
      if (seen.has(sig.s)) return refuse('replayed', 'This signed request was already received.');
      if (seen.size >= 100_000) for (const [k, exp] of seen) if (exp < now || seen.size >= 100_000) seen.delete(k);
      seen.set(sig.s, sig.t + MAX_SKEW_MS);
    };
    /** A collector request: its token, then a signature by the key it enrolled. */
    const collectorOf = async (req: FastifyRequest, op: CollectorOp) => {
      const c = await tokenHolder(db, req);
      if (!c.signing_key) return refuse('not_enrolled', 'This collector has not enrolled its key. It does so when it starts: restart it with this token.');
      checkSignature(req as WithRaw, c.id, op, c.signing_key);
      return c;
    };

    // ---- Relayed device calls (FC-P10-009) ----
    const relay = new CollectorRelay(db, ctx.log);
    useRemoteLinks(relay.openLink);
    ctx.listen(RESULT_CHANNEL, (id) => relay.resultReady(id), () => relay.resync());
    // Long polls waiting for calls, by collector.
    const pollers = new Map<string, Set<() => void>>();
    const wakePollers = (collectorId: string) => { for (const w of [...(pollers.get(collectorId) ?? [])]) w(); };
    ctx.listen(CALL_CHANNEL, wakePollers, () => { for (const id of [...pollers.keys()]) wakePollers(id); });
    let closing = false;
    const served = { calls: 0, results: 0 };
    ctx.metrics(() => [
      '# TYPE fc_collector_relay_calls_total counter', `fc_collector_relay_calls_total ${relay.stats.calls}`,
      '# TYPE fc_collector_relay_failures_total counter', `fc_collector_relay_failures_total ${relay.stats.failed}`,
      '# TYPE fc_collector_relay_timeouts_total counter', `fc_collector_relay_timeouts_total ${relay.stats.timeouts}`,
      '# TYPE fc_collector_relay_sessions_total counter', `fc_collector_relay_sessions_total ${relay.stats.sessions}`,
      '# TYPE fc_collector_calls_served_total counter', `fc_collector_calls_served_total ${served.calls}`,
      '# TYPE fc_collector_auth_failures_total counter', `fc_collector_auth_failures_total ${auth.failures}`,
      '# TYPE fc_collector_long_polls gauge', `fc_collector_long_polls ${[...pollers.values()].reduce((n, s) => n + s.size, 0)}`,
    ]);

    ctx.routes((api: FastifyInstance) => {
      // This module's routes keep the raw JSON bytes: the signature covers them exactly.
      const json = api.getDefaultJsonParser('error', 'error');
      api.removeContentTypeParser('application/json');
      api.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
        (req as WithRaw).rawBody = body as Buffer;
        json(req, (body as Buffer).toString('utf8'), done);
      });

      // ---- Called by collectors ----
      const KEY = { type: 'string', pattern: '^[A-Za-z0-9+/]{40,200}={0,2}$' };
      api.post('/collector/enroll', {
        config: { permission: 'public' },
        schema: { body: { type: 'object', additionalProperties: false, required: ['signing_key', 'public_key'], properties: {
          signing_key: KEY, public_key: KEY, version: { type: 'string', maxLength: 50 }, hostname: { type: 'string', maxLength: 255 }, capabilities: { type: 'object', maxProperties: 30 } } } },
      }, async (req) => {
        const c = await tokenHolder(db, req);
        const b = req.body as { signing_key: string; public_key: string; version?: string; hostname?: string; capabilities?: object };
        if (!publicKeyOf(b.signing_key, 'ed25519') || !publicKeyOf(b.public_key, 'x25519')) throw new Problem('validation_failed', 'signing_key must be an Ed25519 key and public_key an X25519 key, both base64 SPKI DER.');
        // Proof of possession: the request is signed by the key being enrolled.
        checkSignature(req as WithRaw, c.id, 'enroll', b.signing_key);
        const fingerprint = keyFingerprint(b.signing_key);
        const meta = { ip: req.ip ?? null, userAgent: String(req.headers['user-agent'] ?? '') || null, requestId: String(req.id) };
        const outcome = await db.tenant(c.tenant_id, async (tx) => {
          const cur = (await sql<{ name: string; signing_key: string | null; public_key: string | null; key_fingerprint: string | null; audit_reject: boolean }>`
            SELECT name, signing_key, public_key, key_fingerprint, (key_rejected_at IS NULL OR key_rejected_at < now() - ${REJECT_AUDIT_EVERY}::interval) AS audit_reject
            FROM ops.collector WHERE id = ${c.id} FOR UPDATE`.execute(tx)).rows[0]!;
          const actor = { type: 'collector' as const, id: c.id, label: cur.name };
          if (!cur.signing_key) {
            await sql`UPDATE ops.collector SET signing_key = ${b.signing_key}, key_fingerprint = ${fingerprint}, public_key = ${b.public_key}, enrolled_at = now(),
              key_rejected_at = NULL, key_rejected_fingerprint = NULL, status = 'connected', last_seen_at = now(), last_ip = ${meta.ip}::inet,
              software_version = ${b.version ?? null}, hostname = ${b.hostname ?? null},
              -- With the key, so the relay never sees an enrolled collector without its capabilities.
              capabilities = ${JSON.stringify(b.capabilities ?? {})} WHERE id = ${c.id}`.execute(tx);
            await recordAudit(tx, { tenantId: c.tenant_id, actor, action: 'collector.enroll', outcome: 'success', targetType: 'collector', targetId: c.id, metadata: { fingerprint, hostname: b.hostname ?? null }, ...meta });
            return 'enrolled';
          }
          if (cur.signing_key === b.signing_key && cur.public_key === b.public_key) return 'same';
          // Someone holding the token, with another key: refused, shown on the Collectors page, audited.
          await sql`UPDATE ops.collector SET key_rejected_at = now(), key_rejected_fingerprint = ${fingerprint} WHERE id = ${c.id}`.execute(tx);
          if (cur.audit_reject) await recordAudit(tx, { tenantId: c.tenant_id, actor, action: 'collector.enroll', outcome: 'denied', targetType: 'collector', targetId: c.id,
            metadata: { reason: 'another_key', fingerprint, enrolled_fingerprint: cur.key_fingerprint, hostname: b.hostname ?? null }, ...meta });
          return 'rejected';
        });
        if (outcome === 'rejected') {
          auth.failures++;
          throw new Problem('conflict', 'This collector is enrolled with another key. If it moved to a new machine, issue a new token in Administration → Collectors; the next collector to start with it enrolls its key.', { reason: 'another_key', fingerprint });
        }
        return { enrolled: true, fingerprint, server_time: new Date().toISOString() };
      });
      api.post('/collector/heartbeat', {
        config: { permission: 'public' },
        schema: { body: { type: 'object', additionalProperties: false, properties: { version: { type: 'string', maxLength: 50 }, hostname: { type: 'string', maxLength: 255 }, stats: { type: 'object', maxProperties: 30 }, capabilities: { type: 'object', maxProperties: 30 } } } },
      }, async (req) => {
        const c = await collectorOf(req, 'heartbeat');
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
        const c = await collectorOf(req, 'traps');
        let h = handlers.get(c.id);
        if (!h) { h = trapHandler(db, ctx.log, c.tenant_id); handlers.set(c.id, h); }
        const traps = (req.body as { traps: ForwardedTrap[] }).traps;
        for (const t of traps) await h.handle({ pdu: t.pdu, rinfo: { address: t.source, port: 0 } } as Notification);
        await db.tenant(c.tenant_id, (tx) => sql`UPDATE ops.collector SET status = 'connected', last_seen_at = now() WHERE id = ${c.id}`.execute(tx));
        return { accepted: traps.length };
      });

      // Long poll: up to `max` queued calls, waiting up to `wait_ms` for the first.
      api.addHook('preClose', (done) => { closing = true; for (const id of [...pollers.keys()]) wakePollers(id); done(); });
      api.post('/collector/calls/next', {
        config: { permission: 'public' },
        schema: { body: { type: 'object', additionalProperties: false, properties: { max: { type: 'integer', minimum: 1, maximum: 100 }, wait_ms: { type: 'integer', minimum: 0, maximum: 25_000 } } } },
      }, async (req, reply) => {
        const c = await collectorOf(req, 'calls/next');
        const b = (req.body ?? {}) as { max?: number; wait_ms?: number };
        const until = Date.now() + (b.wait_ms ?? 20_000);
        // A collector that went away (restarted, network cut) must not be handed calls it will never see.
        const gone = () => reply.raw.destroyed || req.raw.socket.destroyed;
        const onGone = () => wakePollers(c.id);
        reply.raw.once('close', onGone);
        for (;;) {
          if (gone() || closing) return { calls: [] };
          const calls = await db.tenant(c.tenant_id, async (tx) => (await sql<WireCall>`
            UPDATE ops.collector_call SET status = 'sent', sent_at = now() WHERE id IN (
              SELECT id FROM ops.collector_call WHERE collector_id = ${c.id} AND status = 'queued' AND deadline_at > now() ORDER BY id LIMIT ${b.max ?? 20} FOR UPDATE SKIP LOCKED)
            RETURNING id::text, session::text, op, args`.execute(tx)).rows);
          if (calls.length) {
            served.calls += calls.length;
            return { calls: calls.sort((x, y) => Number(BigInt(x.id) - BigInt(y.id))) };
          }
          if (Date.now() >= until) return { calls: [] };
          await new Promise<void>((resolve) => {
            let set = pollers.get(c.id);
            if (!set) { set = new Set(); pollers.set(c.id, set); }
            const wake = () => { clearTimeout(timer); set!.delete(wake); if (!set!.size) pollers.delete(c.id); resolve(); };
            const timer = setTimeout(wake, Math.min(5_000, Math.max(0, until - Date.now())));
            set.add(wake);
          });
        }
      });
      api.post('/collector/calls/results', {
        config: { permission: 'public' },
        bodyLimit: 16 * 1024 * 1024,
        schema: { body: { type: 'object', additionalProperties: false, required: ['results'], properties: { results: { type: 'array', minItems: 1, maxItems: 100, items: {
          type: 'object', additionalProperties: false, required: ['id', 'ok'], properties: {
            id: { type: 'string', pattern: '^[0-9]{1,19}$' }, ok: { type: 'boolean' }, result: {},
            error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', maxLength: 50 }, message: { type: 'string', maxLength: 4000 }, detail: { type: 'object' } } } } } } } } },
      }, async (req) => {
        const c = await collectorOf(req, 'calls/results');
        const results = (req.body as { results: { id: string; ok: boolean; result?: unknown; error?: unknown }[] }).results;
        const accepted = await db.tenant(c.tenant_id, async (tx) => {
          let n = 0;
          for (const r of results) {
            // Only a call this collector was given and that is still waiting; args (sealed credentials) go now.
            const hit = (await sql`UPDATE ops.collector_call SET status = ${r.ok ? 'done' : 'failed'}, result = ${r.ok ? JSON.stringify(r.result ?? {}) : null},
                error = ${r.ok ? null : JSON.stringify(r.error ?? { code: 'device_unreachable', message: 'failed' })}, args = '{}', finished_at = now()
              WHERE id = ${r.id} AND collector_id = ${c.id} AND status = 'sent' RETURNING id`.execute(tx)).rows.length;
            if (hit) { n++; await sql`SELECT pg_notify(${RESULT_CHANNEL}, ${r.id})`.execute(tx); }
          }
          return n;
        });
        served.results += accepted;
        return { accepted };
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
          // The keys go with the old token: the next collector to start with the new token enrolls its own (a rebuilt host, FC-P10-012).
          const n = (await sql`UPDATE ops.collector SET enrollment_token_hash = ${t.hash}, status = 'pending_enrollment', revoked_at = NULL,
            signing_key = NULL, key_fingerprint = NULL, public_key = NULL, enrolled_at = NULL, key_rejected_at = NULL, key_rejected_fingerprint = NULL WHERE id = ${id} RETURNING id`.execute(tx)).rows.length;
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
      await db.system(async (tx) => {
        await sql`UPDATE ops.collector SET status = 'disconnected' WHERE status = 'connected' AND last_seen_at < now() - interval '3 minutes'`.execute(tx);
        // Calls nobody will read: past their deadline (the worker gave up or died), and answered session closes.
        await sql`DELETE FROM ops.collector_call WHERE deadline_at < now() - interval '1 minute' OR (op = 'close' AND status IN ('done', 'failed'))`.execute(tx);
      });
    });
  },
};
