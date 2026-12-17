/**
 * OLT configuration backups (FR-CFG-001…004): the driver's ConfigFacet reads
 * the running configuration; the core normalises it (line endings, trailing
 * blanks, the driver's volatile lines), stores it once per distinct content
 * (gzip, content-addressed by SHA-256), and records a snapshot with change
 * detection and a diff summary against the previous one.
 */
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, type JobContext } from '../../platform/jobs.ts';
import { emit } from '../../platform/outbox.ts';
import { connect, connectionError } from '../drivers/runtime.ts';
import { driverProblem, oltTarget, setReachability, type ServiceDeps } from '../drivers/service.ts';
import { DriverError } from '../drivers/sdk.ts';
import { unifiedDiff } from './diff.ts';

export type Trigger = 'scheduled' | 'manual' | 'pre_change' | 'post_change' | 'restore';

export function normalize(text: string, volatile: readonly string[] = []): string {
  const res = volatile.map((p) => { try { return new RegExp(p); } catch { return null; } }).filter((r): r is RegExp => r !== null);
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => !res.some((r) => r.test(l)));
  while (lines.length && lines.at(-1) === '') lines.pop();
  while (lines.length && lines[0] === '') lines.shift();
  return lines.join('\n') + '\n';
}

export async function readContent(tx: Tx, hash: Buffer): Promise<string> {
  const b = (await sql<{ compression: string; content: Buffer | null }>`SELECT compression, content FROM cfg.config_blob WHERE content_hash = ${hash}`.execute(tx)).rows[0];
  if (!b?.content) throw new Problem('not_found', 'The configuration content is not stored.');
  return (b.compression === 'gzip' ? gunzipSync(b.content) : b.content).toString('utf8');
}

export interface SnapshotRow { id: string; olt_id: string; captured_at: Date; trigger: Trigger; changed: boolean; content_hash: Buffer; diff_summary: unknown; job_id: string | null }

/** Stores a normalised configuration and records the snapshot. Emits configuration.changed when it differs from the previous one. */
export async function recordSnapshot(tx: Tx, s: { tenantId: string; oltId: string; trigger: Trigger; text: string; jobId: string | null; createdBy: string | null }) {
  const raw = Buffer.from(s.text, 'utf8');
  const hash = createHash('sha256').update(raw).digest();
  await sql`INSERT INTO cfg.config_blob (tenant_id, content_hash, compression, size_bytes, line_count, storage, content)
    VALUES (${s.tenantId}, ${hash}, 'gzip', ${raw.length}, ${s.text.split('\n').length - 1}, 'db', ${gzipSync(raw)}) ON CONFLICT DO NOTHING`.execute(tx);
  const prev = (await sql<{ id: string; content_hash: Buffer }>`SELECT id, content_hash FROM cfg.config_snapshot WHERE olt_id = ${s.oltId} ORDER BY captured_at DESC, id DESC LIMIT 1`.execute(tx)).rows[0];
  const changed = !prev || !prev.content_hash.equals(hash);
  let summary: { added_lines: number; removed_lines: number; sections: string[] } | null = null;
  if (prev && changed) {
    const d = unifiedDiff(await readContent(tx, prev.content_hash), s.text);
    summary = { added_lines: d.added_lines, removed_lines: d.removed_lines, sections: d.sections.slice(0, 50) };
  }
  const snap = (await sql<SnapshotRow>`INSERT INTO cfg.config_snapshot (tenant_id, olt_id, trigger, content_hash, changed, diff_summary, job_id, created_by)
    VALUES (${s.tenantId}, ${s.oltId}, ${s.trigger}, ${hash}, ${changed}, ${summary ? JSON.stringify(summary) : null}, ${s.jobId}, ${s.createdBy}) RETURNING *`.execute(tx)).rows[0]!;
  await sql`UPDATE inv.olt SET last_backup_at = ${snap.captured_at} WHERE id = ${s.oltId}`.execute(tx);
  if (prev && changed) {
    await emit(tx, { tenantId: s.tenantId, type: 'configuration.changed', subjectType: 'olt', subjectId: s.oltId,
      data: { olt_id: s.oltId, snapshot_id: snap.id, previous_snapshot_id: prev.id, trigger: s.trigger, job_id: s.jobId, ...summary } });
  }
  return { snapshot: snap, size_bytes: raw.length, first: !prev };
}

/** Job olt.backup: read the running configuration and record a snapshot. */
export async function backupOlt(deps: ServiceDeps, ctx: JobContext) {
  const trigger = ((ctx.job.input as { trigger?: Trigger }).trigger ?? 'manual');
  const { olt, target } = await ctx.tx((tx) => oltTarget(tx, deps.master, ctx.job.olt_id!, ctx.job.id));
  await ctx.progress(10);
  const conn = await connect(deps, { ...target, auditReads: false }, ctx.signal);
  try {
    if (!conn.session) {
      const err = connectionError(conn);
      if (err.code === 'device_unreachable' || err.code === 'timeout' || err.code === 'auth_failed') await ctx.tx((tx) => setReachability(tx, olt, 'unreachable', err.message));
      throw driverProblem(err);
    }
    const facet = conn.session.config;
    if (!facet) throw new Problem('capability_not_supported', 'The OLT\'s driver cannot back up its configuration.', { capability: 'config.backup' });
    await ctx.progress(30);
    let b;
    try { b = await facet.backup(); } catch (e) { throw e instanceof DriverError ? driverProblem(e) : e; }
    if (b.format !== 'text') throw new Problem('capability_not_supported', 'Binary configuration backups are not supported yet.', { capability: 'config.backup' });
    const text = normalize(new TextDecoder().decode(b.content), b.volatile_patterns);
    await ctx.progress(80);
    return await ctx.tx(async (tx) => {
      const requestedBy = ctx.job.requested_by_type === 'user' ? ctx.job.requested_by_id : null;
      const r = await recordSnapshot(tx, { tenantId: olt.tenant_id, oltId: olt.id, trigger, text, jobId: ctx.job.id, createdBy: requestedBy });
      return { snapshot_id: r.snapshot.id, changed: r.snapshot.changed, first: r.first, size_bytes: r.size_bytes, diff_summary: r.snapshot.diff_summary };
    });
  } finally { await conn.close(); }
}

/** Leader-only: queue backups for OLTs whose last snapshot is older than their interval. */
export async function scheduleBackups(db: Database, defaultHours: number, limit = 100): Promise<number> {
  const due = await db.system(async (tx) => (await sql<{ id: string; tenant_id: string }>`
    WITH o AS (SELECT o.*, CASE WHEN o.driver_settings->>'config_backup_hours' ~ '^[0-9]{1,4}$' THEN (o.driver_settings->>'config_backup_hours')::int ELSE ${defaultHours}::int END AS hours
                 FROM inv.olt o WHERE o.deleted_at IS NULL AND o.lifecycle IN ('active', 'maintenance') AND o.cli_credential_id IS NOT NULL AND o.reachability <> 'unreachable')
    SELECT o.id, o.tenant_id FROM o
     WHERE o.hours > 0
       AND coalesce((SELECT max(captured_at) FROM cfg.config_snapshot s WHERE s.olt_id = o.id), '-infinity') < now() - make_interval(hours => o.hours)
       AND NOT EXISTS (SELECT 1 FROM ops.job j WHERE j.olt_id = o.id AND j.kind = 'olt.backup' AND (j.status IN ('queued', 'running') OR j.queued_at > now() - interval '1 hour'))
     LIMIT ${limit}`.execute(tx)).rows);
  for (const o of due) {
    await db.tenant(o.tenant_id, (tx) => enqueue(tx, { tenantId: o.tenant_id, kind: 'olt.backup', oltId: o.id, target: { type: 'olt', id: o.id }, priority: 8, maxAttempts: 2, requestedBy: { type: 'system' }, input: { trigger: 'scheduled' } }));
  }
  return due.length;
}

/**
 * Retention: unchanged snapshots are kept 30 days, all snapshots 400 days,
 * and the newest snapshot of every OLT always. Unreferenced blobs go too.
 */
export async function pruneSnapshots(db: Database) {
  return db.system(async (tx) => {
    const del = await sql`DELETE FROM cfg.config_snapshot s WHERE (s.captured_at < now() - interval '400 days' OR (NOT s.changed AND s.captured_at < now() - interval '30 days'))
      AND s.id <> (SELECT l.id FROM cfg.config_snapshot l WHERE l.olt_id = s.olt_id ORDER BY l.captured_at DESC, l.id DESC LIMIT 1)`.execute(tx);
    const blobs = await sql`DELETE FROM cfg.config_blob b WHERE NOT EXISTS (SELECT 1 FROM cfg.config_snapshot s WHERE s.tenant_id = b.tenant_id AND s.content_hash = b.content_hash)
      AND b.created_at < now() - interval '1 hour'`.execute(tx);
    return { snapshots: Number(del.numAffectedRows ?? 0), blobs: Number(blobs.numAffectedRows ?? 0) };
  });
}
