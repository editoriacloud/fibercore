/**
 * Partition maintenance (P3 §9, 190_partition_policy.sql). Run at start by
 * every process, so the current period always exists even if no scheduler
 * ran for a while, and hourly by the scheduler leader. Serialised with a
 * transaction-level advisory lock, so concurrent starts do not collide.
 */
import { sql } from 'kysely';
import type { Database } from './db.ts';

export async function maintainPartitions(db: Database): Promise<{ created: number; dropped: number }> {
  return db.system(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(1178825317, 4)`.execute(tx);
    const rows = (await sql<{ created: number; dropped: number }>`SELECT created, dropped FROM fc.maintain_partitions()`.execute(tx)).rows;
    return rows.reduce((a, r) => ({ created: a.created + r.created, dropped: a.dropped + r.dropped }), { created: 0, dropped: 0 });
  });
}
