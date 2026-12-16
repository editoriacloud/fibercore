/**
 * Every state-changing API request leaves an audit entry (P4 §11, FR-AUD-001),
 * including refused ones (403) and failures. Handlers enrich the entry
 * through `req.audit` (field changes, target, a better action name); a
 * route can opt out with `config.audit: false` when its service records the
 * event itself (sign-in, MFA, refresh: FR-AUD-006).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database, Tx } from '../../platform/db.ts';
import { recordAudit, type ActorType, type AuditInput } from './service.ts';

export interface AuditNote {
  action?: string;
  targetType?: string;
  targetId?: string | null;
  changes?: Record<string, [unknown, unknown]> | null;
  metadata?: Record<string, unknown>;
  /** For requests made before a principal exists (first-run setup). */
  tenantId?: string;
  actor?: { type: ActorType; id: string | null };
}

declare module 'fastify' {
  interface FastifyContextConfig { audit?: string | false }
  interface FastifyRequest { audit: AuditNote | null }
}

/** Annotate the current request's audit entry. */
export function note(req: FastifyRequest, n: AuditNote) { req.audit = { ...(req.audit ?? {}), ...n, metadata: { ...(req.audit?.metadata ?? {}), ...(n.metadata ?? {}) } }; }

const singular = (s: string) => s.replace(/-/g, '_').replace(/(?<!s)s$/, '');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "POST /users" → user.create, "PUT /users/:id/roles" → user.roles.set, "POST /users/:id/reset-password" → user.reset_password. */
export function deriveAction(method: string, url: string): { action: string; targetType: string } {
  const segs = url.replace(/^\/api\/v1\//, '').split('/').filter(Boolean);
  const statics = segs.filter((s) => !s.startsWith(':')).map((s) => s.replace(/-/g, '_'));
  const resource = singular(segs[0] ?? 'unknown');
  const name = [resource, ...statics.slice(1)].join('.');
  const suffix = method === 'PATCH' ? '.update' : method === 'PUT' ? '.set' : method === 'DELETE' ? '.delete' : statics.length === 1 && method === 'POST' ? '.create' : '';
  return { action: name + suffix, targetType: resource };
}

type P = { type: ActorType; id: string; tenantId: string } | null | undefined;
const principalOfReq = (req: FastifyRequest) => (req as FastifyRequest & { principal?: P }).principal;

function buildEntry(req: FastifyRequest, status: number, payload: unknown): AuditInput | null {
  const url = req.routeOptions.url ?? '';
  const cfg = req.routeOptions.config as { audit?: string | false } | undefined;
  const n = req.audit ?? {};
  const p = principalOfReq(req);
  const tenantId = n.tenantId ?? p?.tenantId;
  if (!tenantId) return null; // nobody identified (401 before sign-in): nothing to attribute
  const d = deriveAction(req.method, url);
  let targetId = n.targetId ?? (req.params as { id?: string } | undefined)?.id ?? null;
  const meta: Record<string, unknown> = { ...(n.metadata ?? {}) };
  if (status >= 400 || (!targetId && status === 201)) {
    try {
      const body = JSON.parse(typeof payload === 'string' ? payload : Buffer.isBuffer(payload) ? payload.toString() : '{}') as { id?: string; code?: string };
      if (status >= 400) Object.assign(meta, { status, code: body.code });
      else if (typeof body.id === 'string') targetId = body.id;
    } catch { if (status >= 400) meta.status = status; }
  }
  return {
    tenantId,
    actor: n.actor ?? (p ? { type: p.type, id: p.id } : { type: 'system', id: null }),
    action: n.action ?? (typeof cfg?.audit === 'string' ? cfg.audit : d.action),
    outcome: status < 400 ? 'success' : status === 401 || status === 403 ? 'denied' : 'failure',
    targetType: n.targetType ?? d.targetType,
    targetId: targetId && UUID_RE.test(targetId) ? targetId : null,
    changes: status < 400 ? n.changes ?? null : null,
    metadata: Object.keys(meta).length ? meta : null,
    ip: req.ip ?? null,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    requestId: String(req.id),
  };
}

/**
 * Record this request's successful outcome inside the handler's own
 * transaction (D64): the entry commits or rolls back with the change. The
 * hook then skips the request, unless it ends in an error.
 */
export async function auditInTx(req: FastifyRequest, tx: Tx, n: AuditNote = {}): Promise<void> {
  note(req, n);
  const e = buildEntry(req, 200, null);
  if (!e) return;
  await recordAudit(tx, e);
  (req.audit as AuditNote & { recorded?: boolean }).recorded = true;
}

export function installAuditHook(app: FastifyInstance, db: Database, onError: (e: Error) => void) {
  app.decorateRequest('audit', null);
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return payload;
    if (!req.routeOptions.url?.startsWith('/api/v1/')) return payload;
    if ((req.routeOptions.config as { audit?: string | false } | undefined)?.audit === false) return payload;
    const status = reply.statusCode;
    if ((req.audit as { recorded?: boolean } | null)?.recorded && status < 400) return payload;
    const entry = buildEntry(req, status, payload);
    if (!entry) return payload;
    try { await db.tenant(entry.tenantId, (tx) => recordAudit(tx, entry)); } catch (e) { onError(e as Error); }
    return payload;
  });
}
