/** Response shapes the UI reads (the subset it uses; the server's OpenAPI contract has the rest). */

export interface Olt {
  id: string; name: string; vendor: string | null; model: string | null; firmware_version: string | null;
  driver_id: string | null; driver_version: string | null; mgmt_host: string; lifecycle: string; reachability: string;
  reachability_changed_at: string | null; last_seen_at: string | null; last_inventory_sync_at: string | null; last_backup_at: string | null;
  pon_technologies: string[]; site: { id: string; name: string } | null; onu_count: number; pon_port_count: number; tags: string[]; version: number;
  driver_settings: Record<string, unknown>;
  /** The remote collector that reaches this OLT, or null for the core itself (FC-P10-009). */
  collector_id: string | null;
}

/** A remote collector (GET /collectors). */
export interface Collector {
  id: string; name: string; site_id: string | null; status: 'pending_enrollment' | 'connected' | 'disconnected' | 'revoked';
  software_version: string | null; hostname: string | null; last_ip: string | null; last_seen_at: string | null;
  capabilities: { traps?: boolean; polling?: boolean }; stats: Record<string, unknown>; created_at: string; revoked_at: string | null;
  /** The enrolled signing key (FC-P10-012), and the last other key refused for this collector's token. */
  key_fingerprint: string | null; enrolled_at: string | null; key_rejected_at: string | null; key_rejected_fingerprint: string | null;
}

export interface OnuLatest { onu_rx_dbm?: number | null; olt_rx_dbm?: number | null; onu_tx_dbm?: number | null; temperature_c?: number | null; distance_m?: number | null; signal_level?: string | null; measured_at?: string | null }

export interface OnuModelRef { id: string; vendor: string; model: string; device_type: string }

export interface Onu {
  id: string; olt_id: string; olt_name: string; pon_port_id: string; pon_port_name: string; onu_index: number;
  serial_number: string | null; mac_address: string | null;
  /** The catalogue model the ONU matched (by serial prefix or as set), or null. */
  model: OnuModelRef | null; vendor_code: string | null; equipment_id: string | null; firmware_version: string | null;
  description: string | null; external_ref: string | null; address: string | null;
  admin_state: string; oper_state: string; oper_state_changed_at: string | null; last_down_cause: string | null; last_online_at: string | null; last_offline_at: string | null;
  management_mode: string; provisioning_status: string; tags: string[]; created_at: string; updated_at: string; version: number;
  latest: OnuLatest | null;
  service_template?: { id: string; key: string; name: string; version: number } | null;
}

export interface UnauthorizedOnu {
  id: string; olt_id: string; olt_name: string; pon_port_id: string; pon_port: string; serial_number: string | null; vendor_code: string | null;
  equipment_id: string | null; firmware_version: string | null; rx_dbm: number | null; status: string; first_seen_at: string; last_seen_at: string;
}

export interface PlanStep { id: string; seq: number; kind: string; mode?: string; name: string; commands?: string[]; compensation?: string[] }
export interface JobStep { seq: number; name: string; kind: string; status: string; command_redacted: string | null; output_excerpt: string | null; error: { detail?: string; title?: string } | null; started_at: string | null; finished_at: string | null }

export interface Job {
  id: string; kind: string; status: string; dry_run: boolean; target: { type: string; id: string } | null; olt_id: string | null;
  requested_by: { type: string; id?: string; name?: string } | null; progress: number; plan: PlanStep[] | null; steps?: JobStep[];
  result: Record<string, unknown> | null; error: { code?: string; detail?: string; title?: string; device_output?: string } | null; warnings: string[];
  attempts: number; queued_at: string; started_at: string | null; finished_at: string | null;
}

export interface ServiceTemplate { id: string; key: string; name: string; description: string | null; status: string; current_version?: { version?: number } }

export interface Alarm {
  id: string; type: string; severity: string; status: string; object: { type: string; id: string; name: string };
  olt_id: string | null; pon_port_id: string | null; onu_id: string | null; summary: string; details: Record<string, unknown> | null; occurrence_count: number;
  first_seen_at: string; last_seen_at: string; acknowledged_at: string | null; cleared_at: string | null; incident_id: string | null; suppressed: boolean; suppressed_reason: string | null; version: number;
}

export interface Incident {
  id: string; ref: string; kind: string; status: string; severity: string; title: string; probable_cause: string | null; confidence: number | null;
  location: { type: string; id: string; name: string } | null; olt_id: string | null; pon_port_id: string | null;
  affected_onu_count: number; recovered_onu_count: number; descendant_onu_count: number | null; rule_key: string | null; in_maintenance: boolean;
  started_at: string; acknowledged_at: string | null; resolved_at: string | null; closed_at: string | null; version: number;
}

export interface SearchHit { type: string; id: string; label: string; sublabel: string | null; status: string | null }

export interface Report<T> { report: string; title: string; generated_at: string; columns: string[]; data: T[] }

/** An OpenID Connect provider for single sign-on (FC-P10-011). */
export interface IdentityProvider {
  id: string; key: string; name: string; issuer: string; client_id: string; has_client_secret: boolean;
  scopes: string[]; email_domains: string[]; show_on_login: boolean; auto_create: boolean; default_role_id: string | null;
  groups_claim: string; role_mappings: { group: string; role_id: string; scope_type: string; scope_id: string | null }[];
  trust_email: boolean; enforce: boolean; enabled: boolean; linked_users: number; login_url: string; redirect_uri: string | null; version: number;
}
