/**
 * Job handlers for device I/O (module 5):
 *   olt.test_connection : reachability, credentials, detection; the OLT need not exist.
 *   olt.sync            : identity, capabilities and chassis inventory → applyInventorySnapshot.
 * Device errors become RFC 9457 problems; reachability is kept on the OLT.
 */
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { Problem, type ProblemCode } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';
import type { SealedColumn } from '../../platform/keyrotation.ts';
import type { JobContext } from '../../platform/jobs.ts';
import { applyInventorySnapshot, importOnus, openCredential, type InventorySnapshot } from '../inventory/index.ts';
import type { OpenedCredential } from '../inventory/credentials.ts';
import { connect, connectionError, type Connection, type RuntimeDeps, type Target } from './runtime.ts';
import { DriverError, type ChassisInventory, type DeviceSession } from './sdk.ts';

const MAP: Record<DriverError['code'], ProblemCode> = {
  device_unreachable: 'olt_unreachable', auth_failed: 'device_error', timeout: 'device_timeout', command_rejected: 'device_error',
  unsupported: 'capability_not_supported', invalid_parameter: 'validation_failed', resource_exhausted: 'resource_exhausted',
  parse_error: 'device_error', device_busy: 'unavailable', verify_failed: 'device_error',
};
export function driverProblem(e: unknown): unknown {
  if (!(e instanceof DriverError)) return e;
  return new Problem(MAP[e.code], e.message, { driver_code: e.code, retryable: e.retryable, ...(e.detail?.reason ? { reason: e.detail.reason } : {}) });
}

type OltRow = {
  id: string; tenant_id: string; name: string; mgmt_host: string; transports: string[]; ssh_port: number; telnet_port: number; snmp_port: number;
  cli_credential_id: string | null; snmp_credential_id: string | null; driver_id: string | null; driver_mode: string; driver_settings: Record<string, unknown>;
  reachability: string; ssh_host_key: string | null; lifecycle: string; collector_id: string | null;
};

export async function oltTarget(tx: Tx, master: Keyring, oltId: string, jobId: string | null): Promise<{ olt: OltRow; target: Target }> {
  const olt = (await sql<OltRow>`SELECT id, tenant_id, name, mgmt_host, transports, ssh_port, telnet_port, snmp_port, cli_credential_id, snmp_credential_id,
      driver_id, driver_mode, driver_settings, reachability, ssh_host_key, lifecycle, collector_id FROM inv.olt WHERE id = ${oltId} AND deleted_at IS NULL`.execute(tx)).rows[0];
  if (!olt) throw new Problem('not_found', 'The OLT no longer exists.');
  const cli = olt.cli_credential_id ? await openCredential(tx, master, olt.cli_credential_id) : null;
  const snmp = olt.snmp_credential_id ? await openCredential(tx, master, olt.snmp_credential_id) : null;
  return {
    olt,
    target: {
      tenantId: olt.tenant_id, oltId: olt.id, jobId, host: olt.mgmt_host, transports: olt.transports,
      sshPort: olt.ssh_port, telnetPort: olt.telnet_port, snmpPort: olt.snmp_port, cli, snmp,
      driverId: olt.driver_mode === 'pinned' ? olt.driver_id : null, settings: olt.driver_settings ?? {}, pinnedHostKey: olt.ssh_host_key, collectorId: olt.collector_id,
    },
  };
}

/** Records reachability; emits olt.reachability_changed on a change. */
export async function setReachability(tx: Tx, olt: { id: string; tenant_id: string; reachability: string }, state: 'reachable' | 'unreachable' | 'degraded', reason?: string) {
  const changed = olt.reachability !== state;
  await sql`UPDATE inv.olt SET reachability = ${state}, reachability_changed_at = CASE WHEN ${changed} THEN now() ELSE reachability_changed_at END,
    last_seen_at = CASE WHEN ${state} <> 'unreachable' THEN now() ELSE last_seen_at END WHERE id = ${olt.id}`.execute(tx);
  if (changed) await emit(tx, { tenantId: olt.tenant_id, type: 'olt.reachability_changed', subjectType: 'olt', subjectId: olt.id, data: { olt_id: olt.id, from: olt.reachability, to: state, ...(reason ? { reason } : {}) } });
  // The brief's webhook names: olt.offline when it becomes unreachable, olt.online when it comes back.
  if (changed && (state === 'unreachable' || olt.reachability === 'unreachable')) await emit(tx, { tenantId: olt.tenant_id, type: state === 'unreachable' ? 'olt.offline' : 'olt.online', subjectType: 'olt', subjectId: olt.id, data: { olt_id: olt.id, ...(reason ? { reason } : {}) } });
}

const TECH: Record<string, InventorySnapshot['ports'][number]['technology']> = { gpon: 'gpon', xgpon: 'xgpon', xgspon: 'xgspon', combo_gpon_xgspon: 'combo_gpon_xgspon', epon: 'epon', '10g-epon': '10gepon', ethernet: 'ethernet' };

export async function readChassis(s: DeviceSession): Promise<ChassisInventory | null> {
  const inv = s.inventory;
  if (!inv) return null;
  if (inv.readChassis) return inv.readChassis();
  const [cards, pons] = await Promise.all([inv.readCards(), inv.readPonPorts()]);
  return {
    boards: cards.map((c) => ({ ...c, kind: 'other' as const })),
    ports: pons.map((p) => ({ kind: 'pon' as const, technology: p.technology, frame: p.pon.frame, slot: p.pon.slot, port: p.pon.port, name: `${p.pon.frame}/${p.pon.slot}/${p.pon.port}`, admin_up: p.admin_up, oper_up: p.oper_up, max_onus: p.max_onus })),
  };
}

export function toSnapshot(c: ChassisInventory, vendor: string, model: string | undefined): InventorySnapshot {
  const tech = new Set<string>();
  const ports = c.ports.map((p) => {
    if (p.kind === 'pon') { if (p.technology === 'combo_gpon_xgspon') { tech.add('gpon'); tech.add('xgspon'); } else tech.add(p.technology); }
    return {
      kind: p.kind, technology: TECH[p.technology] ?? 'ethernet', shelf: p.frame, slot: p.slot, port: p.port, name: p.name,
      admin_state: p.admin_up == null ? null : p.admin_up ? 'up' as const : 'down' as const,
      oper_state: p.oper_up == null ? 'unknown' as const : p.oper_up ? 'up' as const : 'down' as const,
      speed_mbps: p.speed_mbps ?? null, max_onus: p.max_onus ?? null, description: p.description ?? null,
      sfp: p.optical_module ? { vendor: p.optical_module.vendor ?? null, part_number: p.optical_module.part_number ?? null, serial_number: p.optical_module.serial ?? null, module_type: p.optical_module.module_type ?? null, wavelength_nm: p.optical_module.wavelength_nm ?? null } : null,
    };
  });
  return {
    olt: { vendor, ...(c.identity?.model ?? model ? { model: c.identity?.model ?? model } : {}), ...(c.identity?.firmware ? { firmware_version: c.identity.firmware } : {}), ...(c.identity?.hardware_version ? { hardware_version: c.identity.hardware_version } : {}), ...(c.identity?.serial ? { serial_number: c.identity.serial } : {}), pon_technologies: [...tech].sort() },
    boards: c.boards.map((b) => ({ shelf: b.frame ?? 0, slot: b.slot, kind: b.kind, board_type: b.type, status: b.status, vendor_status: b.vendor_status ?? null, serial_number: b.serial ?? null, hardware_version: b.hardware_version ?? null, software_version: b.firmware ?? null })),
    ports,
  };
}

function describe(c: Connection) {
  return c.driver ? { id: c.driver.manifest.id, version: c.driver.manifest.version, vendor: c.driver.manifest.vendor, family: c.family, confidence: c.confidence, certification: c.driver.manifest.families.find((f) => f.key === c.family)?.certification ?? null } : null;
}

export interface ServiceDeps extends RuntimeDeps { master: Keyring }

/** olt.sync: connect, refresh identity and capabilities, reconcile the chassis. */
export async function syncOlt(deps: ServiceDeps, ctx: JobContext) {
  const scope = new Set(((ctx.job.input as { scope?: string[] }).scope ?? ['inventory']));
  const { olt, target } = await ctx.tx((tx) => oltTarget(tx, deps.master, ctx.job.olt_id!, ctx.job.id));
  await ctx.progress(5);
  const conn = await connect(deps, target, ctx.signal);
  try {
    if (!conn.session || !conn.driver) {
      const err = connectionError(conn);
      const unreachable = err.code === 'device_unreachable' || err.code === 'timeout' || err.code === 'auth_failed';
      if (unreachable) await ctx.tx((tx) => setReachability(tx, olt, 'unreachable', err.message));
      throw driverProblem(err);
    }
    const s = conn.session;
    const driver = conn.driver;
    const warnings: string[] = [];
    await ctx.progress(20);
    let chassis: ChassisInventory | null = null;
    if (scope.has('inventory')) {
      chassis = await readChassis(s);
      if (!chassis) warnings.push(`Driver ${driver.manifest.id} cannot read the chassis inventory of this device.`);
    }
    await ctx.progress(60);
    let onus: Awaited<ReturnType<NonNullable<DeviceSession['inventory']>['readOnus']>> | null = null;
    if (scope.has('onus') && s.inventory) onus = await s.inventory.readOnus();
    const importOnusToo = (ctx.job.input as { import_onus?: boolean }).import_onus === true;
    let profiles: Awaited<ReturnType<NonNullable<NonNullable<DeviceSession['inventory']>['readProfiles']>>> | null = null;
    if (scope.has('profiles')) {
      if (s.inventory?.readProfiles) profiles = await s.inventory.readProfiles();
      else warnings.push('This driver does not read OLT profiles.');
    }
    const result = await ctx.tx(async (tx) => {
      // TOFU: pin the first SSH host key seen.
      if (conn.hostKey && !olt.ssh_host_key) await sql`UPDATE inv.olt SET ssh_host_key = ${conn.hostKey}, ssh_host_key_at = now() WHERE id = ${olt.id}`.execute(tx);
      await sql`UPDATE inv.olt SET driver_id = ${driver.manifest.id}, driver_version = ${driver.manifest.version}, vendor = ${driver.manifest.vendor === 'generic' ? sql`vendor` : driver.manifest.vendor},
          model = coalesce(${s.identity.model === 'unknown' ? null : s.identity.model}, model), firmware_version = coalesce(${s.identity.firmware === 'unknown' ? null : s.identity.firmware}, firmware_version),
          capabilities = ${JSON.stringify(s.capabilities)}::jsonb, updated_at = now(), version = version + 1 WHERE id = ${olt.id}`.execute(tx);
      await setReachability(tx, olt, 'reachable');
      const inv = chassis ? await applyInventorySnapshot(tx, olt.tenant_id, olt.id, toSnapshot(chassis, driver.manifest.vendor, s.identity.model), { type: ctx.job.requested_by_type, id: ctx.job.requested_by_id }) : null;
      let profileCount: number | null = null;
      if (profiles) {
        // Profiles the OLT no longer has are marked removed, never deleted (mappings keep their history).
        await sql`UPDATE svc.vendor_profile SET removed_at = now() WHERE olt_id = ${olt.id} AND removed_at IS NULL
          AND (kind, vendor_ref) NOT IN (SELECT * FROM unnest(${profiles.map((p) => p.kind)}::text[], ${profiles.map((p) => p.device_ref)}::text[]))`.execute(tx);
        for (const p of profiles) {
          await sql`INSERT INTO svc.vendor_profile (tenant_id, olt_id, kind, vendor_ref, name) VALUES (${olt.tenant_id}, ${olt.id}, ${p.kind}, ${p.device_ref}, ${p.name})
            ON CONFLICT (olt_id, kind, vendor_ref) WHERE removed_at IS NULL DO UPDATE SET name = excluded.name, synced_at = now()`.execute(tx);
        }
        profileCount = profiles.length;
      }
      const imported = onus && importOnusToo
        ? await importOnus(tx, olt.tenant_id, olt.id, onus.map((o) => ({ frame: o.target.pon.frame, slot: o.target.pon.slot, port: o.target.pon.port, onu_index: o.target.onu_id, serial: o.target.serial, admin_up: o.admin_up, ...(o.description ? { description: o.description } : {}) })))
        : null;
      if (imported?.unknown_ports.length) warnings.push(`ONUs on ports not in the inventory were not imported (${imported.unknown_ports.join(', ')}); include "inventory" in the scope.`);
      return {
        driver: describe(conn), identity: s.identity, capabilities: Object.keys(s.capabilities),
        inventory: inv ? { first_sync: inv.first_sync, changes: inv.changes.length, boards: inv.boards, ports: inv.ports, sfps: inv.sfps } : null,
        ...(onus ? { onus_seen: onus.length } : {}),
        ...(imported ? { onus_imported: imported.imported, onus_skipped: imported.skipped } : {}),
        ...(profileCount !== null ? { profiles: profileCount } : {}),
        ssh_host_key: conn.hostKey, warnings,
      };
    });
    return result;
  } finally {
    await conn.close();
  }
}

/** What test-connection keeps sealed in the job input until the job ends. */
export interface TestSecrets { cli?: OpenedCredential; snmp?: OpenedCredential }
export const TEST_CONTEXT = 'ops.job:olt.test_connection';
/** Secrets typed for a connection test live in the job's input until it ends; a rotation re-wraps any still waiting (FC-P10-013). */
export const SEALED_TEST_INPUT: SealedColumn = { table: 'ops.job', id: 'id', column: 'input', path: 'sealed', storage: 'jsonb', context: () => TEST_CONTEXT };

export async function testConnection(deps: ServiceDeps, ctx: JobContext) {
  const input = ctx.job.input as { params: { mgmt_host: string; transports?: string[]; ssh_port?: number; telnet_port?: number; snmp_port?: number; driver_id?: string; driver_settings?: Record<string, unknown>; collector_id?: string }; sealed?: Sealed; cli_credential_set_id?: string; snmp_credential_set_id?: string };
  try {
    const secrets: TestSecrets = input.sealed ? JSON.parse(deps.master.open(input.sealed, TEST_CONTEXT)) : {};
    const creds = await ctx.tx(async (tx) => ({
      cli: secrets.cli ?? (input.cli_credential_set_id ? await openCredential(tx, deps.master, input.cli_credential_set_id) : null),
      snmp: secrets.snmp ?? (input.snmp_credential_set_id ? await openCredential(tx, deps.master, input.snmp_credential_set_id) : null),
    }));
    const p = input.params;
    const conn = await connect(deps, {
      tenantId: ctx.job.tenant_id, oltId: null, jobId: ctx.job.id, host: p.mgmt_host, transports: p.transports ?? ['ssh', 'snmp'],
      sshPort: p.ssh_port ?? 22, telnetPort: p.telnet_port ?? 23, snmpPort: p.snmp_port ?? 161, cli: creds.cli, snmp: creds.snmp,
      driverId: p.driver_id ?? null, settings: p.driver_settings ?? {}, pinnedHostKey: null, collectorId: p.collector_id ?? null,
    }, ctx.signal);
    try {
      return {
        ok: !!conn.session, checks: conn.checks, driver: describe(conn),
        identity: conn.session?.identity ?? null, capabilities: conn.session ? conn.session.capabilities : null,
        facts: { sys_descr: conn.facts.sys_descr ?? null, sys_object_id: conn.facts.sys_object_id ?? null, sys_name: conn.facts.sys_name ?? null },
        ssh_host_key: conn.hostKey,
      };
    } finally { await conn.close(); }
  } finally {
    // Inline secrets never outlive the job.
    await ctx.tx((tx) => sql`UPDATE ops.job SET input = input - 'sealed' WHERE id = ${ctx.job.id}`.execute(tx));
  }
}

/** Leader-only: queue syncs for OLTs whose last sync is older than their interval (default 6 h). */
export async function scheduleSyncs(db: Database, enqueueFor: (tx: Tx, tenantId: string, oltId: string) => Promise<void>, limit = 200): Promise<number> {
  const due = await db.system(async (tx) => (await sql<{ id: string; tenant_id: string }>`
    SELECT o.id, o.tenant_id FROM inv.olt o
     WHERE o.deleted_at IS NULL AND o.lifecycle IN ('staging', 'active') AND (o.cli_credential_id IS NOT NULL OR o.snmp_credential_id IS NOT NULL)
       AND coalesce(o.last_inventory_sync_at, o.created_at - interval '100 years') < now() - make_interval(hours => CASE WHEN o.driver_settings->>'sync_interval_hours' ~ '^[0-9]{1,4}$' THEN greatest(1, (o.driver_settings->>'sync_interval_hours')::int) ELSE 6 END)
       AND (o.reachability <> 'unreachable' OR coalesce(o.reachability_changed_at, now()) < now() - interval '15 minutes')
       AND NOT EXISTS (SELECT 1 FROM ops.job j WHERE j.olt_id = o.id AND j.kind = 'olt.sync' AND (j.status IN ('queued', 'running') OR j.queued_at > now() - interval '15 minutes'))
     ORDER BY o.last_inventory_sync_at NULLS FIRST LIMIT ${limit}`.execute(tx)).rows);
  for (const o of due) await db.tenant(o.tenant_id, (tx) => enqueueFor(tx, o.tenant_id, o.id));
  return due.length;
}
