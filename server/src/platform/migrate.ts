/**
 * SQL-first migrations (D18, FR-SYS-004).
 *
 * - Files `NNN_name.sql` are applied in order, each in its own transaction
 *   (a file whose first line is `-- fc:no-transaction` runs outside one, for
 *   CREATE INDEX CONCURRENTLY).
 * - A PostgreSQL advisory lock makes concurrent starts safe: with several
 *   instances (Passenger pool, rolling deploy, replicas) exactly one applies
 *   migrations; the others wait, then find nothing pending.
 * - Applied files are checksummed. A changed file that was already applied
 *   stops startup: history must not be rewritten.
 * - Versions in the database that this build does not know are allowed
 *   (an older instance during a rolling upgrade). Expand/contract keeps the
 *   previous release working on the newer schema (FC-P7-001 §7).
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from 'pg';

export const LOCK_KEY = [0x46437265, 1] as const; // 'FCre', 1 = migrations

export interface MigrationFile { readonly version: string; readonly name: string; readonly sql: string; readonly checksum: string; readonly transactional: boolean }
export interface MigrateResult { readonly applied: readonly string[]; readonly alreadyApplied: number; readonly waitedMs: number; readonly unknownInDatabase: readonly string[] }
export interface Logger { info(obj: object, msg?: string): void; warn(obj: object, msg?: string): void }

export function readMigrations(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => /^\d{3,}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((f) => {
      const sql = readFileSync(join(dir, f), 'utf8');
      return {
        version: f.split('_')[0]!,
        name: f,
        sql,
        checksum: createHash('sha256').update(sql).digest('hex'),
        transactional: !/^--\s*fc:no-transaction/.test(sql),
      };
    });
}

export async function migrate(client: Client, files: readonly MigrationFile[], log: Logger, opts: { lockTimeoutMs?: number; appVersion?: string } = {}): Promise<MigrateResult> {
  const started = Date.now();
  const deadline = started + (opts.lockTimeoutMs ?? 120_000);
  let logged = false;
  // Wait for the lock without blocking forever.
  for (;;) {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS ok', [LOCK_KEY[0], LOCK_KEY[1]]);
    if (rows[0]!.ok) break;
    if (!logged) { log.info({}, 'another instance is migrating; waiting'); logged = true; }
    if (Date.now() > deadline) throw new Error('timed out waiting for the migration lock (is another instance stuck?)');
    await new Promise((r) => setTimeout(r, 250));
  }
  const waitedMs = Date.now() - started;
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS public.fc_schema_migrations (
      version text PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now(), duration_ms integer NOT NULL, app_version text)`);
    const { rows } = await client.query<{ version: string; name: string; checksum: string }>('SELECT version, name, checksum FROM public.fc_schema_migrations ORDER BY version');
    const applied = new Map(rows.map((r) => [r.version, r]));
    const known = new Set(files.map((f) => f.version));

    for (const f of files) {
      const a = applied.get(f.version);
      if (a && a.checksum !== f.checksum) {
        throw new Error(`migration ${f.name} was changed after it was applied (checksum mismatch). Add a new migration instead of editing an applied one.`);
      }
    }
    const unknownInDatabase = rows.filter((r) => !known.has(r.version)).map((r) => r.name);
    if (unknownInDatabase.length) log.warn({ unknownInDatabase }, 'database has migrations newer than this build (expected during a rolling upgrade)');

    const done: string[] = [];
    for (const f of files) {
      if (applied.has(f.version)) continue;
      const t0 = Date.now();
      try {
        if (f.transactional) await client.query('BEGIN');
        await client.query(f.sql);
        await client.query('INSERT INTO public.fc_schema_migrations (version, name, checksum, duration_ms, app_version) VALUES ($1, $2, $3, $4, $5)', [f.version, f.name, f.checksum, Date.now() - t0, opts.appVersion ?? null]);
        if (f.transactional) await client.query('COMMIT');
      } catch (err) {
        if (f.transactional) await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`migration ${f.name} failed: ${(err as Error).message}`, { cause: err });
      }
      log.info({ migration: f.name, ms: Date.now() - t0 }, 'applied migration');
      done.push(f.name);
    }
    return { applied: done, alreadyApplied: applied.size, waitedMs, unknownInDatabase };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1, $2)', [LOCK_KEY[0], LOCK_KEY[1]]).catch(() => undefined);
  }
}

/** Migrations of this build that the database does not have yet (all of them before the first run). */
export async function pendingMigrations(client: Client, files: readonly MigrationFile[]): Promise<string[]> {
  const { rows: t } = await client.query<{ ok: boolean }>(`SELECT to_regclass('public.fc_schema_migrations') IS NOT NULL AS ok`);
  if (!t[0]!.ok) return files.map((f) => f.name);
  const { rows } = await client.query<{ version: string }>('SELECT version FROM public.fc_schema_migrations');
  const applied = new Set(rows.map((r) => r.version));
  return files.filter((f) => !applied.has(f.version)).map((f) => f.name);
}

export interface ServerCheck { readonly version: number; readonly superuser: boolean; readonly problems: readonly string[] }

/**
 * Checks the database before migrating (FC-P7-001 §10.1): PostgreSQL 15+
 * (pg_trgm is a trusted extension there, so no superuser is needed), and a
 * NON-superuser login, because superusers bypass row-level security even when
 * it is forced (D47). A superuser is refused in production.
 */
export async function checkServer(client: Client, production: boolean): Promise<ServerCheck> {
  const { rows } = await client.query<{ v: string; su: boolean }>("SELECT current_setting('server_version_num') AS v, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su");
  const version = Number(rows[0]!.v);
  const superuser = rows[0]!.su;
  const problems: string[] = [];
  if (version < 150000) problems.push(`PostgreSQL ${Math.floor(version / 10000)} found; FiberCore needs 15 or newer. On shared hosting, ask for a newer version or use an external PostgreSQL service.`);
  if (superuser && production) problems.push('DATABASE_URL logs in as a superuser. Superusers bypass row-level security (tenant isolation). Create a normal role that owns the database and use that.');
  return { version, superuser, problems };
}
