/**
 * RFC 9457 Problem Details with stable codes (D26, P4 §6). Handlers throw
 * `Problem`; everything else is mapped here, so no stack trace, SQL text or
 * secret ever reaches a client.
 */
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isUnavailableError } from './db.ts';

export interface FieldError { readonly path: string; readonly code: string; readonly message: string }

/** Catalogue (P4 §6.1, plus the platform codes marked +). Title is the default text. */
export const PROBLEMS = {
  validation_failed: [400, 'Request validation failed'],
  malformed_request: [400, 'Malformed request'], // +
  invalid_cursor: [400, 'Invalid or expired cursor'],
  unauthenticated: [401, 'Authentication required'],
  token_expired: [401, 'Access token expired'],
  mfa_required: [401, 'Multi-factor authentication required'],
  permission_denied: [403, 'Permission denied'],
  not_found: [404, 'Not found'],
  method_not_allowed: [405, 'Method not allowed'], // +
  conflict: [409, 'Conflict'],
  duplicate_identifier: [409, 'Identifier already in use'],
  onu_busy: [409, 'Another job is in progress for this ONU'],
  olt_unreachable: [409, 'OLT is unreachable'],
  idempotency_in_progress: [409, 'A request with this Idempotency-Key is still in progress'],
  job_not_cancellable: [409, 'Job already finished'],
  version_mismatch: [412, 'Resource was changed by someone else'],
  payload_too_large: [413, 'Request body too large'], // +
  unsupported_media_type: [415, 'Unsupported media type'], // +
  capability_not_supported: [422, 'Operation not supported by this device'],
  template_incompatible: [422, 'Template does not fit this ONU'],
  resource_exhausted: [422, 'No free resource available'],
  idempotency_key_reused: [422, 'Idempotency-Key reused with a different request'],
  quota_exceeded: [422, 'Tenant quota reached'],
  grant_exceeds_own: [422, 'You cannot grant permissions you do not hold'], // + (module 2)
  setup_completed: [409, 'Setup was already completed'], // + (module 2)
  rate_limited: [429, 'Too many requests'],
  device_rate_limited: [429, 'Device read budget exhausted'],
  internal_error: [500, 'Internal error'], // +
  device_error: [502, 'The device rejected the command'],
  unavailable: [503, 'Service temporarily unavailable'],
  device_timeout: [504, 'The device did not respond in time'],
} as const satisfies Record<string, readonly [number, string]>;
export type ProblemCode = keyof typeof PROBLEMS;

export class Problem extends Error {
  readonly status: number;
  readonly code: ProblemCode;
  readonly title: string;
  readonly detail: string | undefined;
  readonly extra: Readonly<Record<string, unknown>>;
  constructor(code: ProblemCode, detail?: string, extra: Record<string, unknown> = {}) {
    super(detail ?? PROBLEMS[code][1]);
    this.name = 'Problem';
    this.code = code;
    this.status = PROBLEMS[code][0];
    this.title = PROBLEMS[code][1];
    this.detail = detail;
    this.extra = extra;
  }
  toJSON(instance?: string, requestId?: string): Record<string, unknown> {
    return {
      type: `urn:fibercore:problem:${this.code}`,
      title: this.title,
      status: this.status,
      code: this.code,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(instance ? { instance } : {}),
      ...(requestId ? { request_id: requestId } : {}),
      ...this.extra,
    };
  }
}

/** Convert any thrown value into a Problem (pure; exported for tests). */
export function toProblem(err: unknown): Problem {
  if (err instanceof Problem) return err;
  const e = err as FastifyError & { validation?: { instancePath?: string; keyword?: string; message?: string; params?: Record<string, unknown> }[] };
  if (e?.validation) {
    const errors: FieldError[] = e.validation.map((v) => {
      const missing = v.keyword === 'required' && typeof v.params?.missingProperty === 'string' ? `/${v.params.missingProperty}` : '';
      const extra = v.keyword === 'additionalProperties' && typeof v.params?.additionalProperty === 'string' ? `/${v.params.additionalProperty}` : '';
      return { path: `${v.instancePath ?? ''}${missing}${extra}`, code: v.keyword ?? 'invalid', message: v.message ?? 'invalid' };
    });
    return new Problem('validation_failed', `${errors.length} field${errors.length === 1 ? '' : 's'} failed validation (${(e as { validationContext?: string }).validationContext ?? 'body'}).`, { errors });
  }
  if (isUnavailableError(err)) return new Problem('unavailable', 'The database is not reachable. Try again shortly.');
  // Constraint violations that reach here (FC-P8-008): duplicates, objects still in use, and the ODN triggers' own messages.
  const pg = err as { code?: string; constraint?: string; message?: string; detail?: string };
  if (pg?.code === '23505') return new Problem('duplicate_identifier', 'An object with this identifier already exists.', pg.constraint ? { constraint: pg.constraint } : undefined);
  if (pg?.code === '23503') return new Problem('conflict', 'The object is still referenced by other objects, or refers to one that does not exist.', pg.constraint ? { constraint: pg.constraint } : undefined);
  if (pg?.code === '23514') return pg.constraint ? new Problem('validation_failed', `A value is outside what is allowed (${pg.constraint}).`, { constraint: pg.constraint }) : new Problem('conflict', pg.message ?? 'Not allowed.');
  switch (e?.code) {
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return new Problem('malformed_request', 'The request body is not valid JSON.');
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return new Problem('payload_too_large');
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return new Problem('unsupported_media_type', 'Send JSON with Content-Type: application/json.');
  }
  if (typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
    const byStatus: Partial<Record<number, ProblemCode>> = { 400: 'malformed_request', 401: 'unauthenticated', 403: 'permission_denied', 404: 'not_found', 405: 'method_not_allowed', 409: 'conflict', 413: 'payload_too_large', 415: 'unsupported_media_type', 429: 'rate_limited' };
    return new Problem(byStatus[e.statusCode] ?? 'malformed_request');
  }
  return new Problem('internal_error');
}

export function sendProblem(req: FastifyRequest, reply: FastifyReply, p: Problem) {
  return reply.code(p.status).type('application/problem+json').send(p.toJSON(req.url.split('?')[0], String(req.id)));
}

export function installErrorHandling(app: FastifyInstance) {
  app.setErrorHandler((err, req, reply) => {
    const p = toProblem(err);
    if (p.status >= 500) req.log.error({ err }, 'request failed');
    else if (!(err instanceof Problem)) req.log.info({ code: p.code, err: (err as Error).message }, 'request rejected');
    return sendProblem(req, reply, p);
  });
  app.setNotFoundHandler((req, reply) => sendProblem(req, reply, new Problem('not_found', `No route for ${req.method} ${req.url.split('?')[0]}.`)));
}
