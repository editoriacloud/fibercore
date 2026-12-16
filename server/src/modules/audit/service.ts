/**
 * The audit trail (FR-AUD-001…006). Other modules record entries through
 * recordAudit(), inside the same transaction as the change they describe,
 * so a change is never saved without its entry. Rows are written unsealed;
 * the sealer (index.ts) chains them per tenant (220_audit.sql).
 */
import { sql } from 'kysely';
import type { Tx } from '../../platform/db.ts';

export type ActorType = 'user' | 'api_key' | 'oauth_client' | 'collector' | 'system';
export type Outcome = 'success' | 'failure' | 'denied';

export interface AuditInput {
  readonly tenantId: string;
  readonly actor: { readonly type: ActorType; readonly id: string | null; readonly label?: string | null };
  readonly action: string;
  readonly outcome?: Outcome;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  readonly changes?: Record<string, [unknown, unknown]> | null;
  readonly metadata?: Record<string, unknown> | null;
  readonly ip?: string | null;
  readonly userAgent?: string | null;
  readonly requestId?: string | null;
}

/** Keys whose values never reach the audit log or device-command log. */
const SECRET_KEY = /pass(word|phrase)?|secret|token|private|credential|community|api_?key|otp|recovery|cookie|authorization|pin$/i;
const REDACTED = '[redacted]';

export function redact(v: unknown, depth = 0): unknown {
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SECRET_KEY.test(k) ? REDACTED : redact(x, depth + 1)]));
}

/** Field-level changes {field: [before, after]} for the given fields (all shared keys by default). */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>, fields?: readonly string[]): Record<string, [unknown, unknown]> | null {
  const keys = fields ?? [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !['updated_at', 'version'].includes(k));
  const out: Record<string, [unknown, unknown]> = {};
  for (const k of keys) {
    const a = before[k] instanceof Date ? (before[k] as Date).toISOString() : before[k];
    const b = after[k] instanceof Date ? (after[k] as Date).toISOString() : after[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = SECRET_KEY.test(k) ? [REDACTED, REDACTED] : [redact(a ?? null), redact(b ?? null)];
  }
  return Object.keys(out).length ? out : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Append one entry. The actor's label (email or key name) is captured now, so it survives deletion. */
export async function recordAudit(tx: Tx, e: AuditInput): Promise<void> {
  const actorId = e.actor.id && UUID_RE.test(e.actor.id) ? e.actor.id : null;
  const label = e.actor.label ?? null;
  await sql`INSERT INTO audit.entry (tenant_id, actor_type, actor_id, actor_label, action, outcome, target_type, target_id, changes, metadata, ip, user_agent, request_id)
    VALUES (${e.tenantId}, ${e.actor.type}, ${actorId},
            coalesce(${label}::text, (SELECT email FROM iam.user WHERE id = ${actorId}::uuid), (SELECT name FROM iam.api_key WHERE id = ${actorId}::uuid)),
            ${e.action.slice(0, 100)}, ${e.outcome ?? 'success'}, ${e.targetType ?? null}, ${e.targetId && UUID_RE.test(e.targetId) ? e.targetId : null},
            ${e.changes ? JSON.stringify(redact(e.changes)) : null}::jsonb, ${e.metadata ? JSON.stringify(redact(e.metadata)) : null}::jsonb,
            ${e.ip ?? null}::inet, ${e.userAgent?.slice(0, 500) ?? null}, ${e.requestId?.slice(0, 128) ?? null})`.execute(tx);
}

export interface DeviceCommandInput {
  readonly tenantId: string; readonly oltId: string; readonly jobId?: string | null; readonly jobStepId?: string | null;
  readonly transport: 'ssh' | 'telnet' | 'snmp' | 'netconf' | 'http'; readonly operation: string;
  /** Already rendered with secrets replaced (the driver SDK's cmd template marks them); redactSecrets() is a second net. */
  readonly command: string; readonly response?: string | null;
  readonly status: 'ok' | 'error' | 'timeout'; readonly durationMs?: number | null; readonly collectorId?: string | null;
}

/** Mask anything after common secret keywords, in CLI and SNMP text alike. */
export const redactSecrets = (s: string) => s.replace(/\b(password|passwd|secret|community|key|cipher|simple|md5|sha)(\s+|=|:)(\S+)/gi, (_m, k: string, sep: string) => `${k}${sep}${REDACTED}`);

const EXCERPT = 4096;
/** FR-AUD-002: every command sent to a device. Called by the driver runtime (module 5). */
export async function recordDeviceCommand(tx: Tx, c: DeviceCommandInput): Promise<void> {
  await sql`INSERT INTO audit.device_command (tenant_id, olt_id, job_id, job_step_id, transport, operation, command_redacted, response_excerpt, status, duration_ms, collector_id)
    VALUES (${c.tenantId}, ${c.oltId}, ${c.jobId ?? null}, ${c.jobStepId ?? null}, ${c.transport}, ${c.operation}, ${redactSecrets(c.command).slice(0, EXCERPT)},
            ${c.response == null ? null : redactSecrets(c.response).slice(0, EXCERPT)}, ${c.status}, ${c.durationMs ?? null}, ${c.collectorId ?? null})`.execute(tx);
}
