/**
 * Module 7b: faults (FC-P8-007). Alarms with deduplication and auto-clear,
 * PON and OLT incident correlation, maintenance windows, the SNMP trap
 * receiver and housekeeping.
 */
import type { FcModule } from '../../platform/modules.ts';
import { Cursors } from '../../platform/pagination.ts';
import { closeOld } from './engine.ts';
import { faultRoutes } from './routes.ts';
import { startTrapReceiver, type TrapStats } from './traps.ts';

export { raise, clear, recordEvent, correlatePon, oltOutage } from './engine.ts';

export const faultsModule: FcModule = {
  name: 'faults',
  register(ctx) {
    ctx.routes(faultRoutes(ctx.db, new Cursors(ctx.cfg.masterKey!)));
    ctx.periodic('faults.close_old', 15 * 60_000, async () => { await ctx.db.system((tx) => closeOld(tx)); });
    let stats: TrapStats | null = null;
    if (ctx.cfg.traps.port) {
      ctx.service('poller', 'snmp-traps', async () => { const r = await startTrapReceiver(ctx.db, ctx.log, ctx.cfg.traps); stats = r.stats; return r; });
    }
    ctx.metrics(() => stats ? ['# TYPE fc_snmp_traps_total counter', ...Object.entries(stats).map(([k, v]) => `fc_snmp_traps_total{outcome="${k}"} ${v}`)] : []);
  },
};
