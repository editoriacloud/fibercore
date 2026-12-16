/**
 * Huawei SmartAX GPON driver (MA5608T / MA5680T / MA5683T, MA5800-X2/X7/X15/X17).
 * Detection, identity, chassis inventory, ONU list and status, autofind
 * discovery, OLT uptime, GPON profiles, and the ONU lifecycle (provision,
 * delete, enable, disable, reboot) planned by the SDK's Huawei planner.
 */
import {
  cmd, createHuaweiLifecycle, DriverError, huaweiDialect, int,
  type BoardInfo, type CapabilitySet, type DeviceProfile, type OnuConfigSnapshot, type OnuTarget, type ChassisInventory, type CliChannel, type DetectInput, type DetectResult, type DeviceSession,
  type Driver, type DriverManifest, type OnuStatusSample, type PonRef, type PortInfo, type SessionContext,
} from '../../../driver-sdk/src/index.ts';
import { parseAutofind, parseBoards, parseOntDetail, parseOntInfo, parsePorts, parseProfiles, parseServicePorts, parseVersion, toOnuRecord, type HuaweiBoard } from './parse.ts';

const CAPS: CapabilitySet = {
  'detect': { support: 'full' },
  'inventory.read': { support: 'full' },
  'onu.discover': { support: 'full' },
  'onu.status.read': { support: 'full', note: 'From the CLI ONU table; SNMP polling comes with the telemetry module.' },
  'olt.health.read': { support: 'partial', note: 'Uptime only.' },
  'profiles.read': { support: 'full', note: 'GPON line and service profiles.' },
  'onu.provision': { support: 'partial', note: 'SN authentication; tagged flows (service ports with user VLAN translation).' },
  'onu.delete': { support: 'full' },
  'onu.enable': { support: 'full' },
  'onu.disable': { support: 'full' },
  'onu.reboot': { support: 'full' },
  'onu.import': { support: 'full' },
};

export const huaweiManifest: DriverManifest = {
  id: '@fibercore/driver-huawei',
  vendor: 'huawei',
  version: '0.5.0',
  sdk: '^1.2.0',
  transports: ['ssh', 'telnet', 'snmp'],
  detection: {
    sys_object_id_prefixes: ['1.3.6.1.4.1.2011.'],
    sys_descr_patterns: ['MA5[68]\\d\\d', 'Huawei Integrated Access Software'],
    cli_banner_patterns: ['Huawei Integrated Access Software', 'MA5[68]\\d\\d'],
  },
  families: [
    { key: 'ma5800', display_name: 'Huawei MA5800 series', model_patterns: ['^MA58\\d\\d'], technologies: ['gpon', 'xgpon', 'xgspon'], capabilities: CAPS, certification: 'experimental' },
    { key: 'ma5600', display_name: 'Huawei MA5600T/MA5608T/MA5683T', model_patterns: ['^MA56\\d\\d'], technologies: ['gpon'], capabilities: CAPS, certification: 'experimental' },
  ],
  resource_pools: [{ kind: 'onu_id', scope: 'pon', min: 0, max: 127 }, { kind: 'service_port', scope: 'olt', min: 0, max: 65535 }],
};

const MODEL = /\b(MA5[68]\d\d[A-Z]?(?:-X\d+)?)\b/i;

function familyOf(model: string | undefined): string {
  return model && /^MA56/i.test(model) ? 'ma5600' : 'ma5800';
}

export function detectHuawei(input: DetectInput): DetectResult | null {
  const oid = input.sys_object_id?.replace(/^\./, '') ?? '';
  const text = `${input.sys_descr ?? ''}\n${input.cli_banner ?? ''}`;
  const byOid = oid.startsWith('1.3.6.1.4.1.2011.');
  const byText = /Huawei Integrated Access Software|SmartAX/i.test(text);
  const model = MODEL.exec(text)?.[1]?.toUpperCase();
  if (!byOid && !byText && !model) return null;
  let confidence = 0.3;
  if (byOid) confidence += 0.3;
  if (byText) confidence += 0.2;
  if (model) confidence += 0.2;
  const firmware = /\b(V\d{3}R\d{3}C\d{2}(?:SPC\d+)?)\b/.exec(text)?.[1];
  return { confidence: Math.min(1, confidence), family_key: familyOf(model), ...(model ? { model } : {}), ...(firmware ? { firmware } : {}) };
}

const BOARD_PORTS: Record<string, number> = { gpon: 128, xgpon: 128, xgspon: 256, combo_gpon_xgspon: 256, epon: 64, '10g-epon': 128 };

async function readChassis(cli: CliChannel, signal: AbortSignal): Promise<ChassisInventory> {
  const P = { mode: 'privileged' } as const;
  const version = parseVersion(await cli.run(cmd`display version`, P));
  const boards: HuaweiBoard[] = parseBoards(await cli.run(cmd`display board ${int(0, 0, 7, 'frame')}`, P));
  const ports: PortInfo[] = [];
  for (const b of boards) {
    if (signal.aborted) throw new DriverError('timeout', 'cancelled', { retryable: false });
    if (b.kind !== 'pon' && b.kind !== 'uplink') continue;
    if (b.status === 'offline' || b.status === 'fault') continue; // a failed board answers with an error; keep the board, skip its ports
    const text = await cli.run(cmd`display board ${int(0, 0, 7, 'frame')}/${int(b.slot, 0, 31, 'slot')}`, P);
    for (const p of parsePorts(text)) {
      ports.push({
        kind: p.kind, technology: p.technology, frame: 0, slot: b.slot, port: p.port, name: `0/${b.slot}/${p.port}`,
        oper_up: p.oper_up, speed_mbps: p.speed_mbps, max_onus: p.kind === 'pon' ? BOARD_PORTS[p.technology] ?? null : null,
        optical_module: p.optical_module ? {} : null,
      });
    }
  }
  const out: BoardInfo[] = boards.map((b) => ({ frame: 0, slot: b.slot, type: b.type, status: b.status, kind: b.kind, vendor_status: b.vendor_status }));
  return { identity: { ...(version.model ? { model: version.model } : {}), ...(version.firmware ? { firmware: version.firmware + (version.patch ? ` ${version.patch}` : '') } : {}) }, boards: out, ports };
}

export const huaweiDriver: Driver = {
  manifest: huaweiManifest,
  cli_dialect: huaweiDialect,
  detect: detectHuawei,
  async open(ctx: SessionContext): Promise<DeviceSession> {
    const cli = ctx.transports.cli;
    if (!cli) throw new DriverError('unsupported', 'The Huawei driver needs an SSH or Telnet session.', { retryable: false });
    const P = { mode: 'privileged' } as const;
    const version = parseVersion(await cli.run(cmd`display version`, P));
    if (!version.model && !version.firmware) throw new DriverError('parse_error', 'display version did not look like a Huawei SmartAX OLT', { retryable: false });
    const model = version.model ?? 'MA5800';
    const ontInfo = async (pon?: PonRef) => {
      try {
        const all = parseOntInfo(await cli.run(cmd`display ont info ${int(pon?.frame ?? 0, 0, 7, 'frame')} all`, P));
        return pon ? all.filter((o) => o.pon.slot === pon.slot && o.pon.port === pon.port) : all;
      } catch (e) {
        // "Failure: There is no ONT available" is an empty list, not an error.
        if (e instanceof DriverError && e.code === 'command_rejected' && /no ONT|not exist/i.test(String(e.detail?.output ?? ''))) return [];
        throw e;
      }
    };
    const chassis = () => readChassis(cli, ctx.signal);
    const notThere = (e: unknown, re: RegExp) => e instanceof DriverError && e.code === 'command_rejected' && re.test(String(e.detail?.output ?? ''));
    const readOnuConfig = async (t: OnuTarget): Promise<OnuConfigSnapshot> => {
      const fr = int(t.pon.frame, 0, 7, 'frame'), sl = int(t.pon.slot, 0, 31, 'slot'), po = int(t.pon.port, 0, 15, 'port'), id = int(t.onu_id, 0, 255, 'onu_id');
      let detail;
      try { detail = parseOntDetail(await cli.run(cmd`display ont info ${fr} ${sl} ${po} ${id}`, P)); } catch (e) { if (notThere(e, /not exist/i)) return { exists: false, flows: [] }; throw e; }
      if (!detail) return { exists: false, flows: [] };
      let rows: ReturnType<typeof parseServicePorts> = [];
      try { rows = parseServicePorts(await cli.run(cmd`display service-port port ${fr}/${sl}/${po} ont ${id}`, P)); } catch (e) { if (!notThere(e, /no service|not exist/i)) throw e; }
      return {
        exists: true, serial: detail.serial, admin_up: detail.admin_up, online: detail.online,
        ...(detail.line_profile ? { line_profile: detail.line_profile } : {}), ...(detail.service_profile ? { service_profile: detail.service_profile } : {}),
        flows: rows.map((r) => ({ svlan: r.svlan, cvlan: r.cvlan, gemport: r.gemport })),
      };
    };
    const readProfiles = async (): Promise<DeviceProfile[]> => {
      const out: DeviceProfile[] = [];
      for (const [kind, c] of [['line', cmd`display ont-lineprofile gpon all`], ['service', cmd`display ont-srvprofile gpon all`]] as const) {
        try { for (const p of parseProfiles(await cli.run(c, P))) out.push({ kind, device_ref: p.id, name: p.name }); } catch (e) { if (!notThere(e, /not exist|no profile/i)) throw e; }
      }
      return out;
    };
    return {
      capabilities: CAPS,
      identity: { family_key: familyOf(model), model, firmware: version.firmware ?? 'unknown' },
      inventory: {
        readChassis: chassis,
        async readCards() { return (await chassis()).boards; },
        async readPonPorts() {
          return (await chassis()).ports.filter((p) => p.kind === 'pon').map((p) => ({
            pon: { frame: p.frame, slot: p.slot, port: p.port }, technology: p.technology === 'combo_gpon_xgspon' ? 'xgspon' : (p.technology as 'gpon'),
            admin_up: p.admin_up ?? true, oper_up: p.oper_up ?? false, max_onus: p.max_onus ?? 128,
          }));
        },
        async readOnus(pon?: PonRef) { return (await ontInfo(pon)).map(toOnuRecord); },
        readProfiles,
        async readUsedResources() {
          let rows: ReturnType<typeof parseServicePorts> = [];
          try { rows = parseServicePorts(await cli.run(cmd`display service-port all`, P)); } catch (e) { if (!notThere(e, /no service|not exist/i)) throw e; }
          return rows.map((r) => ({ kind: 'service_port', scope_key: 'olt', value: r.index }));
        },
      },
      lifecycle: createHuaweiLifecycle(readOnuConfig),
      discovery: {
        async discover(pon?: PonRef) {
          try {
            const all = parseAutofind(await cli.run(cmd`display ont autofind all`, P));
            return pon ? all.filter((d) => d.pon.frame === pon.frame && d.pon.slot === pon.slot && d.pon.port === pon.port) : all;
          } catch (e) {
            if (e instanceof DriverError && e.code === 'command_rejected' && /do not exist|no ont/i.test(String(e.detail?.output ?? ''))) return [];
            throw e;
          }
        },
      },
      telemetry: {
        async *readOnuStatus(pon?: PonRef): AsyncIterable<OnuStatusSample> {
          for (const o of await ontInfo(pon)) yield { target: { pon: o.pon, onu_id: o.onu_id }, state: o.run_state };
        },
        async readOltHealth() {
          const v = parseVersion(await cli.run(cmd`display version`, P));
          return v.uptime_s === null ? {} : { uptime_s: v.uptime_s };
        },
      },
      async close() { /* the core owns the transport */ },
    };
  },
};
