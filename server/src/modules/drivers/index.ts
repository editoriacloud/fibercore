/**
 * Module 5: driver runtime (FC-P8-005). Registry of bundled drivers, SSH /
 * Telnet / SNMP transports, managed sessions with device-command audit,
 * connection tests, OLT sync jobs and the scheduled sync.
 */
import { dirname, join, resolve } from 'node:path';
import type { FcModule } from '../../platform/modules.ts';
import { enqueue } from '../../platform/jobs.ts';
import { registry } from './registry.ts';
import { driverRoutes } from './routes.ts';
import { scheduleSyncs, syncOlt, testConnection } from './service.ts';
import { defaultHuaweiState, defaultZteState, type HuaweiSimState, type ZteSimState } from './sdk.ts';
import { persistentHostKey, startSimulator, startZteSimulator } from './simulator-server.ts';

export { DriverRegistry, registry } from './registry.ts';
export { connect, type Target } from './runtime.ts';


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
      help: 'Run a simulated OLT on SSH (and Telnet) for trying FiberCore without hardware: simulate-olt [--vendor huawei|zte] [--ssh-port 2222] [--telnet-port 2323] [--host 127.0.0.1] [--user admin] [--password admin] [--onus N] [--chaos] [--key-dir DIR] [--new-host-key]. --vendor zte runs a ZTE ZXA10 C320 instead of a Huawei MA5800. --onus adds N ONUs (a few LOS, offline or weak) and 4 waiting for authorization; --chaos changes one ONU\'s state every 15 s. The SSH host key is kept per port in FC_DATA_DIR/simulator (or --key-dir), so a restarted simulator is the same device; --new-host-key replaces it, as after a controller swap.',
      async run(_ctx, args) {
        const arg = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
        const vendor = arg('vendor') ?? 'huawei';
        if (vendor !== 'huawei' && vendor !== 'zte') { process.stderr.write('--vendor must be huawei or zte\n'); return 64; }
        const extra = Math.max(0, Math.min(4000, Number(arg('onus') ?? 0) || 0));
        const sshPort = Number(arg('ssh-port') ?? 2222);
        const keyDir = arg('key-dir') ?? resolve(dirname(process.argv[1] ?? '.'), process.env.FC_DATA_DIR ?? 'data', 'simulator');
        const key = persistentHostKey(join(keyDir, `ssh_host_rsa_${sshPort}.pem`), args.includes('--new-host-key'));
        const net = {
          host: arg('host') ?? '127.0.0.1', sshPort, telnetPort: arg('telnet-port') ? Number(arg('telnet-port')) : null,
          username: arg('user') ?? 'admin', password: arg('password') ?? 'admin', hostKey: key.pem,
        };
        let sim: { sshPort: number; telnetPort: number | null; close(): Promise<void> };
        let flip: () => void;
        if (vendor === 'zte') {
          const state = defaultZteState();
          if (extra) populateZte(state, extra);
          sim = await startZteSimulator({ ...net, state });
          flip = () => {
            const o = state.onus[Math.floor(Math.random() * state.onus.length)];
            if (o) o.phase = o.phase === 'working' ? (Math.random() < 0.5 ? 'LOS' : 'DyingGasp') : 'working';
          };
        } else {
          const state = defaultHuaweiState();
          if (extra) populate(state, extra);
          sim = await startSimulator({ ...net, state });
          flip = () => {
            const o = state.onus[Math.floor(Math.random() * state.onus.length)];
            if (!o) return;
            o.state = o.state === 'online' ? (Math.random() < 0.5 ? 'LOS' : 'offline') : 'online';
            if (o.state !== 'online') o.down_cause = o.state === 'LOS' ? 'LOS' : 'dying-gasp';
          };
        }
        const chaos = args.includes('--chaos') ? setInterval(flip, 15_000) : null;
        process.stdout.write(`simulated OLT ready (${vendor === 'zte' ? 'ZTE C320' : 'Huawei MA5800'}): ssh port ${sim.sshPort}${sim.telnetPort ? `, telnet port ${sim.telnetPort}` : ''} (user ${arg('user') ?? 'admin'}), ${key.created ? 'new' : 'kept'} host key in ${keyDir}. Ctrl-C to stop.\n`);
        await new Promise<void>((r) => { process.once('SIGINT', r); process.once('SIGTERM', r); });
        if (chaos) clearInterval(chaos);
        await sim.close();
        return 0;
      },
    },
  },
};

/** Deterministic demo fleet: ONUs spread over slots 1–2, mostly online, some LOS, offline or weak; plus ONUs waiting for authorization. */
function populate(state: HuaweiSimState, n: number) {
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const used = new Set(state.onus.map((o) => `${o.slot}/${o.port}/${o.onu_id}`));
  for (let i = 0; i < n; i++) {
    const slot = 1 + (i % 2); const port = Math.floor(i / 2) % 16; let id = Math.floor(i / 32);
    while (used.has(`${slot}/${port}/${id}`)) id++;
    used.add(`${slot}/${port}/${id}`);
    const r = rnd();
    const st: 'online' | 'offline' | 'LOS' = r < 0.04 ? 'LOS' : r < 0.07 ? 'offline' : 'online';
    const rx = -14 - rnd() * 11 - (rnd() < 0.06 ? 4 : 0);
    const serial = `48575443${(0x10000000 + i).toString(16).toUpperCase().slice(-8)}`;
    state.onus.push({ slot, port, onu_id: id, serial, state: st, rx: Math.round(rx * 100) / 100, description: `Cust ${2000 + i}`, ...(st === 'offline' ? { down_cause: 'dying-gasp' } : {}) });
  }
  for (const b of state.boards) if (b.ports) for (const p of b.ports) if (p.type === 'GPON') p.state = 'Online';
  const models = ['EG8145V5', 'HG8245H', 'EG8141A5', 'HG8310M'];
  for (let i = 0; i < 4; i++) state.autofind.push({ slot: 2, port: i, serial: `48575443F00D${(0xA0 + i).toString(16).toUpperCase()}00`.slice(0, 16), equipment: models[i]!, software: 'V5R020C00S100' });
}

/** Deterministic ZTE demo fleet: ONUs over the GPON cards' ports from ONU id 1, mostly working, some LOS, dying gasp or weak; plus unconfigured ONUs. */
function populateZte(state: ZteSimState, n: number) {
  n = Math.min(n, 2 * 8 * 128); // ONU ids stop at 128 per PON
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const used = new Set(state.onus.map((o) => `${o.slot}/${o.port}/${o.onu_id}`));
  const types = ['ZTE-F660', 'ZTE-F670L', 'ZTE-F601', 'ZTE-F612'];
  for (let i = 0; i < n; i++) {
    const slot = 1 + (i % 2); const port = 1 + (Math.floor(i / 2) % 8); let id = 1 + Math.floor(i / 16);
    while (used.has(`${slot}/${port}/${id}`)) id++;
    used.add(`${slot}/${port}/${id}`);
    const r = rnd();
    const phase: 'working' | 'LOS' | 'DyingGasp' = r < 0.04 ? 'LOS' : r < 0.07 ? 'DyingGasp' : 'working';
    const rx = -14 - rnd() * 11 - (rnd() < 0.06 ? 4 : 0);
    state.onus.push({ shelf: 1, slot, port, onu_id: id, serial: `ZTEG${(0x10000000 + i).toString(16).toUpperCase().slice(-8)}`, type: types[i % types.length]!, phase, admin: true,
      description: `Cust ${2000 + i}`, rx: Math.round(rx * 100) / 100, tconts: [{ t: 1, profile: '100M' }], gemports: [{ g: 1, t: 1 }], servicePorts: [{ index: 1, vport: 1, user_vlan: 100, vlan: 100 }], services: [{ name: 'internet', gemport: 1, vlan: 100 }] });
  }
  const models = ['F660', 'F670L', 'F601', 'F612'];
  for (let i = 0; i < 4; i++) state.uncfg.push({ shelf: 1, slot: 2, port: 9 + i, serial: `ZTEGF00D${(0xA0 + i).toString(16).toUpperCase()}00`, model: models[i]! });
}
