/**
 * Module 6: provisioning and discovery (FC-P8-006). Service catalogue
 * (VLANs, bandwidth profiles, versioned service templates), transactional
 * ONU provisioning with verify and rollback, ONU actions and deletion,
 * unconfigured-ONU discovery, pre-registration and auto-authorization.
 */
import { sql } from 'kysely';
import type { FcModule } from '../../platform/modules.ts';
import { enqueue } from '../../platform/jobs.ts';
import { Cursors } from '../../platform/pagination.ts';
import { registry } from '../drivers/index.ts';
import { catalogRoutes } from './catalog.ts';
import { deleteOnu, discover, onuAction, provisionOnu } from './engine.ts';
import { provisioningRoutes } from './routes.ts';

export { createProvision, applyDiscovery } from './engine.ts';
export { normalizeSerial } from '../inventory/index.ts';
export { resolveTemplate } from './catalog.ts';

export const provisioningModule: FcModule = {
  name: 'provisioning',
  register(ctx) {
    const master = ctx.cfg.masterKey!;
    const deps = { db: ctx.db, registry, master, log: ctx.log };
    const cursors = new Cursors(master);
    ctx.routes(catalogRoutes(ctx.db, cursors));
    ctx.routes(provisioningRoutes(ctx.db, deps, cursors, () => {}));
    ctx.job('onu.provision', (j) => provisionOnu(deps, j));
    ctx.job('onu.delete', (j) => deleteOnu(deps, j));
    ctx.job('onu.action', (j) => onuAction(deps, j));
    ctx.job('olt.discover', (j) => discover(deps, j));
    // Scheduled discovery: every OLT that can list unconfigured ONUs, at its own interval (default 2 minutes).
    ctx.periodic('olt.scheduled_discovery', 60_000, async () => {
      const n = await ctx.db.system(async (tx) => {
        const due = (await sql<{ id: string; tenant_id: string }>`SELECT o.id, o.tenant_id FROM inv.olt o
          WHERE o.deleted_at IS NULL AND o.lifecycle IN ('staging', 'active', 'maintenance') AND o.reachability <> 'unreachable'
            AND coalesce(o.capabilities->'onu.discover'->>'support', 'none') <> 'none'
            AND NOT EXISTS (SELECT 1 FROM ops.job j WHERE j.olt_id = o.id AND j.kind = 'olt.discover'
                             AND (j.status IN ('queued', 'running') OR j.queued_at > now() - make_interval(secs => greatest(30, coalesce((o.driver_settings->>'discovery_interval_s')::int, 120)))))
          LIMIT 500`.execute(tx)).rows;
        for (const o of due) await enqueue(tx, { tenantId: o.tenant_id, kind: 'olt.discover', oltId: o.id, target: { type: 'olt', id: o.id }, priority: 6, maxAttempts: 1, requestedBy: { type: 'system' }, input: { scheduled: true } });
        return due.length;
      });
      if (n) ctx.log.info({ olts: n }, 'scheduled discovery queued');
    });
  },
};
