/**
 * Named prepared statements for repeated queries (FC-P10-007).
 *
 * Kysely sends every query as text with parameters, which PostgreSQL parses
 * and plans each time. For FiberCore's reads, planning (row-level security
 * policies, scope subqueries, joins) cost about eleven times the execution
 * (FC-P10-006 §4). A named prepared statement is parsed and planned once per
 * connection and then reused: node-postgres prepares it on a connection's
 * first use of the name and only binds and executes afterwards.
 *
 * Which statements: parameterised ones that have run at least twice in this
 * process, so one-off SQL never takes a slot, up to `limit` distinct texts.
 * Dynamically built SQL (filter combinations, IN lists) therefore cannot grow
 * the statements each connection keeps beyond that limit. Names are a hash of
 * the text, so every connection agrees on them.
 *
 * Turned off (DATABASE_PREPARE=false) when a transaction-mode pooler older
 * than PgBouncer 1.21 sits in front: it would send a statement prepared on one
 * server connection to another.
 */
import { createHash } from 'node:crypto';
import type pg from 'pg';

export interface PreparedStats { prepared: number; executions: number; unprepared: number }

/** Decides, per SQL text, whether it runs as a named prepared statement. */
export class StatementNames {
  private readonly seen = new Map<string, string | null>(); // text -> name once prepared, null while seen once
  private count = 0;
  readonly stats: PreparedStats = { prepared: 0, executions: 0, unprepared: 0 };
  private readonly limit: number;
  constructor(limit = 500) { this.limit = limit; }

  /** The query config for node-postgres: named when the text is hot and a slot is free. */
  config(text: string, values: readonly unknown[]): string | pg.QueryConfig {
    if (!values.length) return text; // BEGIN, COMMIT and other fixed text: nothing to plan for parameters
    const name = this.nameOf(text);
    if (!name) { this.stats.unprepared++; return { text, values: values as unknown[] }; }
    this.stats.executions++;
    return { name, text, values: values as unknown[] };
  }

  private nameOf(text: string): string | null {
    const known = this.seen.get(text);
    if (known) return known;
    if (known === undefined) {
      // First sight: remember the text (bounded), prepare from the second run on.
      if (this.seen.size < this.limit * 4) this.seen.set(text, null);
      return null;
    }
    if (this.count >= this.limit) return null;
    const name = `fc_${createHash('sha1').update(text).digest('hex').slice(0, 20)}`;
    this.seen.set(text, name);
    this.count++;
    this.stats.prepared = this.count;
    return name;
  }
}

type Client = pg.PoolClient;

/**
 * A pool for Kysely's PostgresDialect that prepares hot statements. Kysely calls
 * `client.query(text, values)`; other call shapes (cursors) pass through.
 */
export class PreparingPool {
  private readonly pool: pg.Pool;
  readonly names: StatementNames;
  constructor(pool: pg.Pool, names: StatementNames) { this.pool = pool; this.names = names; }

  async connect(): Promise<Client> {
    const client = await this.pool.connect();
    const names = this.names;
    return new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === 'query') {
          return (q: unknown, values?: unknown[], ...rest: unknown[]) => (typeof q === 'string' && Array.isArray(values) && rest.length === 0
            ? target.query(names.config(q, values) as string)
            : (target.query as (...a: unknown[]) => unknown)(q, values, ...rest));
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }

  /** The Database owns and ends the underlying pool. */
  async end(): Promise<void> {}
}
