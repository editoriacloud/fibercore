/**
 * Module 7a: telemetry (FC-P8-007). Scheduled ONU status and optical polls,
 * signal thresholds, time series with hourly/daily roll-ups and the metrics API.
 */
import { sql } from 'kysely';
import type { FcModule } from '../../platform/modules.ts';
import { registry } from '../drivers/index.ts';
import { pollOptical, pollStatus, rollUp, schedulePolls } from './poller.ts';
import { telemetryRoutes } from './routes.ts';

export const telemetryModule: FcModule = {
  name: 'telemetry',
  register(ctx) {
    const deps = { db: ctx.db, registry, master: ctx.cfg.masterKey!, log: ctx.log };
    ctx.routes(telemetryRoutes(ctx.db));
    ctx.job('olt.poll_status', (j) => pollStatus(deps, j));
    ctx.job('olt.poll_optical', (j) => pollOptical(deps, j));
    // Every 5 s, so the check adds at most 5 s to an OLT's poll interval (NFR-PERF-004: detection within one interval + 30 s).
    ctx.periodic('telemetry.schedule', 5_000, async () => { await schedulePolls(ctx.db); });
    ctx.periodic('telemetry.rollup', 10 * 60_000, () => rollUp(ctx.db));
    // Finished scheduled jobs (polls, discovery) are kept a day: they are high-volume and carry no history the time series lack.
    ctx.periodic('telemetry.purge_jobs', 60 * 60_000, async () => {
      await ctx.db.system((tx) => sql`DELETE FROM ops.job WHERE kind IN ('olt.poll_status', 'olt.poll_optical', 'olt.discover') AND status NOT IN ('queued', 'running')
        AND finished_at < now() - interval '24 hours' AND requested_by_type = 'system'`.execute(tx));
    });
  },
};
