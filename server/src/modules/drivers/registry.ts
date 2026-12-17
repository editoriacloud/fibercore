/**
 * Driver registry (FC-P5-001 §4–5). Holds the bundled drivers, refuses ones
 * built for another SDK major, runs every driver's pure detect() on the same
 * facts and picks the highest confidence (ties → the more certified family).
 */
import { Ajv, type ValidateFunction } from 'ajv';
import { BUNDLED_DRIVERS, SDK_VERSION, type DetectInput, type DetectResult, type Driver } from './sdk.ts';

const RANK = { certified: 3, community: 2, experimental: 1 } as const;

/** Minimal caret-range check: "^1.1.0" accepts 1.x.y ≥ 1.1.0. */
export function sdkSatisfies(range: string, version = SDK_VERSION): boolean {
  const m = /^\^?(\d+)\.(\d+)\.(\d+)$/.exec(range.trim());
  const v = version.split('.').map(Number) as [number, number, number];
  if (!m) return false;
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (v[0] !== maj) return false;
  return v[1] > min || (v[1] === min && v[2] >= pat);
}

export interface Detection { driver: Driver; result: DetectResult; certification: string }

export class DriverRegistry {
  private readonly drivers = new Map<string, Driver>();
  readonly refused: { id: string; reason: string }[] = [];

  constructor(drivers: readonly Driver[]) {
    for (const d of drivers) {
      if (!sdkSatisfies(d.manifest.sdk)) { this.refused.push({ id: d.manifest.id, reason: `needs SDK ${d.manifest.sdk}, this server has ${SDK_VERSION}` }); continue; }
      if (this.drivers.has(d.manifest.id)) throw new Error(`duplicate driver ${d.manifest.id}`);
      this.drivers.set(d.manifest.id, d);
    }
  }

  get(id: string): Driver | undefined { return this.drivers.get(id); }

  private readonly settingsCheck = new Map<string, ValidateFunction | null>();
  private readonly ajv = new Ajv({ allErrors: true, strict: false });

  /**
   * Problems with an OLT's driver settings against the driver's `settings_schema`,
   * as { path, message } (paths under /driver_settings). An unknown driver or one
   * without a schema accepts any object: the driver checks what it uses.
   */
  checkSettings(driverId: string | null, settings: unknown): { path: string; message: string }[] {
    const d = driverId ? this.drivers.get(driverId) : undefined;
    if (!d?.manifest.settings_schema) return [];
    let check = this.settingsCheck.get(d.manifest.id);
    if (check === undefined) { check = this.ajv.compile(d.manifest.settings_schema); this.settingsCheck.set(d.manifest.id, check); }
    if (!check || check(settings)) return [];
    return (check.errors ?? []).map((e) => ({ path: `/driver_settings${e.instancePath}`, message: e.message ?? 'invalid' }));
  }
  list(): Driver[] { return [...this.drivers.values()]; }

  detect(input: DetectInput): Detection | null {
    let best: Detection | null = null;
    for (const d of this.drivers.values()) {
      let r: DetectResult | null = null;
      try { r = d.detect(input); } catch { r = null; }
      if (!r || !(r.confidence > 0)) continue;
      const certification = d.manifest.families.find((f) => f.key === r.family_key)?.certification ?? 'experimental';
      if (!best || r.confidence > best.result.confidence || (r.confidence === best.result.confidence && RANK[certification as keyof typeof RANK] > RANK[best.certification as keyof typeof RANK])) best = { driver: d, result: r, certification };
    }
    return best;
  }

  /** Public view for GET /drivers; `settings_schema` drives the OLT's driver-settings form. */
  describe() {
    return this.list().map((d) => ({
      id: d.manifest.id, vendor: d.manifest.vendor, version: d.manifest.version, sdk: d.manifest.sdk, transports: d.manifest.transports, settings_schema: d.manifest.settings_schema ?? null,
      families: d.manifest.families.map((f) => ({ key: f.key, display_name: f.display_name, technologies: f.technologies, certification: f.certification, capabilities: f.capabilities })),
    }));
  }
}

/** The registry of the drivers bundled with this server. A leaf module, so inventory can check driver settings without importing the driver runtime. */
export const registry = new DriverRegistry(BUNDLED_DRIVERS);
