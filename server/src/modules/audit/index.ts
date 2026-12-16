/**
 * Module 3: audit (FC-P8-003). The HTTP hook records every state-changing
 * request; the sealer (scheduler leader) chains new entries per tenant every
 * few seconds and logs each chain head, so an external log keeps anchors
 * that a database administrator cannot rewrite.
 */
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import type { FcModule, ModuleContext } from '../../platform/modules.ts';
import { Cursors } from '../../platform/pagination.ts';
import { installAuditHook } from './hook.ts';
import { auditRoutes, verifyChain } from './routes.ts';

/** Seal all tenants' pending entries; returns the number sealed. */
export async function sealPending(db: Database, log?: ModuleContext['log']): Promise<number> {
  let total = 0;
  for (;;) {
    const tenants = await db.system(async (tx) => (await sql<{ tenant_id: string }>`SELECT DISTINCT tenant_id FROM audit.entry WHERE hash IS NULL LIMIT 200`.execute(tx)).rows);
    if (!tenants.length) return total;
    for (const t of tenants) {
      const r = await db.system(async (tx) => (await sql<{ sealed: number; last_seq: string; last_hash: Buffer | null }>`SELECT * FROM audit.seal(${t.tenant_id}, 5000)`.execute(tx)).rows[0]!);
      total += r.sealed;
      if (r.sealed) log?.info({ tenant_id: t.tenant_id, sealed: r.sealed, seq: Number(r.last_seq), hash: r.last_hash?.toString('hex') }, 'audit chain sealed');
    }
  }
}

let writeFailures = 0;

export const auditModule: FcModule = {
  name: 'audit',
  register(ctx) {
    ctx.http((app) => installAuditHook(app, ctx.db, (e) => { writeFailures++; ctx.log.error({ err: e.message }, 'audit entry could not be written'); }));
    ctx.routes(auditRoutes(ctx.db, new Cursors(ctx.cfg.masterKey!)));
    ctx.periodic('audit.seal', Number(process.env.FC_AUDIT_SEAL_MS ?? 5000), async () => { await sealPending(ctx.db, ctx.log); });
    ctx.metrics(() => ['# TYPE fc_audit_write_failures_total counter', `fc_audit_write_failures_total ${writeFailures}`]);
  },
  commands: {
    'audit-verify': {
      help: 'audit-verify [tenant-slug]: seal pending entries, then check every tenant\'s hash chain (exit 1 on any problem).',
      async run(ctx, args) {
        await sealPending(ctx.db);
        const tenants = await ctx.db.system(async (tx) => (await sql<{ id: string; slug: string }>`SELECT id, slug FROM iam.tenant ${args[0] ? sql`WHERE slug = ${args[0]}` : sql``} ORDER BY slug`.execute(tx)).rows);
        if (!tenants.length) { process.stderr.write(args[0] ? `no tenant "${args[0]}"\n` : 'no tenants\n'); return args[0] ? 1 : 0; }
        let bad = 0;
        for (const t of tenants) {
          const r = await ctx.db.tenant(t.id, (tx) => verifyChain(tx, t.id));
          if (!r.ok) bad++;
          process.stdout.write(r.ok
            ? `ok      ${t.slug}: ${r.checked} entries${r.checked ? ` (seq ${r.first_seq}–${r.last_seq})` : ''}\n`
            : `BROKEN  ${t.slug}: at seq ${r.bad_seq}: ${r.reason}\n`);
        }
        return bad ? 1 : 0;
      },
    },
  },
};
