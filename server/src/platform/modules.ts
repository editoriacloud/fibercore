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
import type { OutboxSink } from './outbox.ts';
import type { RealtimeAuthorize } from './realtime.ts';

export interface ModuleContext {
  readonly cfg: Config;
  readonly roles: ReadonlySet<Role>;
  readonly db: Database;
  readonly log: { info(o: object, m?: string): void; warn(o: object, m?: string): void; error(o: object, m?: string): void };
  /** Register HTTP routes; they are mounted under /api/v1. Only called when the process has the api role. */
  routes(plugin: (api: FastifyInstance) => Promise<void> | void): void;
  /** Handle a job kind. Only takes effect in processes with the worker role. */
  job(kind: string, handler: JobHandler): void;
  /** Receive every committed event (inside the dispatch transaction). */
  sink(s: OutboxSink): void;
  /** Supply the realtime authorizer (IAM module). */
  realtimeAuth(fn: RealtimeAuthorize): void;
  /** Extra Prometheus lines for /metrics. */
  metrics(fn: () => string[]): void;
}

export interface FcModule {
  readonly name: string;
  register(ctx: ModuleContext): void | Promise<void>;
}
