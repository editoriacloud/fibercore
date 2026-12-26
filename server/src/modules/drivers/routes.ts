/** Device routes (module 5): connection test, sync, host-key reset and the driver catalogue. */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { type Keyring } from '../../platform/crypto.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, type JobRow } from '../../platform/jobs.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import { idParams, UUID } from '../iam/http.ts';
import { loadOlt } from '../inventory/olts.ts';
import { canOnOlt } from '../inventory/scope.ts';
import { sendJob } from '../jobs/index.ts';
import type { DriverRegistry } from './registry.ts';
import { TEST_CONTEXT, type TestSecrets } from './service.ts';

const port = { type: 'integer', minimum: 1, maximum: 65535 } as const;
const WAIT = { type: 'object', additionalProperties: false, properties: { wait: { type: 'integer', minimum: 0, maximum: 60, default: 0 } } } as const;
const CRED = {
  type: 'object', additionalProperties: false, required: ['kind'],
  properties: { kind: { type: 'string', enum: ['ssh', 'telnet', 'snmp_v2c', 'snmp_v3'] }, params: { type: 'object', maxProperties: 10, additionalProperties: { type: 'string', maxLength: 256 } }, secret: { type: 'object', maxProperties: 10, additionalProperties: { type: 'string', maxLength: 16384 } } },
} as const;
type CredIn = { kind: string; params?: Record<string, string>; secret?: Record<string, string> };

function checkCred(slot: 'cli_credentials' | 'snmp_credentials', c: CredIn | undefined) {
  if (!c) return;
  const errors: { path: string; code: string; message: string }[] = [];
  const cli = slot === 'cli_credentials';
  if (cli !== (c.kind === 'ssh' || c.kind === 'telnet')) errors.push({ path: `/${slot}/kind`, code: 'wrong_kind', message: cli ? 'ssh or telnet' : 'snmp_v2c or snmp_v3' });
  if ((c.kind === 'ssh' || c.kind === 'telnet' || c.kind === 'snmp_v3') && !c.params?.username) errors.push({ path: `/${slot}/params/username`, code: 'required', message: 'required' });
  if (c.kind === 'ssh' && !c.secret?.password && !c.secret?.private_key) errors.push({ path: `/${slot}/secret`, code: 'required', message: 'a password or a private_key' });
  if (c.kind === 'telnet' && !c.secret?.password) errors.push({ path: `/${slot}/secret/password`, code: 'required', message: 'required' });
  if (c.kind === 'snmp_v2c' && !c.secret?.read_community) errors.push({ path: `/${slot}/secret/read_community`, code: 'required', message: 'required' });
  if (c.kind === 'snmp_v3' && !c.params?.security_level) errors.push({ path: `/${slot}/params/security_level`, code: 'required', message: 'required' });
  if (errors.length) throw new Problem('validation_failed', 'The credentials are not valid.', { errors });
}

export function driverRoutes(db: Database, master: Keyring, registry: DriverRegistry, poke: () => void) {
  return async (api: FastifyInstance) => {
    api.get('/drivers', { config: { permission: 'olt:read' } }, async () => ({ data: registry.describe(), refused: registry.refused }));

    api.post('/olts/test-connection', {
      config: { permission: 'olt:write' },
      schema: {
        querystring: WAIT,
        body: { type: 'object', additionalProperties: false, required: ['mgmt_host'], properties: {
          mgmt_host: { type: 'string', minLength: 1, maxLength: 253 },
          transports: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['ssh', 'telnet', 'snmp'] } },
          ssh_port: port, telnet_port: port, snmp_port: port,
          cli_credentials: CRED, snmp_credentials: CRED, cli_credential_set_id: UUID, snmp_credential_set_id: UUID,
          driver_id: { type: 'string', maxLength: 100 }, driver_settings: { type: 'object', maxProperties: 50 }, collector_id: UUID } },
      },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as Record<string, unknown> & { cli_credentials?: CredIn; snmp_credentials?: CredIn; cli_credential_set_id?: string; snmp_credential_set_id?: string; driver_id?: string };
      checkCred('cli_credentials', b.cli_credentials);
      checkCred('snmp_credentials', b.snmp_credentials);
      if (b.cli_credentials && b.cli_credential_set_id) throw new Problem('validation_failed', 'Give cli_credentials or cli_credential_set_id, not both.');
      if (b.snmp_credentials && b.snmp_credential_set_id) throw new Problem('validation_failed', 'Give snmp_credentials or snmp_credential_set_id, not both.');
      if (b.driver_id && !registry.get(b.driver_id)) throw new Problem('validation_failed', `Driver ${b.driver_id} is not installed.`, { errors: [{ path: '/driver_id', code: 'unknown_driver', message: 'see GET /drivers' }] });
      const secrets: TestSecrets = {};
      const inline = (c: CredIn) => ({ id: 'inline', kind: c.kind as 'ssh', params: c.params ?? {}, secret: c.secret ?? {} });
      if (b.cli_credentials) secrets.cli = inline(b.cli_credentials);
      if (b.snmp_credentials) secrets.snmp = inline(b.snmp_credentials);
      const params = Object.fromEntries(['mgmt_host', 'transports', 'ssh_port', 'telnet_port', 'snmp_port', 'driver_id', 'driver_settings', 'collector_id'].filter((k) => k in b).map((k) => [k, b[k]]));
      const job = await db.tenant(p.tenantId, async (tx) => {
        for (const id of [b.cli_credential_set_id, b.snmp_credential_set_id]) if (id && !(await sql`SELECT 1 FROM inv.credential_set WHERE id = ${id}`.execute(tx)).rows.length) throw new Problem('validation_failed', 'No such credential set.', { errors: [{ path: id === b.cli_credential_set_id ? '/cli_credential_set_id' : '/snmp_credential_set_id', code: 'unknown_credential_set', message: 'no such credential set' }] });
        if (b.collector_id && !(await sql`SELECT 1 FROM ops.collector WHERE id = ${b.collector_id} AND revoked_at IS NULL`.execute(tx)).rows.length) throw new Problem('validation_failed', 'No such collector.', { errors: [{ path: '/collector_id', code: 'unknown_collector', message: 'no such collector' }] });
        const j = await enqueue(tx, {
          tenantId: p.tenantId, kind: 'olt.test_connection', priority: 2, maxAttempts: 1, requestedBy: { type: p.type, id: p.id }, requestId: String(req.id),
          input: { params, ...(b.cli_credential_set_id ? { cli_credential_set_id: b.cli_credential_set_id } : {}), ...(b.snmp_credential_set_id ? { snmp_credential_set_id: b.snmp_credential_set_id } : {}),
            ...(secrets.cli || secrets.snmp ? { sealed: master.seal(JSON.stringify(secrets), TEST_CONTEXT) } : {}) },
        });
        await auditInTx(req, tx, { targetType: 'olt', metadata: { job_id: j.id, mgmt_host: b.mgmt_host } });
        return j;
      });
      poke();
      return sendJob(db, p.tenantId, reply, job, (req.query as { wait: number }).wait);
    });

    api.post('/olts/:id/sync', {
      config: { permission: 'olt:sync' },
      schema: { params: idParams(), querystring: WAIT, body: { type: ['object', 'null'], additionalProperties: false, properties: {
        scope: { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['inventory', 'profiles', 'vlans', 'onus'] } }, import_onus: { type: 'boolean' } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = (req.body ?? {}) as { scope?: string[]; import_onus?: boolean };
      const job = await db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id);
        if (!canOnOlt(p, 'olt:sync', o)) throw new Problem('permission_denied', 'This needs the olt:sync permission for this OLT.', { permission: 'olt:sync' });
        if (b.import_onus && !canOnOlt(p, 'onu:provision', o)) throw new Problem('permission_denied', 'Importing ONUs needs the onu:provision permission for this OLT.', { permission: 'onu:provision' });
        if (o.lifecycle === 'planned' || o.lifecycle === 'decommissioned') throw new Problem('conflict', `The OLT is ${o.lifecycle}; only staging, active and maintenance OLTs are synchronised.`);
        const running = (await sql<JobRow>`SELECT * FROM ops.job WHERE olt_id = ${o.id} AND kind = 'olt.sync' AND status IN ('queued', 'running') ORDER BY queued_at LIMIT 1`.execute(tx)).rows[0];
        if (running) return running;
        const j = await enqueue(tx, { tenantId: p.tenantId, kind: 'olt.sync', oltId: o.id, target: { type: 'olt', id: o.id }, priority: 3, maxAttempts: 1, requestedBy: { type: p.type, id: p.id }, requestId: String(req.id), input: { scope: b.import_onus ? [...new Set([...(b.scope ?? ['inventory']), 'onus'])] : b.scope ?? ['inventory'], import_onus: b.import_onus === true } });
        await auditInTx(req, tx, { targetType: 'olt', targetId: o.id, metadata: { job_id: j.id } });
        return j;
      });
      poke();
      return sendJob(db, p.tenantId, reply, job, (req.query as { wait: number }).wait);
    });

    api.delete('/olts/:id/ssh-host-key', { config: { permission: 'olt:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      await db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id, 'olt:write', true);
        const before = (await sql<{ ssh_host_key: string | null }>`SELECT ssh_host_key FROM inv.olt WHERE id = ${o.id}`.execute(tx)).rows[0]!.ssh_host_key;
        await sql`UPDATE inv.olt SET ssh_host_key = NULL, ssh_host_key_at = NULL WHERE id = ${o.id}`.execute(tx);
        await auditInTx(req, tx, { action: 'olt.ssh_host_key.clear', targetType: 'olt', targetId: o.id, metadata: { previous: before } });
      });
      return reply.code(204).send();
    });
  };
}
