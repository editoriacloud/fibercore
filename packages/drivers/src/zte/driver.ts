/**
 * ZTE ZXA10 GPON driver (C300/C320 and C600/C650/C620, D155): detection,
 * identity, cards and ports, ONU list and status with the down cause,
 * unconfigured-ONU discovery, ONU and OLT receive power, uptime, T-CONT
 * profiles and ONU types, configuration backup, and the ONU lifecycle
 * (provision, delete, enable, disable, reboot) planned by ./plan.ts.
 */
import {
  cmd, DriverError, zteDialect, zteName,
  type CapabilitySet, type ChassisInventory, type CliChannel, type DetectInput, type DetectResult, type DeviceProfile, type DeviceSession, type Driver, type DriverManifest,
  type OnuConfigSnapshot, type OnuStatusSample, type OnuTarget, type OpticalSample, type PonRef, type PortInfo, type SessionContext,
} from '../../../driver-sdk/src/index.ts';
import { downState, opticalSamples, parseBaseinfo, parseCards, parseDetail, parseNames, parseOnuConfig, parseOnuState, parsePower, parseUncfg, parseVersion, type ZteOnuBase, type ZteOnuState } from './parse.ts';
import { createZteLifecycle, ZTE_NAMING, ZTE_ONU_ID, zteNames } from './plan.ts';

const CAPS: CapabilitySet = {
  'detect': { support: 'full' },
  'inventory.read': { support: 'full', note: 'Cards and their ports; a PON port is reported up while its card is in service.' },
  'onu.discover': { support: 'full', note: 'Unconfigured ONUs with their model.' },
  'onu.status.read': { support: 'full', note: 'Phase state (working, LOS, dying gasp, offline); the down cause is read for ONUs that are offline.' },
  'onu.optical.read': { support: 'partial', note: 'ONU Rx and OLT Rx per ONU.' },
  'olt.health.read': { support: 'partial', note: 'Uptime only.' },
  'profiles.read': { support: 'full', note: 'T-CONT profiles (used as line profiles) and ONU types.' },
  'onu.provision': { support: 'partial', note: 'SN authentication with an ONU type; tagged flows (T-CONT, GEM port, service port with VLAN translation, ONU service and UNI VLAN).' },
  'onu.delete': { support: 'full' },
  'onu.enable': { support: 'full' },
  'onu.disable': { support: 'full' },
  'onu.reboot': { support: 'full' },
  'onu.import': { support: 'full' },
  'config.backup': { support: 'full', note: 'Text of show running-config; the "! Time:" line is ignored when comparing.' },
};

export const zteManifest: DriverManifest = {
  id: '@fibercore/driver-zte',
  vendor: 'zte',
  version: '0.1.0',
  sdk: '^1.2.0',
  transports: ['ssh', 'telnet', 'snmp'],
  detection: {
    sys_object_id_prefixes: ['1.3.6.1.4.1.3902.'],
    sys_descr_patterns: ['ZXA10', 'ZXAN'],
    cli_banner_patterns: ['ZXAN', 'ZTE Corporation'],
  },
  families: [
    { key: 'c300', display_name: 'ZTE ZXA10 C300/C320', model_patterns: ['^C3[02]0'], technologies: ['gpon'], capabilities: CAPS, certification: 'experimental' },
    { key: 'c600', display_name: 'ZTE ZXA10 C600/C650/C620', model_patterns: ['^C6\\d0'], technologies: ['gpon', 'xgspon'], capabilities: CAPS, certification: 'experimental' },
  ],
  settings_schema: {
    type: 'object', additionalProperties: true,
    properties: { default_onu_type: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.\\-/]{0,63}$', description: 'ONU type used when the ONU model names none for ZTE, e.g. ZTE-F660 (D156).' } },
  },
  resource_pools: [{ kind: 'onu_id', scope: 'pon', min: ZTE_ONU_ID.min, max: ZTE_ONU_ID.max }],
};

const MODEL = /\b(C(?:3[02]0|6[0-5]0))\b/i;

function familyOf(model: string | undefined | null): 'c300' | 'c600' {
  return model && /^C6/i.test(model) ? 'c600' : 'c300';
}

export function detectZte(input: DetectInput): DetectResult | null {
  const oid = input.sys_object_id?.replace(/^\./, '') ?? '';
  const text = `${input.sys_descr ?? ''}\n${input.cli_banner ?? ''}`;
  const byOid = oid.startsWith('1.3.6.1.4.1.3902.');
  const byText = /ZXA10|ZXAN|ZTE Corporation/i.test(text);
  // "C320" alone is too common a string to claim a device on.
  if (!byOid && !byText) return null;
  const model = MODEL.exec(text)?.[1]?.toUpperCase();
  let confidence = 0.3;
  if (byOid) confidence += 0.3;
  if (byText) confidence += 0.2;
  if (model) confidence += 0.2;
  const firmware = /\bV\d+\.\d+\.\d+\b/.exec(text)?.[0];
  return { confidence: Math.min(1, confidence), family_key: familyOf(model), ...(model ? { model } : {}), ...(firmware ? { firmware } : {}) };
}

/** "No related information to show" and "does not exist" mean an empty answer, not a failure. */
const empty = (e: unknown) => e instanceof DriverError && e.code === 'command_rejected' && /No related information|does not exist/i.test(String(e.detail?.output ?? ''));
async function orEmpty(p: Promise<string>): Promise<string> {
  try { return await p; } catch (e) { if (empty(e)) return ''; throw e; }
}

interface ZteOnu extends ZteOnuState { onu_type: string; serial: string }

export const zteDriver: Driver = {
  manifest: zteManifest,
  cli_dialect: zteDialect,
  detect: detectZte,
  async open(ctx: SessionContext): Promise<DeviceSession> {
    const cli: CliChannel | undefined = ctx.transports.cli;
    if (!cli) throw new DriverError('unsupported', 'The ZTE driver needs an SSH or Telnet session.', { retryable: false });
    const P = { mode: 'privileged' } as const;
    const version = parseVersion(await cli.run(cmd`show version`, P));
    if (!version.model && !version.firmware) throw new DriverError('parse_error', 'show version did not look like a ZTE ZXA10 OLT', { retryable: false });
    const family = familyOf(version.model);
    const naming = ZTE_NAMING[family];
    const names = zteNames(naming);
    const oltName = (p: PonRef) => zteName(names.olt(p));
    const onuName = (p: PonRef, id: number) => zteName(names.onu(p, id));
    const defaultType = typeof ctx.settings.default_onu_type === 'string' && ctx.settings.default_onu_type ? ctx.settings.default_onu_type : undefined;

    const onus = async (pon?: PonRef): Promise<ZteOnu[]> => {
      const st = parseOnuState(await orEmpty(cli.run(pon ? cmd`show gpon onu state ${oltName(pon)}` : cmd`show gpon onu state`, P)));
      const base = new Map<string, ZteOnuBase>();
      for (const b of parseBaseinfo(await orEmpty(cli.run(pon ? cmd`show gpon onu baseinfo ${oltName(pon)}` : cmd`show gpon onu baseinfo`, P)))) base.set(`${b.pon.frame}/${b.pon.slot}/${b.pon.port}:${b.onu_id}`, b);
      return st.map((s) => { const b = base.get(`${s.pon.frame}/${s.pon.slot}/${s.pon.port}:${s.onu_id}`); return { ...s, onu_type: b?.onu_type ?? '', serial: b?.serial ?? '' }; });
    };

    const chassis = async (): Promise<ChassisInventory> => {
      const cards = parseCards(await cli.run(cmd`show card`, P));
      const ports: PortInfo[] = [];
      for (const c of cards) {
        if (c.kind !== 'pon' && c.kind !== 'uplink') continue;
        if (c.status === 'offline' || c.status === 'fault') continue; // keep the card, skip its ports
        for (let p = 1; p <= c.ports; p++) {
          const pon = { frame: c.shelf, slot: c.slot, port: p };
          ports.push(c.kind === 'pon'
            ? { kind: 'pon', technology: 'gpon', ...pon, name: names.olt(pon), oper_up: c.status === 'normal', max_onus: ZTE_ONU_ID.max, optical_module: null }
            : { kind: 'uplink', technology: 'ethernet', ...pon, name: `${c.type.toLowerCase().startsWith('x') ? 'xgei' : 'gei'}_${c.shelf}/${c.slot}/${p}`, oper_up: null, speed_mbps: null });
        }
      }
      return {
        identity: { ...(version.model ? { model: version.model } : {}), ...(version.firmware ? { firmware: version.firmware } : {}) },
        boards: cards.map((c) => ({ frame: c.shelf, slot: c.slot, type: c.type, status: c.status, kind: c.kind, vendor_status: c.vendor_status, ...(c.firmware ? { firmware: c.firmware } : {}) })),
        ports,
      };
    };

    const readOnuConfig = async (t: OnuTarget): Promise<OnuConfigSnapshot> => {
      const name = onuName(t.pon, t.onu_id);
      let detail;
      try { detail = parseDetail(await cli.run(cmd`show gpon onu detail-info ${name}`, P)); } catch (e) { if (empty(e)) return { exists: false, flows: [] }; throw e; }
      if (!detail) return { exists: false, flows: [] };
      const conf = parseOnuConfig(await orEmpty(cli.run(cmd`show running-config interface ${name}`, P)));
      return { exists: true, serial: detail.serial, admin_up: detail.admin_up, online: detail.online, ...(conf.tcont_profile ? { line_profile: conf.tcont_profile } : {}), flows: conf.flows };
    };

    const readProfiles = async (): Promise<DeviceProfile[]> => [
      ...parseNames(await orEmpty(cli.run(cmd`show gpon profile tcont`, P)), /Profile name/).map((n) => ({ kind: 'line' as const, device_ref: n, name: n })),
      ...parseNames(await orEmpty(cli.run(cmd`show onu-type gpon`, P)), /ONU type name/).map((n) => ({ kind: 'onu_type' as const, device_ref: n, name: n })),
    ];

    return {
      capabilities: CAPS,
      identity: { family_key: family, model: version.model ?? (family === 'c600' ? 'C600' : 'C300'), firmware: version.firmware ?? 'unknown' },
      inventory: {
        readChassis: chassis,
        async readCards() { return (await chassis()).boards; },
        async readPonPorts() {
          return (await chassis()).ports.filter((p) => p.kind === 'pon').map((p) => ({ pon: { frame: p.frame, slot: p.slot, port: p.port }, technology: 'gpon' as const, admin_up: true, oper_up: p.oper_up ?? false, max_onus: p.max_onus ?? ZTE_ONU_ID.max }));
        },
        async readOnus(pon?: PonRef) {
          return (await onus(pon)).map((o) => ({ target: { pon: o.pon, onu_id: o.onu_id, serial: o.serial }, admin_up: o.admin_up, ...(o.onu_type ? { model: o.onu_type } : {}) }));
        },
        readProfiles,
        async readUsedResources() {
          // ONU ids on every PON, including ONUs configured outside FiberCore (D153).
          return (await onus()).map((o) => ({ kind: 'onu_id', scope_key: `${o.pon.frame}/${o.pon.slot}/${o.pon.port}`, value: o.onu_id }));
        },
      },
      lifecycle: createZteLifecycle(naming, readOnuConfig, defaultType ? { onu_type: defaultType } : {}),
      discovery: {
        async discover(pon?: PonRef) {
          const all = parseUncfg(await orEmpty(cli.run(cmd`show pon onu uncfg`, P)));
          return pon ? all.filter((d) => d.pon.frame === pon.frame && d.pon.slot === pon.slot && d.pon.port === pon.port) : all;
        },
      },
      config: {
        async backup() {
          const text = await cli.run(cmd`show running-config`, P);
          return { format: 'text' as const, content: new TextEncoder().encode(text), volatile_patterns: ['^! Time:'] };
        },
      },
      telemetry: {
        async *readOnuStatus(pon?: PonRef): AsyncIterable<OnuStatusSample> {
          // The phase state already says LOS or dying gasp; for plain "offline" the cause is in the ONU's history (at most 64 per round).
          let details = 0;
          for (const o of await onus(pon)) {
            if (o.state !== 'offline' || details >= 64) { yield { target: { pon: o.pon, onu_id: o.onu_id }, state: o.state }; continue; }
            details++;
            const d = parseDetail(await orEmpty(cli.run(cmd`show gpon onu detail-info ${onuName(o.pon, o.onu_id)}`, P)));
            yield { target: { pon: o.pon, onu_id: o.onu_id }, state: downState(d?.last_down_cause), ...(d?.last_down_cause ? { last_down_cause: d.last_down_cause } : {}) };
          }
        },
        async *readOptical(pon?: PonRef): AsyncIterable<OpticalSample> {
          const byPon = new Map<string, { pon: PonRef; ids: number[] }>();
          for (const o of await onus(pon)) {
            const k = `${o.pon.frame}/${o.pon.slot}/${o.pon.port}`;
            const e = byPon.get(k) ?? { pon: o.pon, ids: [] };
            if (o.state === 'online') e.ids.push(o.onu_id);
            else yield { target: { pon: o.pon, onu_id: o.onu_id }, onu_rx_dbm: null };
            byPon.set(k, e);
          }
          for (const { pon: p, ids } of byPon.values()) {
            if (!ids.length) continue;
            const onuRx = parsePower(await orEmpty(cli.run(cmd`show pon power onu-rx ${oltName(p)}`, P)));
            const oltRx = parsePower(await orEmpty(cli.run(cmd`show pon power olt-rx ${oltName(p)}`, P)));
            yield* opticalSamples(p, ids, onuRx, oltRx);
          }
        },
        async readOltHealth() {
          const v = parseVersion(await cli.run(cmd`show version`, P));
          return v.uptime_s === null ? {} : { uptime_s: v.uptime_s };
        },
      },
      async close() { /* the core owns the transport */ },
    };
  },
};
