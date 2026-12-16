/**
 * FiberCore Driver SDK: the contracts between the core and vendor drivers.
 *
 * Reference implementation for Phase 5 (FC-P5-001). Written in TypeScript
 * that Node.js 22+ can run directly (type stripping): no enums, namespaces or
 * parameter properties, and `import type` for type-only imports.
 *
 * Drivers are pure translators. They never touch the database, the queue,
 * the clock or the network on their own. The core gives them a transport
 * and a planning context, and they hand back plans and parsed data.
 */

import type { CliDialect } from './cli-session.ts';

export const SDK_VERSION = '1.2.0';

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export const CAPABILITY_KEYS = [
  'detect',
  'inventory.read',
  'profiles.read',
  'profiles.write',
  'vlans.read',
  'onu.discover',
  'onu.provision',
  'onu.delete',
  'onu.enable',
  'onu.disable',
  'onu.reboot',
  'onu.factory_reset',
  'onu.move',
  'onu.import',
  'onu.status.read',
  'onu.optical.read',
  'onu.traffic.read',
  'onu.uni.read',
  'olt.health.read',
  'pon.stats.read',
  'uplink.stats.read',
  'config.backup',
  'config.restore',
  'events.trap',
  'events.syslog',
  'firmware.olt',
  'firmware.onu',
  'cli.raw',
] as const;

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

/**
 * Why a capability is in a given state. `partial` must explain what is
 * missing, so the UI can grey out exactly that part of a feature.
 */
export interface CapabilityState {
  readonly support: 'full' | 'partial' | 'none';
  readonly note?: string;
  /** Free-form limits, e.g. { max_onus_per_pon: 128, max_gemports: 8 }. */
  readonly limits?: Readonly<Record<string, number | string | boolean>>;
}

export type CapabilitySet = Readonly<Partial<Record<CapabilityKey, CapabilityState>>>;

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export type TransportKind = 'ssh' | 'telnet' | 'snmp' | 'netconf' | 'http';
export type PonTechnology = 'gpon' | 'xgpon' | 'xgspon' | 'epon' | '10g-epon';

export interface DeviceFamily {
  /** Stable family key, e.g. `huawei.ma5800`. */
  readonly key: string;
  readonly display_name: string;
  /** Regexes (source strings) matched against detected model / firmware. */
  readonly model_patterns: readonly string[];
  readonly firmware_patterns?: readonly string[];
  readonly technologies: readonly PonTechnology[];
  /** Capabilities this family declares statically; refined at runtime. */
  readonly capabilities: CapabilitySet;
  /** Support level shown in the public support matrix. */
  readonly certification: 'certified' | 'community' | 'experimental';
}

export interface DetectionRules {
  /** Prefixes of sysObjectID, e.g. `1.3.6.1.4.1.2011.` (Huawei enterprise). */
  readonly sys_object_id_prefixes?: readonly string[];
  readonly sys_descr_patterns?: readonly string[];
  readonly cli_banner_patterns?: readonly string[];
}

export interface DriverManifest {
  /** Package name, stored in inv.olt.driver_id, e.g. `@fibercore/driver-huawei`. */
  readonly id: string;
  readonly vendor: string;
  /** Driver's own semver. */
  readonly version: string;
  /** Semver range of the SDK the driver was built against, e.g. `^1.0.0`. */
  readonly sdk: string;
  readonly families: readonly DeviceFamily[];
  readonly transports: readonly TransportKind[];
  readonly detection: DetectionRules;
  /** JSON Schema for per-OLT driver settings (shown as a form in the UI). */
  readonly settings_schema?: Readonly<Record<string, unknown>>;
  /** Resource pools the driver allocates from (see PlanningContext.allocate). */
  readonly resource_pools?: readonly ResourcePoolSpec[];
}

export interface ResourcePoolSpec {
  /** e.g. `onu_id`, `gemport`, `service_port`, `tcont`. */
  readonly kind: string;
  /** Scope the pool is unique within. */
  readonly scope: 'olt' | 'pon' | 'onu';
  readonly min: number;
  readonly max: number;
}

// ---------------------------------------------------------------------------
// Transports, given to drivers by the core
// ---------------------------------------------------------------------------

export interface CliChannel {
  /** Run one command in the given mode and return cleaned output. */
  run(command: SafeCommand, options?: CliRunOptions): Promise<string>;
}

export interface CliRunOptions {
  /** CLI mode the command must run in, e.g. `config` or `interface gpon 0/1`. */
  readonly mode?: string;
  readonly timeout_ms?: number;
  /** Answer to send if the device asks for a confirmation. Default: refuse. */
  readonly confirm?: 'yes' | 'no' | 'enter';
}

export interface SnmpVarbind {
  readonly oid: string;
  readonly type: 'int' | 'uint' | 'counter32' | 'counter64' | 'gauge' | 'timeticks' | 'octets' | 'oid' | 'ip' | 'null';
  readonly value: string | number | bigint | Uint8Array | null;
}

export interface SnmpChannel {
  get(oids: readonly string[]): Promise<readonly SnmpVarbind[]>;
  /** Bulk walk of a subtree. Implementations use GETBULK and stream pages. */
  walk(root: string, options?: { max_repetitions?: number }): AsyncIterable<SnmpVarbind>;
  set(varbinds: readonly SnmpVarbind[]): Promise<void>;
}

export interface Transports {
  readonly cli?: CliChannel;
  readonly snmp?: SnmpChannel;
}

// ---------------------------------------------------------------------------
// Safe command text (see tokens.ts)
// ---------------------------------------------------------------------------

declare const safeBrand: unique symbol;

/** A command line built only from literals and validated tokens. */
export interface SafeCommand {
  readonly [safeBrand]: 'SafeCommand';
  readonly text: string;
}

// ---------------------------------------------------------------------------
// Driver entry point
// ---------------------------------------------------------------------------

export interface DetectInput {
  readonly sys_object_id?: string;
  readonly sys_descr?: string;
  readonly cli_banner?: string;
}

export interface DetectResult {
  /** 0..1. The registry picks the highest; ties go to `certified` families. */
  readonly confidence: number;
  readonly family_key: string;
  readonly model?: string;
  readonly firmware?: string;
}

export interface SessionContext {
  readonly olt_id: string;
  readonly transports: Transports;
  /** Validated against `manifest.settings_schema`. */
  readonly settings: Readonly<Record<string, unknown>>;
  readonly log: DriverLogger;
  readonly signal: AbortSignal;
}

export interface DriverLogger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
}

export interface Driver {
  readonly manifest: DriverManifest;
  /**
   * SDK 1.1: how this driver's devices talk on SSH/Telnet. The core builds
   * the CLI engine (and its audit trail) from it, so a driver never touches
   * the raw byte stream or the credentials.
   */
  readonly cli_dialect?: CliDialect;
  /** Pure function over already-collected facts; no I/O. */
  detect(input: DetectInput): DetectResult | null;
  open(ctx: SessionContext): Promise<DeviceSession>;
}

// ---------------------------------------------------------------------------
// Device session and its facets. A facet is undefined when unsupported.
// ---------------------------------------------------------------------------

export interface DeviceSession {
  /** Static family capabilities refined by what was detected on the device. */
  readonly capabilities: CapabilitySet;
  readonly identity: DeviceIdentity;
  readonly inventory?: InventoryFacet;
  readonly discovery?: DiscoveryFacet;
  readonly lifecycle?: LifecycleFacet;
  readonly telemetry?: TelemetryFacet;
  readonly config?: ConfigFacet;
  readonly events?: EventsFacet;
  readonly cli?: RawCliFacet;
  close(): Promise<void>;
}

export interface DeviceIdentity {
  readonly family_key: string;
  readonly model: string;
  readonly firmware: string;
  readonly serial?: string;
}

export interface InventoryFacet {
  readCards(): Promise<readonly CardInfo[]>;
  readPonPorts(): Promise<readonly PonPortInfo[]>;
  readOnus(pon?: PonRef): Promise<readonly OnuRecord[]>;
  readProfiles?(): Promise<readonly DeviceProfile[]>;
  readVlans?(): Promise<readonly number[]>;
  /**
   * SDK 1.2: pool values already in use on the device (e.g. service-port
   * indexes created outside FiberCore), so allocation never collides.
   */
  readUsedResources?(): Promise<readonly ResourceUse[]>;
  /**
   * SDK 1.1: the whole chassis in one call (boards of every role, PON and
   * uplink ports, optical modules, identity). Preferred by the core for
   * inventory sync; readCards/readPonPorts remain the minimum.
   */
  readChassis?(): Promise<ChassisInventory>;
}

export interface DiscoveryFacet {
  /** Unprovisioned ONUs currently visible on the PON (autofind / uncfg). */
  discover(pon?: PonRef): Promise<readonly DiscoveredOnu[]>;
}

export interface LifecycleFacet {
  planProvision(intent: ProvisionIntent, ctx: PlanningContext): Promise<Plan>;
  planDelete(target: OnuTarget, ctx: PlanningContext): Promise<Plan>;
  planAction(target: OnuTarget, action: OnuAction, ctx: PlanningContext): Promise<Plan>;
  /** Read back what is configured for one ONU, for verify and drift checks. */
  readOnuConfig(target: OnuTarget): Promise<OnuConfigSnapshot>;
}

export type OnuAction = 'enable' | 'disable' | 'reboot' | 'factory_reset';

export interface TelemetryFacet {
  readOnuStatus?(pon?: PonRef): AsyncIterable<OnuStatusSample>;
  readOptical?(pon?: PonRef): AsyncIterable<OpticalSample>;
  readTraffic?(pon?: PonRef): AsyncIterable<TrafficSample>;
  readOltHealth?(): Promise<OltHealthSample>;
}

export interface ConfigFacet {
  backup(): Promise<ConfigBackup>;
  planRestore?(backup: ConfigBackup, ctx: PlanningContext): Promise<Plan>;
}

export interface EventsFacet {
  decodeTrap?(varbinds: readonly SnmpVarbind[]): DeviceEvent | null;
  decodeSyslog?(line: string): DeviceEvent | null;
}

export interface RawCliFacet {
  /** Only reachable with the `olt:cli` permission (FR-DRV-014); always audited. */
  run(command: SafeCommand, options?: CliRunOptions): Promise<string>;
}

// ---------------------------------------------------------------------------
// Domain values exchanged with drivers
// ---------------------------------------------------------------------------

export interface PonRef {
  readonly frame: number;
  readonly slot: number;
  readonly port: number;
}

export interface OnuTarget {
  readonly pon: PonRef;
  readonly onu_id: number;
  readonly serial: string;
}

export interface CardInfo {
  readonly slot: number;
  readonly type: string;
  readonly status: 'normal' | 'fault' | 'offline' | 'unknown';
  readonly firmware?: string;
}

export type BoardRole = 'control' | 'pon' | 'uplink' | 'power' | 'fan' | 'other';

export interface BoardInfo extends CardInfo {
  readonly frame?: number;
  readonly kind: BoardRole;
  /** The device's own status word, kept for display. */
  readonly vendor_status?: string;
  readonly serial?: string;
  readonly hardware_version?: string;
}

export interface OpticalModuleInfo {
  readonly vendor?: string;
  readonly part_number?: string;
  readonly serial?: string;
  readonly module_type?: string;
  readonly wavelength_nm?: number;
}

export interface PortInfo {
  readonly kind: 'pon' | 'uplink' | 'mgmt';
  readonly technology: PonTechnology | 'combo_gpon_xgspon' | 'ethernet';
  readonly frame: number;
  readonly slot: number;
  readonly port: number;
  /** Device-style name, e.g. "0/1/0". */
  readonly name: string;
  readonly admin_up?: boolean | null;
  readonly oper_up?: boolean | null;
  readonly speed_mbps?: number | null;
  readonly max_onus?: number | null;
  readonly description?: string | null;
  readonly optical_module?: OpticalModuleInfo | null;
}

export interface ChassisInventory {
  readonly identity?: { readonly model?: string; readonly firmware?: string; readonly hardware_version?: string; readonly serial?: string };
  readonly boards: readonly BoardInfo[];
  readonly ports: readonly PortInfo[];
}

export interface PonPortInfo {
  readonly pon: PonRef;
  readonly technology: PonTechnology;
  readonly admin_up: boolean;
  readonly oper_up: boolean;
  readonly max_onus: number;
}

export interface OnuRecord {
  readonly target: OnuTarget;
  readonly model?: string;
  readonly firmware?: string;
  readonly description?: string;
  readonly admin_up: boolean;
  readonly line_profile?: string;
  readonly service_profile?: string;
}

export interface DiscoveredOnu {
  readonly pon: PonRef;
  readonly serial: string;
  readonly model?: string;
  readonly firmware?: string;
  readonly password?: string;
  readonly loid?: string;
}

export interface DeviceProfile {
  readonly kind: 'line' | 'service' | 'traffic' | 'dba' | 'onu_type';
  readonly device_ref: string;
  readonly name: string;
}

export type OnuOperState = 'online' | 'offline' | 'los' | 'dying_gasp' | 'power_off' | 'unknown';

export interface OnuStatusSample {
  readonly target: Pick<OnuTarget, 'pon' | 'onu_id'>;
  readonly state: OnuOperState;
  readonly last_change?: string;
  readonly last_down_cause?: string;
}

export interface OpticalSample {
  readonly target: Pick<OnuTarget, 'pon' | 'onu_id'>;
  /** dBm. Null when the device reports "no value" (e.g. ONU offline). */
  readonly onu_rx_dbm: number | null;
  readonly onu_tx_dbm?: number | null;
  readonly olt_rx_dbm?: number | null;
  readonly temperature_c?: number | null;
  readonly voltage_v?: number | null;
  readonly bias_ma?: number | null;
  readonly distance_m?: number | null;
}

export interface TrafficSample {
  readonly target: Pick<OnuTarget, 'pon' | 'onu_id'>;
  /** Raw monotonic counters; the core turns them into rates. */
  readonly rx_octets: bigint;
  readonly tx_octets: bigint;
}

export interface OltHealthSample {
  readonly cpu_percent?: number;
  readonly memory_percent?: number;
  readonly temperature_c?: number;
  readonly uptime_s?: number;
}

export interface ConfigBackup {
  readonly format: 'text' | 'binary';
  readonly content: Uint8Array;
  /** Lines the core must strip before diffing (timestamps, counters). */
  readonly volatile_patterns?: readonly string[];
}

export interface DeviceEvent {
  readonly kind: 'onu.online' | 'onu.offline' | 'onu.dying_gasp' | 'onu.los' | 'pon.los' | 'olt.card_fault' | 'config.changed' | 'other';
  readonly target?: Partial<OnuTarget>;
  readonly severity: 'info' | 'warning' | 'minor' | 'major' | 'critical';
  readonly occurred_at?: string;
  readonly raw: string;
}

// ---------------------------------------------------------------------------
// Provisioning intent: vendor-neutral, resolved by the core from the
// service catalogue before it reaches a driver.
// ---------------------------------------------------------------------------

export interface ProvisionIntent {
  readonly target: Omit<OnuTarget, 'onu_id'> & { readonly onu_id?: number };
  readonly auth: { readonly method: 'sn' | 'password' | 'sn_password' | 'loid'; readonly password?: string; readonly loid?: string };
  readonly description?: string;
  /** ONU type known to the device (Huawei ont-type / ZTE onu type). */
  readonly onu_type?: string;
  readonly service: ResolvedService;
}

export interface ResolvedService {
  /** Device-side profile references when the operator uses OLT profiles. */
  readonly line_profile?: string;
  readonly service_profile?: string;
  readonly flows: readonly ServiceFlow[];
}

export interface ServiceFlow {
  /** Logical name, e.g. `internet`, `voip`, `iptv`, `mgmt`. */
  readonly name: string;
  readonly mode: 'routing' | 'bridging';
  /** VLAN on the OLT uplink side. */
  readonly svlan: number;
  /** VLAN on the ONU/user side (single-tag); absent for untagged. */
  readonly cvlan?: number;
  readonly gemport?: number;
  readonly tcont?: number;
  readonly upstream_kbps?: number;
  readonly downstream_kbps?: number;
  readonly uni_ports?: readonly number[];
}

export interface OnuConfigSnapshot {
  readonly exists: boolean;
  readonly serial?: string;
  readonly admin_up?: boolean;
  readonly line_profile?: string;
  readonly service_profile?: string;
  readonly flows: readonly Pick<ServiceFlow, 'svlan' | 'cvlan' | 'gemport'>[];
  readonly online?: boolean;
}

// ---------------------------------------------------------------------------
// Plans: serializable, reviewable, resumable.
// ---------------------------------------------------------------------------

export type PlanAction =
  | { readonly type: 'cli'; readonly mode?: string; readonly commands: readonly SafeCommand[]; readonly confirm?: 'yes' | 'no' | 'enter' }
  | { readonly type: 'snmp.set'; readonly varbinds: readonly SnmpVarbind[] }
  | { readonly type: 'driver'; readonly op: string; readonly args: Readonly<Record<string, unknown>> };

export interface PlanStep {
  /** Unique within the plan; stable across re-planning for resume. */
  readonly id: string;
  readonly description: string;
  readonly action: PlanAction;
  /** Undo for this step, run in reverse order if a later step fails. */
  readonly compensation?: PlanAction;
  /**
   * True if running the step twice leaves the device in the same state. The
   * executor only re-runs a step after a crash if it is idempotent; otherwise
   * it reads back device state first (see executor.ts).
   */
  readonly idempotent: boolean;
}

export interface Plan {
  readonly kind: 'onu.provision' | 'onu.delete' | `onu.${OnuAction}` | 'config.restore';
  readonly olt_id: string;
  readonly steps: readonly PlanStep[];
  /** Resources the planner reserved; released if the plan is discarded. */
  readonly allocations: readonly Allocation[];
  /** What a successful apply should leave behind; checked by verify. */
  readonly expect?: Partial<OnuConfigSnapshot>;
  /** Set when the ONU being offline is acceptable (pre-provisioning). */
  readonly allow_offline?: boolean;
}

export interface Allocation {
  readonly kind: string;
  readonly scope_key: string;
  readonly value: number;
}

/** A pool value the device already uses (SDK 1.2). */
export interface ResourceUse { readonly kind: string; readonly scope_key: string; readonly value: number }

export interface PlanningContext {
  readonly olt_id: string;
  /** Reserves the lowest free value in a pool; backed by prov.resource_allocation. */
  allocate(kind: string, scope_key: string, preferred?: number): Promise<number>;
  /** Device facts the core already knows (profiles, used ids) to avoid round trips. */
  readonly known: {
    readonly used_onu_ids?: ReadonlyMap<string, ReadonlySet<number>>;
    readonly profiles?: readonly DeviceProfile[];
  };
}

// ---------------------------------------------------------------------------
// Errors: drivers throw these; the core maps them to RFC 9457 problems.
// ---------------------------------------------------------------------------

export type DriverErrorCode =
  | 'device_unreachable'
  | 'auth_failed'
  | 'timeout'
  | 'command_rejected'
  | 'unsupported'
  | 'invalid_parameter'
  | 'resource_exhausted'
  | 'parse_error'
  | 'device_busy'
  | 'verify_failed';

export class DriverError extends Error {
  readonly code: DriverErrorCode;
  /** True if the same request may succeed later without changes. */
  readonly retryable: boolean;
  readonly detail?: Readonly<Record<string, unknown>>;

  constructor(code: DriverErrorCode, message: string, options?: { retryable?: boolean; detail?: Record<string, unknown>; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DriverError';
    this.code = code;
    this.retryable = options?.retryable ?? (code === 'device_unreachable' || code === 'timeout' || code === 'device_busy');
    this.detail = options?.detail;
  }
}

/**
 * How the brief's 16 driver methods map onto the capability model. Exported
 * so docs and the conformance suite can check that nothing was dropped.
 */
export const BRIEF_METHOD_MAP = {
  connect: 'Driver.open',
  disconnect: 'DeviceSession.close',
  execute: 'RawCliFacet.run (cli.raw)',
  discoverONU: 'DiscoveryFacet.discover (onu.discover)',
  provisionONU: 'LifecycleFacet.planProvision → PlanExecutor (onu.provision)',
  deleteONU: 'LifecycleFacet.planDelete → PlanExecutor (onu.delete)',
  enableONU: "LifecycleFacet.planAction('enable') (onu.enable)",
  disableONU: "LifecycleFacet.planAction('disable') (onu.disable)",
  rebootONU: "LifecycleFacet.planAction('reboot') (onu.reboot)",
  factoryReset: "LifecycleFacet.planAction('factory_reset') (onu.factory_reset)",
  readSignal: 'TelemetryFacet.readOptical (onu.optical.read)',
  readTraffic: 'TelemetryFacet.readTraffic (onu.traffic.read)',
  backup: 'ConfigFacet.backup (config.backup)',
  restore: 'ConfigFacet.planRestore → PlanExecutor (config.restore)',
  detectFirmware: 'Driver.detect + DeviceSession.identity (detect)',
  capabilities: 'DeviceSession.capabilities',
} as const;
