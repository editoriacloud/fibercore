/**
 * Cluster membership (ops.node) for the platform status page (FR-SYS-006):
 * each process registers its roles and version and heartbeats; the leader
 * prunes nodes that stopped heartbeating.
 */
import { hostname } from 'node:os';
import { sql } from 'kysely';
import type { Database } from './db.ts';

export class NodeRegistry {
  private timer: NodeJS.Timeout | null = null;
  private readonly db: Database;
  readonly nodeId: string;
  private readonly roles: readonly string[];
  private readonly version: string;
  private readonly meta: () => Record<string, unknown>;
  private readonly everyMs: number;

  constructor(db: Database, nodeId: string, roles: readonly string[], version: string, meta: () => Record<string, unknown> = () => ({}), everyMs = 15_000) {
    this.db = db; this.nodeId = nodeId; this.roles = roles; this.version = version; this.meta = meta; this.everyMs = everyMs;
  }

  async start() {
    await this.db.system((tx) => tx.insertInto('ops.node')
      .values({ node_id: this.nodeId, roles: [...this.roles], version: this.version, hostname: hostname(), meta: JSON.stringify(this.meta()) })
      .onConflict((oc) => oc.column('node_id').doUpdateSet({ last_seen_at: sql`now()` })).execute());
    this.timer = setInterval(() => void this.beat().catch(() => undefined), this.everyMs);
    this.timer.unref();
  }

  async beat() {
    await this.db.system((tx) => tx.updateTable('ops.node').set({ last_seen_at: sql`now()`, meta: JSON.stringify(this.meta()) }).where('node_id', '=', this.nodeId).execute());
  }

  /** Leader-only housekeeping. */
  async prune(olderThanMs = 3_600_000): Promise<number> {
    return this.db.system(async (tx) => Number((await tx.deleteFrom('ops.node').where('last_seen_at', '<', sql<Date>`now() - make_interval(secs => ${olderThanMs / 1000})`).executeTakeFirst()).numDeletedRows));
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.db.system((tx) => tx.deleteFrom('ops.node').where('node_id', '=', this.nodeId).execute()).catch(() => undefined);
  }
}
