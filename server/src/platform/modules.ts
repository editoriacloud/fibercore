/**
 * The module contract (Clean Architecture/DDD modular monolith, D5). Each
 * Phase 8 module is a folder under src/modules/<name>/ exporting one
 * FcModule. The composition root (src/main.ts) builds a ModuleContext per
 * process and calls register() for every module; what a module wires depends
 * on the process roles (routes only with `api`, job handlers only with
 * `worker`, and so on). Modules talk to each other through their exported
 * application services, events (outbox) and jobs, never through each
 * other's tables.
 */
import type { FastifyInstance } from 'fastify';
import type { Config, Role } from './config.ts';
import type { Database } from './db.ts';
import type { JobHandler } from './jobs.ts';
import type { SealedValues } from './keyrotation.ts';
import type { OutboxSink } from './outbox.ts';
import type { RealtimeAuthorize } from './realtime.ts';

export interface ModuleContext {
  readonly cfg: Config;
  readonly roles: ReadonlySet<Role>;
  readonly db: Database;
  readonly log: { info(o: object, m?: string): void; warn(o: object, m?: string): void; error(o: object, m?: string): void };
  /** Register HTTP routes, mounted under /api/v1 (or at the root with { root: true }). Only used with the api role. */
  routes(plugin: (api: FastifyInstance) => Promise<void> | void, opts?: { root?: boolean }): void;
  /** Root-level hooks that must apply to every module's routes (the IAM guard). Runs before any routes are added. */
  http(fn: (app: FastifyInstance) => void): void;
  /** Handle a job kind. Only takes effect in processes with the worker role. */
  job(kind: string, handler: JobHandler): void;
  /** Receive every committed event (inside the dispatch transaction). */
  sink(s: OutboxSink): void;
  /** Add a realtime authorizer; the first that recognises a credential wins. */
  realtimeAuth(fn: RealtimeAuthorize): void;
  /** Cluster-wide periodic work: runs only on the scheduler leader, never twice at once. */
  periodic(name: string, everyMs: number, fn: () => Promise<void>): void;
  /**
   * A long-running service (e.g. the SNMP trap receiver) started after the
   * process listens, in processes with the given role, and stopped on shutdown.
   */
  service(role: Role, name: string, start: () => Promise<{ stop(): Promise<void> }>): void;
  /** Extra Prometheus lines for /metrics. */
  metrics(fn: () => string[]): void;
  /**
   * Receive NOTIFY payloads on a channel through the process's single LISTEN
   * connection. NOTIFY is lost while disconnected, so `resync` (called after
   * every reconnect) must look for anything missed.
   */
  listen(channel: string, fn: (payload: string) => void, resync?: () => void): void;
}

export interface FcModule {
  readonly name: string;
  register(ctx: ModuleContext): void | Promise<void>;
  /** Called once the process is listening (e.g. first-run notices). */
  started?(): void | Promise<void>;
  /** Where the module keeps values sealed with the master key, for `rotate-key` and `key-status` (FC-P10-013). */
  readonly sealed?: SealedValues;
  /** CLI commands: `node server.js <name> [args]`. They get a context without HTTP. */
  readonly commands?: Readonly<Record<string, { readonly help: string; readonly noDatabase?: boolean; run(ctx: ModuleContext, args: readonly string[]): Promise<number> }>>;
}
