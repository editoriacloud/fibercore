/**
 * Configuration: environment variables only (FR-SYS-002), with an optional
 * `.env` file next to the app and `*_FILE` variants for Docker/Kubernetes
 * secrets. Validated once at startup; every problem is reported together, in
 * plain words, before anything else starts.
 *
 * No hardcoded paths: relative paths resolve against the app directory (the
 * folder containing server.js), so the same build runs from a cPanel home
 * directory, /opt/fibercore or a container.
 */

import { availableParallelism } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { Keyring, parseCollectorKeys } from './crypto.ts';
import { describeKms, isWrapped, parseKms, unwrapKeyring, WRAPPED_PREFIX, type KmsSettings } from './kms/index.ts';

export const ROLES = ['api', 'worker', 'poller', 'scheduler', 'collector'] as const;
export type Role = (typeof ROLES)[number];
export const TIERS = ['small', 'standard', 'large'] as const;
export type Tier = (typeof TIERS)[number];

export interface Config {
  readonly env: 'production' | 'development' | 'test';
  readonly appDir: string;
  /** TCP port number, or a filesystem path for a unix socket. */
  readonly listen: { readonly port: number | null; readonly path: string | null; readonly host: string };
  readonly roles: ReadonlySet<Role>;
  readonly tier: Tier;
  readonly databaseUrl: string | null;
  /** Direct/session-mode connection for advisory locks (migrations, leadership). Defaults to databaseUrl. */
  readonly databaseSessionUrl: string | null;
  readonly databasePoolMax: number;
  /** Jobs one worker process runs at once. Device jobs mostly wait on the network, so this can exceed the pool size. */
  readonly workerConcurrency: number;
  /** Named prepared statements for repeated queries; off by default behind a pooler (DATABASE_SESSION_URL set). */
  readonly databasePrepare: boolean;
  /** Seconds a dashboard report is shared between callers with the same scope; 0 turns sharing off. */
  readonly reportCacheSeconds: number;
  /** API processes sharing the port (FC-P10-008); 1 = this process serves the API itself. */
  readonly apiProcesses: number;
  readonly redisUrl: string | null;
  /** FC_MASTER_KEY seals; FC_MASTER_KEY_PREVIOUS keys only open (rotation, FC-P10-013). */
  readonly masterKey: Keyring | null;
  /** The configured values; with a `kms:` one, masterKey is null until resolveMasterKeys (FC-P10-014). */
  readonly masterKeySpec: MasterKeySpec | null;
  /** External key store that wraps the master key (FC_KMS), or null. */
  readonly kms: KmsSettings | null;
  readonly publicUrl: string | null;
  readonly migrateOnStart: boolean;
  readonly shutdownTimeoutMs: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  readonly trustProxy: boolean;
  readonly metricsToken: string | null;
  readonly dataDir: string;
  readonly collector: { readonly coreUrl: string | null; readonly token: string | null; readonly key: string | null };
  readonly testRoutes: boolean;
  /** SNMP trap receiver (poller role): UDP port, 0 = off; bind address. */
  readonly traps: { readonly port: number; readonly host: string };
  /** OLT configuration backups every N hours (0 = off); database dumps every N hours (0 = off) and how many to keep. */
  readonly backups: { readonly configHours: number; readonly dbHours: number; readonly dbKeep: number };
  /** Optional map background for the web UI: an XYZ tile URL template ({z}/{x}/{y}) and its attribution. Null = no tiles, markers only. */
  readonly map: { readonly tileUrl: string | null; readonly attribution: string | null };
}

const key32 = (v: string) => { const b = Buffer.from(v, 'base64'); return b.length === 32 && b.toString('base64').replace(/=+$/, '') === v.replace(/=+$/, '') ? b : null; };

/** The master keys as configured: each a 32-byte base64 key, or `kms:<ciphertext>` for FC_KMS to unwrap (FC-P10-014). */
export interface MasterKeySpec { readonly current: string; readonly previous: readonly string[] }

/**
 * FC_MASTER_KEY seals and opens; FC_MASTER_KEY_PREVIOUS (comma or line
 * separated) only opens: a rotation in progress (FC-P10-013). `keys` is
 * ready when no value is wrapped; otherwise `spec` waits for resolveMasterKeys.
 */
export function masterKeys(current: string | null, previous: string | null, kms: KmsSettings | null = null): { keys: Keyring | null; spec: MasterKeySpec | null; problems: string[] } {
  const problems: string[] = [];
  const check = (name: string, v: string, what: string) => {
    if (isWrapped(v)) {
      if (!kms) problems.push(`${name} is wrapped ("kms:…") but FC_KMS is not set: set FC_KMS and FC_KMS_KEY to the key store that wrapped it.`);
      else if (v.length <= WRAPPED_PREFIX.length) problems.push(`${name} is "kms:" with nothing after it.`);
      return;
    }
    if (!key32(v)) problems.push(`${name} must ${what} (or a "kms:" value from node server.js kms-wrap).`);
  };
  if (!current) problems.push('FC_MASTER_KEY (or FC_MASTER_KEY_FILE) is required: 32 random bytes, base64. Generate one with: node server.js keygen');
  else check('FC_MASTER_KEY', current, 'be exactly 32 bytes encoded as base64 (44 characters)');
  const prev = (previous ?? '').split(/[\s,]+/).filter(Boolean);
  for (const v of prev) { const n = problems.length; check('FC_MASTER_KEY_PREVIOUS', v, 'list 32-byte base64 keys, separated by commas or new lines'); if (problems.length > n) break; }
  if (!current || problems.length) return { keys: null, spec: null, problems };
  const spec = { current, previous: prev };
  if ([current, ...prev].some(isWrapped)) return { keys: null, spec, problems };
  return { keys: new Keyring(key32(current)!, prev.map((v) => key32(v)!)), spec, problems };
}

/** The configuration with its master keys ready: unwraps `kms:` values through FC_KMS (one call per value, at start). */
export async function resolveMasterKeys(cfg: Config, o: { sleep?: (ms: number) => Promise<void> } = {}): Promise<Config> {
  if (cfg.masterKey || !cfg.masterKeySpec) return cfg;
  return { ...cfg, masterKey: await unwrapKeyring({ ...cfg.masterKeySpec, kms: cfg.kms, sleep: o.sleep }) };
}

/** Per-tier defaults (FC-P7-001 §4). Explicit variables always win. */
/**
 * Per-tier defaults. Jobs mostly wait on OLTs, so a worker runs more jobs at once than it has
 * database connections; `large` assumes workers in their own processes (FC-P10-006: 500 OLTs
 * and 100,000 ONUs polled with 32 at once).
 */
export const TIER_DEFAULTS: Record<Tier, { poolMax: number; workerConcurrency: number }> = {
  small: { poolMax: 5, workerConcurrency: 2 },
  standard: { poolMax: 20, workerConcurrency: 8 },
  large: { poolMax: 40, workerConcurrency: 32 },
};

export class ConfigError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Minimal .env parser: KEY=VALUE, optional quotes, # comments. No expansion. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2]!;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]!] = v;
  }
  return out;
}

export interface LoadOptions {
  readonly env?: Record<string, string | undefined>;
  readonly appDir: string;
  /** Read a file (injected for tests). */
  readonly readFile?: (path: string) => string;
  readonly fileExists?: (path: string) => boolean;
}

export function loadConfig(opts: LoadOptions): Config {
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  const fileExists = opts.fileExists ?? existsSync;
  const problems: string[] = [];

  // Real environment wins over .env, so platform settings (cPanel UI,
  // systemd EnvironmentFile, Kubernetes) are never silently overridden.
  const dotenvPath = resolve(opts.appDir, '.env');
  const fromFile = fileExists(dotenvPath) ? parseDotenv(readFile(dotenvPath)) : {};
  const env: Record<string, string | undefined> = { ...fromFile, ...(opts.env ?? process.env) };

  const str = (name: string): string | null => {
    const v = env[name];
    return v === undefined || v.trim() === '' ? null : v.trim();
  };
  /** Secret from NAME or NAME_FILE, never both. */
  const secret = (name: string): string | null => {
    const direct = str(name);
    const file = str(`${name}_FILE`);
    if (direct && file) {
      problems.push(`${name} and ${name}_FILE are both set; use one.`);
      return null;
    }
    if (file) {
      const p = isAbsolute(file) ? file : resolve(opts.appDir, file);
      try {
        return readFile(p).trim();
      } catch {
        problems.push(`${name}_FILE points to ${p}, which cannot be read.`);
        return null;
      }
    }
    return direct;
  };
  const int = (name: string, def: number, min: number, max: number): number => {
    const v = str(name);
    if (v === null) return def;
    if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) {
      problems.push(`${name} must be a whole number between ${min} and ${max} (got "${v}").`);
      return def;
    }
    return Number(v);
  };
  const bool = (name: string, def: boolean): boolean => {
    const v = str(name);
    if (v === null) return def;
    if (/^(1|true|yes|on)$/i.test(v)) return true;
    if (/^(0|false|no|off)$/i.test(v)) return false;
    problems.push(`${name} must be true or false (got "${v}").`);
    return def;
  };
  const oneOf = <T extends string>(name: string, allowed: readonly T[], def: T): T => {
    const v = str(name);
    if (v === null) return def;
    if (!(allowed as readonly string[]).includes(v)) {
      problems.push(`${name} must be one of ${allowed.join(', ')} (got "${v}").`);
      return def;
    }
    return v as T;
  };

  const nodeEnv = oneOf('NODE_ENV', ['production', 'development', 'test'] as const, 'production');

  // PORT: a number (most platforms) or a socket path. Passenger intercepts
  // listen() itself, so any value works there.
  const portRaw = str('PORT') ?? '3000';
  let listen: Config['listen'];
  if (/^\d+$/.test(portRaw) && Number(portRaw) <= 65535) listen = { port: Number(portRaw), path: null, host: str('HOST') ?? '0.0.0.0' };
  else if (portRaw.includes('/')) listen = { port: null, path: portRaw, host: '' };
  else {
    problems.push(`PORT must be a port number or a socket path (got "${portRaw}").`);
    listen = { port: 3000, path: null, host: '0.0.0.0' };
  }

  // FC_ROLE: `all` or a comma list. `all` = every role except collector.
  const roleRaw = (str('FC_ROLE') ?? 'all').toLowerCase();
  const roles = new Set<Role>();
  for (const r of roleRaw.split(',').map((x) => x.trim()).filter(Boolean)) {
    if (r === 'all') ['api', 'worker', 'poller', 'scheduler'].forEach((x) => roles.add(x as Role));
    else if ((ROLES as readonly string[]).includes(r)) roles.add(r as Role);
    else problems.push(`FC_ROLE contains unknown role "${r}". Use all, or a comma list of ${ROLES.join(', ')}.`);
  }
  if (roles.has('collector') && roles.size > 1) problems.push('FC_ROLE=collector runs alone (it lives next to the OLTs and has no database).');

  const tier = oneOf('FC_TIER', TIERS, 'small');
  const databaseUrl = secret('DATABASE_URL');
  if (!roles.has('collector') && !databaseUrl) problems.push('DATABASE_URL (or DATABASE_URL_FILE) is required, e.g. postgres://fibercore:secret@localhost:5432/fibercore.');
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push('DATABASE_URL must start with postgres:// or postgresql://.');
  // Session advisory locks need a real session: behind PgBouncer in transaction
  // mode, point this at the database directly (or a session-mode pool).
  const databaseSessionUrl = secret('DATABASE_SESSION_URL');
  if (databaseSessionUrl && !/^postgres(ql)?:\/\//.test(databaseSessionUrl)) problems.push('DATABASE_SESSION_URL must start with postgres:// or postgresql://.');

  let masterKey: Keyring | null = null, masterKeySpec: MasterKeySpec | null = null, kms: KmsSettings | null = null;
  if (!roles.has('collector')) {
    kms = parseKms({ str, secret }, problems);
    const m = masterKeys(secret('FC_MASTER_KEY'), secret('FC_MASTER_KEY_PREVIOUS'), kms);
    problems.push(...m.problems);
    masterKey = m.keys; masterKeySpec = m.spec;
  }

  const publicUrl = str('FC_PUBLIC_URL');
  if (publicUrl && !/^https?:\/\/[^/]+/.test(publicUrl)) problems.push('FC_PUBLIC_URL must be an absolute http(s) URL, e.g. https://noc.example.net.');
  if (nodeEnv === 'production' && publicUrl?.startsWith('http://') && !/localhost|127\.0\.0\.1/.test(publicUrl)) {
    problems.push('FC_PUBLIC_URL uses http:// in production. Put FiberCore behind TLS (cPanel AutoSSL, Caddy, nginx) and use https://.');
  }

  const tileUrl = str('FC_MAP_TILE_URL');
  if (tileUrl && !/^https:\/\/[^/{}]+\/.*\{z\}.*\{x\}.*\{y\}/.test(tileUrl)) problems.push('FC_MAP_TILE_URL must be an https:// tile URL template with {z}, {x} and {y}, e.g. https://tile.openstreetmap.org/{z}/{x}/{y}.png.');

  const collector = { coreUrl: str('FC_COLLECTOR_CORE_URL'), token: secret('FC_COLLECTOR_TOKEN'), key: secret('FC_COLLECTOR_KEY') };
  if (collector.key) { try { parseCollectorKeys(collector.key); } catch (e) { problems.push(`FC_COLLECTOR_KEY ${(e as Error).message}; make one with: node server.js collector-keygen`); } }
  if (roles.has('collector') && (!collector.coreUrl || !collector.token)) problems.push('FC_ROLE=collector needs FC_COLLECTOR_CORE_URL and FC_COLLECTOR_TOKEN (or FC_COLLECTOR_TOKEN_FILE).');

  const dataDirRaw = str('FC_DATA_DIR') ?? 'data';
  const cfg: Config = {
    env: nodeEnv,
    appDir: opts.appDir,
    listen,
    roles,
    tier,
    databaseUrl,
    databaseSessionUrl: databaseSessionUrl ?? databaseUrl,
    databasePoolMax: int('DATABASE_POOL_MAX', TIER_DEFAULTS[tier].poolMax, 1, 500),
    workerConcurrency: int('FC_WORKER_CONCURRENCY', TIER_DEFAULTS[tier].workerConcurrency, 1, 256),
    // A separate session URL means a transaction pooler in front, which before PgBouncer 1.21 cannot carry prepared statements.
    databasePrepare: bool('DATABASE_PREPARE', !databaseSessionUrl),
    reportCacheSeconds: int('FC_REPORT_CACHE_SECONDS', 5, 0, 300),
    apiProcesses: str('FC_API_PROCESSES') === 'auto' ? Math.min(64, availableParallelism()) : int('FC_API_PROCESSES', 1, 1, 64),
    redisUrl: secret('REDIS_URL'),
    masterKey,
    masterKeySpec,
    kms,
    publicUrl,
    migrateOnStart: bool('FC_MIGRATE_ON_START', true),
    shutdownTimeoutMs: int('FC_SHUTDOWN_TIMEOUT_MS', 30_000, 1_000, 600_000),
    logLevel: oneOf('LOG_LEVEL', ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const, 'info'),
    trustProxy: bool('FC_TRUST_PROXY', true),
    metricsToken: secret('FC_METRICS_TOKEN'),
    dataDir: isAbsolute(dataDirRaw) ? dataDirRaw : resolve(opts.appDir, dataDirRaw),
    collector,
    testRoutes: bool('FC_TEST_ROUTES', false),
    traps: { port: int('FC_SNMP_TRAP_PORT', 0, 0, 65535), host: str('FC_SNMP_TRAP_HOST') ?? '0.0.0.0' },
    backups: { configHours: int('FC_CONFIG_BACKUP_HOURS', 24, 0, 8760), dbHours: int('FC_DB_BACKUP_HOURS', 0, 0, 8760), dbKeep: int('FC_DB_BACKUP_KEEP', 14, 1, 1000) },
    map: { tileUrl, attribution: str('FC_MAP_ATTRIBUTION') },
  };
  if (cfg.testRoutes && nodeEnv === 'production') problems.push('FC_TEST_ROUTES must not be enabled in production.');

  if (problems.length) throw new ConfigError(problems);
  return cfg;
}

/** Safe-to-log view of the configuration (no secrets, no credentials in URLs). */
export function redacted(cfg: Config): Record<string, unknown> {
  const url = (u: string | null) => (u ? u.replace(/\/\/([^:@/]+)(:[^@/]*)?@/, '//$1:***@') : null);
  return {
    env: cfg.env,
    appDir: cfg.appDir,
    listen: cfg.listen,
    roles: [...cfg.roles],
    tier: cfg.tier,
    databaseUrl: url(cfg.databaseUrl),
    databaseSessionUrl: cfg.databaseSessionUrl === cfg.databaseUrl ? '(same as databaseUrl)' : url(cfg.databaseSessionUrl),
    databasePoolMax: cfg.databasePoolMax,
    workerConcurrency: cfg.workerConcurrency,
    databasePrepare: cfg.databasePrepare,
    reportCacheSeconds: cfg.reportCacheSeconds,
    apiProcesses: cfg.apiProcesses,
    redisUrl: url(cfg.redisUrl),
    masterKey: cfg.masterKeySpec ? (cfg.masterKeySpec.current.startsWith(WRAPPED_PREFIX) ? 'wrapped by FC_KMS' : '***') : null,
    masterKeyPrevious: cfg.masterKeySpec?.previous.length ?? 0,
    kms: describeKms(cfg.kms),
    publicUrl: cfg.publicUrl,
    migrateOnStart: cfg.migrateOnStart,
    shutdownTimeoutMs: cfg.shutdownTimeoutMs,
    logLevel: cfg.logLevel,
    trustProxy: cfg.trustProxy,
    metricsToken: cfg.metricsToken ? '***' : null,
    dataDir: cfg.dataDir,
    collector: { coreUrl: cfg.collector.coreUrl, token: cfg.collector.token ? '***' : null, key: cfg.collector.key ? '***' : null },
    map: cfg.map,
  };
}
