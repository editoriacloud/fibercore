/**
 * Database access (D18: Kysely is the only data-access layer).
 *
 * Every query runs inside a transaction that first sets the request context
 * with set_config(..., true), i.e. SET LOCAL (P3 §5):
 *   - db.tenant(id, fn)  -> fc.tenant_id = id; RLS shows only that tenant
 *   - db.system(fn)      -> fc.system = on; for platform work across tenants
 *                           (job claiming, outbox dispatch, retention)
 * There is deliberately no way to run a query without one of the two: no
 * context means RLS shows nothing (fail-closed), and code that forgot the
 * context fails loudly in tests instead of leaking data. SET LOCAL ends with
 * the transaction, so pooled connections never carry a tenant over, and it
 * works through PgBouncer in transaction mode.
 */
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import type { PlatformTables } from './schema.ts';
import { PreparingPool, StatementNames } from './prepared.ts';

// bigint (int8) as string, never a lossy JS number; timestamptz as Date.
pg.types.setTypeParser(20, (v) => v);

export type DB = PlatformTables; // modules extend this in src/schema.ts
export type Tx = Transaction<DB>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DatabaseOptions {
  readonly connectionString: string;
  readonly max: number;
  readonly applicationName: string;
  /** Statement timeout for request work (ms). Long jobs set their own. */
  readonly statementTimeoutMs?: number;
  /** Run repeated statements as named prepared statements (default true; off behind PgBouncer < 1.21). */
  readonly prepare?: boolean;
}

export class Database {
  readonly pool: pg.Pool;
  private readonly k: Kysely<DB>;
  /** Prepared-statement counters, when preparing is on. */
  readonly prepared: StatementNames | null;

  constructor(o: DatabaseOptions) {
    this.pool = new pg.Pool({
      connectionString: o.connectionString,
      max: o.max,
      application_name: o.applicationName,
      statement_timeout: o.statementTimeoutMs ?? 30_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    this.prepared = o.prepare === false ? null : new StatementNames();
    this.k = new Kysely<DB>({ dialect: new PostgresDialect({ pool: this.prepared ? new PreparingPool(this.pool, this.prepared) : this.pool }) });
  }

  /** Run fn in a transaction scoped to one tenant (RLS enforced by PostgreSQL). */
  async tenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!UUID.test(tenantId)) throw new TypeError(`invalid tenant id: ${tenantId}`);
    return this.k.transaction().execute(async (tx) => {
      await sql`SELECT set_config('fc.tenant_id', ${tenantId}, true), set_config('fc.system', '', true)`.execute(tx);
      return fn(tx);
    });
  }

  /** Run fn in a transaction with platform (all-tenant) visibility. */
  async system<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.k.transaction().execute(async (tx) => {
      await sql`SELECT set_config('fc.system', 'on', true), set_config('fc.tenant_id', '', true)`.execute(tx);
      return fn(tx);
    });
  }

  /** Liveness of the pool, for /health/ready. */
  async ping(timeoutMs = 2000): Promise<void> {
    let t: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.pool.query('SELECT 1'),
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs); }),
      ]);
    } finally { clearTimeout(t); }
  }

  stats() { return { total: this.pool.totalCount, idle: this.pool.idleCount, waiting: this.pool.waitingCount }; }

  async close(): Promise<void> { await this.k.destroy(); }
}

/** PostgreSQL / network errors that mean "database unavailable" (-> 503). */
export function isUnavailableError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return !!code && (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P01', '57P02', '57P03', '53300', '08000', '08001', '08003', '08006'].includes(code));
}

/** PostgreSQL unique violation. */
export const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === '23505';
