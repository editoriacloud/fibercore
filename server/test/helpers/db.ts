/** Test database helpers. Requires FC_TEST_DATABASE_URL (an empty DB owned by a non-superuser). */
import pg from 'pg';
import { sql } from 'kysely';
import { Database } from '../../src/platform/db.ts';
import { migrate, readMigrations } from '../../src/platform/migrate.ts';

export const TEST_URL = process.env.FC_TEST_DATABASE_URL;
export const needsDb = { skip: TEST_URL ? false : 'FC_TEST_DATABASE_URL not set' } as const;
const MIGRATIONS = new URL('../../migrations/', import.meta.url).pathname;
const quiet = { info() {}, warn() {} };

/** Drop everything this role owns and apply all migrations. */
export async function resetDatabase(): Promise<void> {
  const c = new pg.Client({ connectionString: TEST_URL });
  await c.connect();
  try {
    const { rows } = await c.query<{ n: string }>("SELECT nspname AS n FROM pg_namespace WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AND nspname <> 'public'");
    for (const r of rows) await c.query(`DROP SCHEMA "${r.n}" CASCADE`);
    await c.query('DROP TABLE IF EXISTS public.fc_schema_migrations, public.t_mig');
    await migrate(c, readMigrations(MIGRATIONS), quiet);
    await c.query("BEGIN; SET LOCAL fc.system = 'on'; SELECT fc.maintain_partitions(); COMMIT");
  } finally { await c.end(); }
}

export function openDb(max = 5): Database {
  return new Database({ connectionString: TEST_URL!, max, applicationName: 'fibercore-test' });
}

export async function createTenant(db: Database, slug: string): Promise<string> {
  return db.system(async (tx) => (await tx.insertInto('iam.tenant').values({ slug, name: slug }).returning('id').executeTakeFirstOrThrow()).id);
}

export async function truncateWork(db: Database) {
  await db.system((tx) => sql`TRUNCATE ops.job, ops.job_step, intg.outbox_event, intg.subject_sequence, ops.lease, ops.node CASCADE`.execute(tx));
}

export const quietLog = { info() {}, warn() {}, error() {} };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(fn: () => Promise<boolean> | boolean, ms = 10_000, step = 25): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await sleep(step); }
  throw new Error('condition not met in time');
}
