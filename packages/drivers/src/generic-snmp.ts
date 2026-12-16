/**
 * Fallback for any SNMP-managed OLT that no vendor driver claims. It gives
 * reachability, identity (sysDescr/sysObjectID) and uptime, so every OLT can
 * be added and watched before its vendor driver exists. It never writes.
 */
import { DriverError, type CapabilitySet, type DetectInput, type DetectResult, type DeviceSession, type Driver, type SessionContext } from '../../driver-sdk/src/index.ts';

const CAPS: CapabilitySet = { 'detect': { support: 'full' }, 'olt.health.read': { support: 'partial', note: 'Uptime only (MIB-II).' } };
export const SYS = { descr: '1.3.6.1.2.1.1.1.0', objectId: '1.3.6.1.2.1.1.2.0', upTime: '1.3.6.1.2.1.1.3.0', name: '1.3.6.1.2.1.1.5.0' } as const;

const text = (v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : v == null ? '' : String(v));

export const genericSnmpDriver: Driver = {
  manifest: {
    id: '@fibercore/driver-generic-snmp', vendor: 'generic', version: '0.5.0', sdk: '^1.1.0', transports: ['snmp'], detection: {},
    families: [{ key: 'generic', display_name: 'Any SNMP device (identity and uptime only)', model_patterns: ['.*'], technologies: [], capabilities: CAPS, certification: 'community' }],
  },
  detect(input: DetectInput): DetectResult | null {
    if (!input.sys_object_id && !input.sys_descr) return null;
    return { confidence: 0.05, family_key: 'generic', ...(input.sys_descr ? { model: input.sys_descr.split(/\r?\n/)[0]!.slice(0, 100) } : {}) };
  },
  async open(ctx: SessionContext): Promise<DeviceSession> {
    const snmp = ctx.transports.snmp;
    if (!snmp) throw new DriverError('unsupported', 'The generic driver needs SNMP credentials.', { retryable: false });
    const [descr] = await snmp.get([SYS.descr]);
    const d = text(descr?.value);
    return {
      capabilities: CAPS,
      identity: { family_key: 'generic', model: d.split(/\r?\n/)[0]!.slice(0, 100) || 'unknown', firmware: 'unknown' },
      telemetry: {
        async readOltHealth() {
          const [up] = await snmp.get([SYS.upTime]);
          const ticks = Number(up?.value ?? NaN);
          return Number.isFinite(ticks) ? { uptime_s: Math.floor(ticks / 100) } : {};
        },
      },
      async close() {},
    };
  },
};
