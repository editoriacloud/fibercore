/**
 * Module 5: driver runtime (FC-P8-005). Registry of bundled drivers, SSH /
 * Telnet / SNMP transports, managed sessions with device-command audit,
 * connection tests, OLT sync jobs and the scheduled sync.
 */
import { recordCommand, replayCommand, RECORD_HELP, REPLAY_HELP } from './record.ts';
import { dirname, join, resolve } from 'node:path';
import type { FcModule } from '../../platform/modules.ts';
import { enqueue } from '../../platform/jobs.ts';
import { registry } from './registry.ts';
import { driverRoutes } from './routes.ts';
import { scheduleSyncs, SEALED_TEST_INPUT, syncOlt, testConnection } from './service.ts';
import { defaultHuaweiState, defaultZteState, type HuaweiSimState, type ZteSimState } from './sdk.ts';
import { persistentHostKey, startSimulator, startZteSimulator } from './simulator-server.ts';

export { DriverRegistry, registry } from './registry.ts';
export { connect, type Target } from './runtime.ts';


export const driversModule: FcModule = {
  name: 'drivers',
  sealed: { columns: [SEALED_TEST_INPUT] },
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
    'driver-record': { noDatabase: true, help: RECORD_HELP, run: (_ctx, args) => recordCommand(args) },
    'driver-replay': { noDatabase: true, help: REPLAY_HELP, run: (_ctx, args) => replayCommand(args) },
    'simulate-olt': {
      noDatabase: true,
      help: 'Run a simulated OLT on SSH (and Telnet) for trying FiberCore without hardware: simulate-olt [--vendor huawei|zte] [--ssh-port 2222] [--telnet-port 2323] [--host 127.0.0.1] [--user admin] [--password admin] [--onus N] [--olts N] [--chaos] [--key-dir DIR] [--new-host-key]. --vendor zte runs a ZTE ZXA10 C320 instead of a Huawei MA5800. --onus adds N ONUs (a few LOS, offline or weak) and 4 waiting for authorization; --olts runs N OLTs on consecutive ports from --ssh-port (and --telnet-port), with serial numbers unique across them, for load tests; --chaos changes one ONU\'s state on each OLT every 15 s. The SSH host key is kept per port in FC_DATA_DIR/simulator (or --key-dir), so a restarted simulator is the same device; --new-host-key replaces it, as after a controller swap.',
      async run(_ctx, args) {
        const arg = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
        const vendor = arg('vendor') ?? 'huawei';
        if (vendor !== 'huawei' && vendor !== 'zte') { process.stderr.write('--vendor must be huawei or zte\n'); return 64; }
        const extra = Math.max(0, Math.min(4000, Number(arg('onus') ?? 0) || 0));
        const count = Math.max(1, Math.min(1000, Number(arg('olts') ?? 1) || 1));
        const sshPort = Number(arg('ssh-port') ?? 2222);
        const telnetBase = arg('telnet-port') ? Number(arg('telnet-port')) : null;
        const keyDir = arg('key-dir') ?? resolve(dirname(process.argv[1] ?? '.'), process.env.FC_DATA_DIR ?? 'data', 'simulator');
        const sims: { sim: { sshPort: number; telnetPort: number | null; close(): Promise<void> }; flip: () => void }[] = [];
        let created = 0;
        for (let k = 0; k < count; k++) {
          const key = persistentHostKey(join(keyDir, `ssh_host_rsa_${sshPort + k}.pem`), args.includes('--new-host-key'));
          if (key.created) created++;
          const net = {
            host: arg('host') ?? '127.0.0.1', sshPort: sshPort + k, telnetPort: telnetBase === null ? null : telnetBase + k,
            username: arg('user') ?? 'admin', password: arg('password') ?? 'admin', hostKey: key.pem,
          };
          sims.push(vendor === 'zte' ? await startZte(net, extra, k) : await startHuawei(net, extra, k));
        }
        const chaos = args.includes('--chaos') ? setInterval(() => { for (const s of sims) s.flip(); }, 15_000) : null;
        const first = sims[0]!.sim;
        const model = vendor === 'zte' ? 'ZTE C320' : 'Huawei MA5800';
        const ports = count === 1 ? `ssh port ${first.sshPort}${first.telnetPort ? `, telnet port ${first.telnetPort}` : ''}` : `${count} OLTs on ssh ports ${sshPort}–${sshPort + count - 1}${telnetBase === null ? '' : `, telnet ports ${telnetBase}–${telnetBase + count - 1}`}`;
        process.stdout.write(`simulated OLT ready (${model}): ${ports} (user ${arg('user') ?? 'admin'}), ${created ? `${created} new` : 'kept'} host key${count === 1 ? '' : 's'} in ${keyDir}. Ctrl-C to stop.\n`);
        await new Promise<void>((r) => { process.once('SIGINT', r); process.once('SIGTERM', r); });
        if (chaos) clearInterval(chaos);
        await Promise.all(sims.map((s) => s.sim.close()));
        return 0;
      },
    },
  },
};

type SimNet = { host: string; sshPort: number; telnetPort: number | null; username: string; password: string; hostKey: string };

/** One simulated Huawei OLT; `k` is its place in a fleet, which keeps serial numbers unique across the fleet. */
async function startHuawei(net: SimNet, onus: number, k: number) {
  const state = defaultHuaweiState();
  if (onus) populate(state, onus, k);
  const sim = await startSimulator({ ...net, state });
  const flip = () => {
    const o = state.onus[Math.floor(Math.random() * state.onus.length)];
    if (!o) return;
    o.state = o.state === 'online' ? (Math.random() < 0.5 ? 'LOS' : 'offline') : 'online';
    if (o.state !== 'online') o.down_cause = o.state === 'LOS' ? 'LOS' : 'dying-gasp';
  };
  return { sim, flip };
}

/** One simulated ZTE OLT (see startHuawei). */
async function startZte(net: SimNet, onus: number, k: number) {
  const state = defaultZteState();
  if (onus) populateZte(state, onus, k);
  const sim = await startZteSimulator({ ...net, state });
  const flip = () => {
    const o = state.onus[Math.floor(Math.random() * state.onus.length)];
    if (o) o.phase = o.phase === 'working' ? (Math.random() < 0.5 ? 'LOS' : 'DyingGasp') : 'working';
  };
  return { sim, flip };
}

/** Eight hex digits of a simulated serial: ONU `i` of fleet member `k` (k = 0 keeps the single-OLT serials). */
const serialHex = (k: number, i: number) => (0x10000000 + k * 0x10000 + i).toString(16).toUpperCase().slice(-8);
/** Serial suffix of the ONUs waiting for authorization: unique per fleet member. */
const waitingHex = (k: number, i: number, single: string) => (k === 0 ? single : `F${k.toString(16).toUpperCase().padStart(5, '0')}${(0xA0 + i).toString(16).toUpperCase()}`);

/** Deterministic demo fleet: ONUs spread over slots 1–2, mostly online, some LOS, offline or weak; plus ONUs waiting for authorization. */
function populate(state: HuaweiSimState, n: number, k = 0) {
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
    const serial = `48575443${serialHex(k, i)}`;
    state.onus.push({ slot, port, onu_id: id, serial, state: st, rx: Math.round(rx * 100) / 100, description: `Cust ${2000 + i}`, ...(st === 'offline' ? { down_cause: 'dying-gasp' } : {}) });
  }
  for (const b of state.boards) if (b.ports) for (const p of b.ports) if (p.type === 'GPON') p.state = 'Online';
  const models = ['EG8145V5', 'HG8245H', 'EG8141A5', 'HG8310M'];
  for (let i = 0; i < 4; i++) state.autofind.push({ slot: 2, port: i, serial: `48575443${waitingHex(k, i, `F00D${(0xA0 + i).toString(16).toUpperCase()}00`.slice(0, 8))}`, equipment: models[i]!, software: 'V5R020C00S100' });
}

/** Deterministic ZTE demo fleet: ONUs over the GPON cards' ports from ONU id 1, mostly working, some LOS, dying gasp or weak; plus unconfigured ONUs. */
function populateZte(state: ZteSimState, n: number, k = 0) {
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
    state.onus.push({ shelf: 1, slot, port, onu_id: id, serial: `ZTEG${serialHex(k, i)}`, type: types[i % types.length]!, phase, admin: true,
      description: `Cust ${2000 + i}`, rx: Math.round(rx * 100) / 100, tconts: [{ t: 1, profile: '100M' }], gemports: [{ g: 1, t: 1 }], servicePorts: [{ index: 1, vport: 1, user_vlan: 100, vlan: 100 }], services: [{ name: 'internet', gemport: 1, vlan: 100 }] });
  }
  const models = ['F660', 'F670L', 'F601', 'F612'];
  for (let i = 0; i < 4; i++) state.uncfg.push({ shelf: 1, slot: 2, port: 9 + i, serial: `ZTEG${waitingHex(k, i, `F00D${(0xA0 + i).toString(16).toUpperCase()}00`)}`, model: models[i]! });
}
