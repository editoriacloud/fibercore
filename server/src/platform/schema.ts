/**
 * Kysely table types for the tables the platform core touches. Each Phase 8
 * module adds the types for its own schema next to its code; they are merged
 * into `DB` in src/schema.ts. Column names are the SQL names (snake_case, D23).
 */
import type { ColumnType, Generated } from 'kysely';

type Json = unknown;
type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type TsNull = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'succeeded_with_warnings' | 'failed' | 'rolled_back' | 'cancelled';
export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ['succeeded', 'succeeded_with_warnings', 'failed', 'rolled_back', 'cancelled'];

export interface JobTable {
  id: Generated<string>;
  tenant_id: string;
  kind: string;
  status: Generated<JobStatus>;
  priority: Generated<number>;
  dry_run: Generated<boolean>;
  target_type: string | null;
  target_id: string | null;
  olt_id: string | null;
  parent_job_id: string | null;
  requested_by_type: 'user' | 'api_key' | 'oauth_client' | 'system' | 'rule';
  requested_by_id: string | null;
  request_id: string | null;
  input: Generated<Json>;
  plan: Json | null;
  progress: Generated<number>;
  result: Json | null;
  error: Json | null;
  attempts: Generated<number>;
  children_total: Generated<number>;
  children_done: Generated<number>;
  children_failed: Generated<number>;
  worker_node: string | null;
  queued_at: Ts;
  started_at: TsNull;
  finished_at: TsNull;
  cancel_requested_at: TsNull;
  lease_expires_at: TsNull;
  run_after: Ts;
  max_attempts: Generated<number>;
}

export interface OutboxEventTable {
  id: Generated<string>; // bigint, returned as string by pg
  event_id: Generated<string>;
  tenant_id: string;
  type: string;
  subject_type: string;
  subject_id: string;
  subject_seq: string | number;
  occurred_at: Ts;
  data: Json;
  published_at: TsNull;
}

export interface LeaseTable {
  resource: string;
  holder: string;
  acquired_at: Ts;
  expires_at: Ts;
  fencing: Generated<string>;
}

export interface NodeTable {
  node_id: string;
  roles: string[];
  version: string;
  hostname: string | null;
  started_at: Ts;
  last_seen_at: Ts;
  meta: Generated<Json>;
}

export interface TenantTable {
  id: Generated<string>;
  parent_id: string | null;
  kind: Generated<'system' | 'operator' | 'reseller'>;
  slug: string;
  name: string;
  status: Generated<'active' | 'suspended' | 'deleted'>;
  settings: Generated<Json>;
  quotas: Generated<Json>;
  created_at: Ts;
  updated_at: Ts;
  version: Generated<number>;
}

export interface PlatformTables {
  'ops.job': JobTable;
  'intg.outbox_event': OutboxEventTable;
  'ops.lease': LeaseTable;
  'ops.node': NodeTable;
  'iam.tenant': TenantTable;
  'ops.installation': InstallationTable;
}

export interface InstallationTable { id: Generated<string>; singleton: Generated<boolean>; created_at: Ts }
