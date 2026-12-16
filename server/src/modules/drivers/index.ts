/**
 * Module 5: driver runtime (FC-P8-005). Registry of bundled drivers, SSH /
 * Telnet / SNMP transports, managed sessions with device-command audit,
 * connection tests, OLT sync jobs and the scheduled sync.
 */
import type { FcModule } from '../../platform/modules.ts';
import { enqueue } from '../../platform/jobs.ts';
import { DriverRegistry } from './registry.ts';
import { driverRoutes } from './routes.ts';
import { scheduleSyncs, syncOlt, testConnection } from './service.ts';
import { BUNDLED_DRIVERS } from './sdk.ts';
import { startSimulator } from './simulator-server.ts';

export { DriverRegistry } from './registry.ts';
export { connect, type Target } from './runtime.ts';

export const registry = new DriverRegistry(BUNDLED_DRIVERS);

export const driversModule: FcModule = {
  name: 'drivers',
  register(ctx) {
    const master = ctx.cfg.masterKey!;
    const deps = { db: ctx.db, registry, master, log: ctx.log };
    for (const r of registry.refused) ctx.log.warn(r, 'driver refused');
    ctx.routes(driverRoutes(ctx.db, master, registry, () => {}));
    ctx.job('olt.sync', (j) => syncOlt(deps, j));
    ctx.job('olt.test_connection', (j) => testConnection(deps, j));
    ctx.periodic('olt.scheduled_sync', 5 * 60_000, async () => {
      const n = await scheduleSyncs(ctx.db, async (tx, tenantId, oltId) => {
        await enqueue(tx, { tenantId, kind: 'olt.sync', oltId, target: { type: 'olt', id: oltId }, priority: 7, maxAttempts: 1, requestedBy: { type: 'system' }, input: { scope: ['inventory'], scheduled: true } });
      });
      if (n) ctx.log.info({ olts: n }, 'scheduled inventory syncs queued');
    });
  },
  commands: {
    'simulate-olt': {
      noDatabase: true,
      help: 'Run a simulated Huawei MA5800 on SSH (and Telnet) for trying FiberCore without hardware: simulate-olt [--ssh-port 2222] [--telnet-port 2323] [--host 127.0.0.1] [--user admin] [--password admin]',
      async run(_ctx, args) {
        const arg = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
        const sim = await startSimulator({
          host: arg('host') ?? '127.0.0.1', sshPort: Number(arg('ssh-port') ?? 2222), telnetPort: arg('telnet-port') ? Number(arg('telnet-port')) : null,
          username: arg('user') ?? 'admin', password: arg('password') ?? 'admin',
        });
        process.stdout.write(`simulated OLT ready: ssh port ${sim.sshPort}${sim.telnetPort ? `, telnet port ${sim.telnetPort}` : ''} (user ${arg('user') ?? 'admin'}). Ctrl-C to stop.\n`);
        await new Promise<void>((r) => { process.once('SIGINT', r); process.once('SIGTERM', r); });
        await sim.close();
        return 0;
      },
    },
  },
};
