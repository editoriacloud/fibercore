/**
 * Leases with fencing tokens (ops.lease, D44). Used for:
 *   - the scheduler: leadership comes from the session advisory lock
 *     (fast, released by PostgreSQL on disconnect); on each takeover the new
 *     leader calls takeLease() to bump the token, and writes that must not
 *     come from a stalled former leader check fencingValid() in their transaction;
 *   - poller shards and other multi-holder work: acquireLease() with expiry.
 */
import { sql } from 'kysely';
import type { Database, Tx } from './db.ts';

/** Acquire or renew; returns the fencing token, or null if held by someone else. */
export async function acquireLease(db: Database, resource: string, holder: string, ttlMs: number): Promise<string | null> {
  return db.system(async (tx) => {
    const r = await sql<{ f: string | null }>`SELECT ops.acquire_lease(${resource}, ${holder}, make_interval(secs => ${ttlMs / 1000})) AS f`.execute(tx);
    return r.rows[0]?.f ?? null;
  });
}

/** Unconditional takeover (leadership already proven); always a new token. */
export async function takeLease(db: Database, resource: string, holder: string, ttlMs: number): Promise<string> {
  return db.system(async (tx) => {
    const r = await sql<{ f: string }>`SELECT ops.take_lease(${resource}, ${holder}, make_interval(secs => ${ttlMs / 1000})) AS f`.execute(tx);
    return r.rows[0]!.f;
  });
}

export async function releaseLease(db: Database, resource: string, holder: string): Promise<void> {
  await db.system((tx) => tx.deleteFrom('ops.lease').where('resource', '=', resource).where('holder', '=', holder).execute());
}

/** In the caller's transaction: is this token still current? Lock the row so a takeover waits. */
export async function fencingValid(tx: Tx, resource: string, token: string): Promise<boolean> {
  const r = await sql<{ ok: boolean }>`SELECT EXISTS (SELECT 1 FROM ops.lease WHERE resource = ${resource} AND fencing = ${token}::bigint FOR SHARE) AS ok`.execute(tx);
  return r.rows[0]!.ok;
}
