/** Provisioning and discovery routes (module 6, FC-P4-001 §ONUs/Discovery). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { enqueue, type JobRow } from '../../platform/jobs.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import type { Principal } from '../iam/grants.ts';
import { idParams, UUID } from '../iam/http.ts';
import { loadOnu } from '../inventory/index.ts';
import { loadOlt } from '../inventory/olts.ts';
import { assertTenantWide, canOnOlt, oltScope } from '../inventory/scope.ts';
import { sendJob } from '../jobs/index.ts';
import { normalizeSerial } from '../inventory/index.ts';
import { ACTIONS, createProvision, type EngineDeps } from './engine.ts';

const WAIT = { wait: { type: 'integer', minimum: 0, maximum: 60, default: 0 } } as const;
const LOCATION = { type: 'object', additionalProperties: false, required: ['lat', 'lng'], properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 } } } as const;
const SERIAL = { type: 'string', minLength: 12, maxLength: 17 } as const;
const OVERRIDES = { type: 'object', maxProperties: 50 } as const;
const DESC = { type: 'string', maxLength: 500 } as const;
const EXT = { type: 'string', minLength: 1, maxLength: 128 } as const;
type Wait = { wait: number };

function needOnOlt(p: Principal, perm: Parameters<typeof canOnOlt>[1], olt: { id: string; site_id: string | null }) {
  if (!canOnOlt(p, perm, olt)) throw new Problem('permission_denied', `This needs the ${perm} permission for this OLT.`, { permission: perm });
}
const serialOrFail = (s: string, path = '/serial_number') => {
  const v = normalizeSerial(s);
  if (!v) throw new Problem('validation_failed', 'Not a GPON serial number.', { errors: [{ path, code: 'invalid', message: 'expected e.g. HWTC1A2B3C4D or its 16-hex form' }] });
  return v;
};
const actor = (p: Principal) => ({ type: p.type, id: p.id }) as { type: JobRow['requested_by_type']; id: string | null };

export function provisioningRoutes(db: Database, deps: EngineDeps, cursors: Cursors, poke: () => void) {
  /** Queues a job on an ONU after the permission and capability checks. */
  async function onuJob(req: FastifyRequest, perm: Parameters<typeof canOnOlt>[1], fn: (tx: Tx, onu: Awaited<ReturnType<typeof loadOnu>>, p: Principal) => Promise<JobRow>) {
    const p = principalOf(req);
    return db.tenant(p.tenantId, async (tx) => {
      const onu = await loadOnu(tx, p, (req.params as { id: string }).id, true);
      needOnOlt(p, perm, { id: onu.olt_id, site_id: onu.site_id });
      return fn(tx, onu, p);
    });
  }

  return async (api: FastifyInstance) => {
    // ---- ONU lifecycle ------------------------------------------------------
    api.post('/onus', {
      config: { permission: 'onu:provision' },
      schema: {
        querystring: { type: 'object', additionalProperties: false, properties: { ...WAIT, dry_run: { type: 'boolean', default: false } } },
        body: { type: 'object', additionalProperties: false, required: ['olt_id', 'pon_port_id', 'serial_number', 'service_template_id'], properties: {
          olt_id: UUID, pon_port_id: UUID, onu_index: { type: 'integer', minimum: 0, maximum: 1023 }, serial_number: SERIAL,
          model_id: UUID, service_template_id: UUID, service_template_version: { type: 'integer', minimum: 1 }, overrides: OVERRIDES,
          description: DESC, external_ref: EXT, address: DESC, location: LOCATION, tags: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 50 } } } },
      },
    }, async (req, reply) => {
      const p = principalOf(req);
      const q = req.query as Wait & { dry_run: boolean };
      const b = req.body as { olt_id: string; pon_port_id: string; onu_index?: number; serial_number: string; model_id?: string; service_template_id: string; service_template_version?: number; overrides?: Record<string, unknown>; description?: string; external_ref?: string; address?: string; location?: { lat: number; lng: number }; tags?: string[] };
      const job = await db.tenant(p.tenantId, async (tx) => {
        const olt = await loadOlt(tx, p, b.olt_id);
        needOnOlt(p, 'onu:provision', olt);
        const r = await createProvision(tx, deps, {
          tenantId: p.tenantId, actor: actor(p), requestId: String(req.id), oltId: olt.id, ponPortId: b.pon_port_id, serial: b.serial_number,
          templateId: b.service_template_id, dryRun: q.dry_run,
          ...(b.onu_index !== undefined ? { onuIndex: b.onu_index } : {}), ...(b.service_template_version ? { templateVersion: b.service_template_version } : {}),
          ...(b.overrides ? { overrides: b.overrides } : {}), ...(b.model_id ? { modelId: b.model_id } : {}), ...(b.description ? { description: b.description } : {}),
          ...(b.external_ref ? { externalRef: b.external_ref } : {}), ...(b.address ? { address: b.address } : {}), ...(b.location ? { location: b.location } : {}), ...(b.tags ? { tags: b.tags } : {}),
        });
        if (!q.dry_run) await auditInTx(req, tx, { action: 'onu.provision', targetType: 'onu', targetId: r.onuId, metadata: { job_id: r.job.id, olt_id: olt.id, serial_number: normalizeSerial(b.serial_number), template_id: b.service_template_id } });
        return r.job;
      });
      poke();
      return sendJob(db, p.tenantId, reply, job, q.wait, true);
    });

    api.delete('/onus/:id', {
      config: { permission: 'onu:delete' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { ...WAIT, force: { type: 'boolean', default: false }, dry_run: { type: 'boolean', default: false } } } },
    }, async (req, reply) => {
      const q = req.query as Wait & { force: boolean; dry_run: boolean };
      const job = await onuJob(req, 'onu:delete', async (tx, onu, p) => {
        const st = onu.provisioning_status as string;
        if (st === 'provisioning' || st === 'deprovisioning') throw new Problem('conflict', `The ONU is ${st}; wait for its job to finish.`);
        if (!q.dry_run) await sql`UPDATE inv.onu SET provisioning_status = 'deprovisioning', updated_at = now(), version = version + 1 WHERE id = ${onu.id}`.execute(tx);
        const j = await enqueue(tx, { tenantId: p.tenantId, kind: 'onu.delete', oltId: onu.olt_id, target: { type: 'onu', id: onu.id }, priority: 3, maxAttempts: 1, dryRun: q.dry_run,
          requestedBy: actor(p), requestId: String(req.id), input: { onu_id: onu.id, force: q.force, previous_status: st } });
        if (!q.dry_run) await auditInTx(req, tx, { action: 'onu.delete', targetType: 'onu', targetId: onu.id, metadata: { job_id: j.id, force: q.force, serial_number: onu.serial_number } });
        return j;
      });
      poke();
      return sendJob(db, principalOf(req).tenantId, reply, job, q.wait, true);
    });

    const ACTION_PERM = { enable: 'onu:suspend', disable: 'onu:suspend', suspend: 'onu:suspend', resume: 'onu:suspend', reboot: 'onu:reboot' } as const;
    for (const action of Object.keys(ACTIONS) as (keyof typeof ACTIONS)[]) {
      api.post(`/onus/:id/${action}`, {
        config: { permission: ACTION_PERM[action] },
        schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { ...WAIT } }, body: { type: ['object', 'null'], additionalProperties: false, properties: { reason: DESC } } },
      }, async (req, reply) => {
        const job = await onuJob(req, ACTION_PERM[action], async (tx, onu, p) => {
          if (onu.provisioning_status !== 'provisioned') throw new Problem('conflict', `The ONU is ${String(onu.provisioning_status)}; only provisioned ONUs can be changed.`);
          const caps = (await sql<{ c: Record<string, { support: string }> }>`SELECT capabilities AS c FROM inv.olt WHERE id = ${onu.olt_id}`.execute(tx)).rows[0]!.c;
          const cap = `onu.${ACTIONS[action]}`;
          if (!caps[cap] || caps[cap]!.support === 'none') throw new Problem('capability_not_supported', `The OLT's driver does not support ${cap}.`, { capability: cap });
          const j = await enqueue(tx, { tenantId: p.tenantId, kind: 'onu.action', oltId: onu.olt_id, target: { type: 'onu', id: onu.id }, priority: 2, maxAttempts: 2,
            requestedBy: actor(p), requestId: String(req.id), input: { onu_id: onu.id, action } });
          await auditInTx(req, tx, { action: `onu.${action}`, targetType: 'onu', targetId: onu.id, metadata: { job_id: j.id, reason: (req.body as { reason?: string } | null)?.reason ?? null } });
          return j;
        });
        poke();
        return sendJob(db, principalOf(req).tenantId, reply, job, (req.query as Wait).wait, true);
      });
    }
    api.post('/onus/:id/factory-reset', { config: { permission: 'onu:factory_reset' }, schema: { params: idParams(), body: { type: ['object', 'null'], additionalProperties: false, properties: { reason: DESC } } } }, async (req) => {
      await onuJob(req, 'onu:factory_reset', async () => { throw new Problem('capability_not_supported', 'Factory reset needs TR-069 (ACS) management, which is not configured.', { capability: 'onu.factory_reset' }); });
    });

    // ---- Discovery ------------------------------------------------------------
    api.get('/discovery/unauthorized-onus', {
      config: { permission: 'discovery:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, olt_id: UUID, pon_port_id: UUID,
        status: { type: 'string', enum: ['pending', 'authorizing', 'ignored', 'gone', 'all'], default: 'pending' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; olt_id?: string; pon_port_id?: string; status: string };
      const c = cursors.decode<{ t: string; id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; last_seen_at: Date }>`
        SELECT d.id, d.olt_id, o.name AS olt_name, d.pon_port_id, pp.name AS pon_port, d.serial_number, d.mac_address::text, d.loid, d.vendor_code, d.equipment_id,
               d.firmware_version, d.rx_dbm, d.status, d.ignored_until, d.first_seen_at, d.last_seen_at, d.last_job_id
          FROM prov.unauthorized_onu d JOIN inv.olt o ON o.id = d.olt_id JOIN inv.olt_port pp ON pp.id = d.pon_port_id
         WHERE ${oltScope(p, 'discovery:read', 'o')} AND o.deleted_at IS NULL
           AND ${q.status === 'all' ? sql`true` : sql`d.status = ${q.status}`}
           AND ${q.olt_id ? sql`d.olt_id = ${q.olt_id}` : sql`true`} AND ${q.pon_port_id ? sql`d.pon_port_id = ${q.pon_port_id}` : sql`true`}
           AND ${c ? sql`(d.last_seen_at, d.id) < (${c.t}::timestamptz, ${c.id}::uuid)` : sql`true`}
         ORDER BY d.last_seen_at DESC, d.id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ t: l.last_seen_at.toISOString(), id: l.id }));
    });

    async function loadFound(tx: Tx, p: Principal, id: string, perm: 'discovery:authorize') {
      const d = (await sql<{ id: string; olt_id: string; site_id: string | null; pon_port_id: string; serial_number: string | null; status: string }>`
        SELECT d.id, d.olt_id, o.site_id, d.pon_port_id, d.serial_number, d.status FROM prov.unauthorized_onu d JOIN inv.olt o ON o.id = d.olt_id
         WHERE d.id = ${id} AND ${oltScope(p, 'discovery:read', 'o')} FOR UPDATE OF d`.execute(tx)).rows[0];
      if (!d) throw new Problem('not_found', 'No such unconfigured ONU.');
      needOnOlt(p, perm, { id: d.olt_id, site_id: d.site_id });
      return d;
    }

    api.post('/discovery/unauthorized-onus/:id/authorize', {
      config: { permission: 'discovery:authorize' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { ...WAIT, dry_run: { type: 'boolean', default: false } } },
        body: { type: 'object', additionalProperties: false, required: ['service_template_id'], properties: {
          service_template_id: UUID, service_template_version: { type: 'integer', minimum: 1 }, model_id: UUID, onu_index: { type: 'integer', minimum: 0, maximum: 1023 },
          description: DESC, external_ref: EXT, address: DESC, overrides: OVERRIDES, location: LOCATION } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const b = req.body as { service_template_id: string; service_template_version?: number; model_id?: string; onu_index?: number; description?: string; external_ref?: string; address?: string; overrides?: Record<string, unknown>; location?: { lat: number; lng: number } };
      const job = await db.tenant(p.tenantId, async (tx) => {
        const d = await loadFound(tx, p, (req.params as { id: string }).id, 'discovery:authorize');
        if (d.status === 'authorizing') throw new Problem('conflict', 'This ONU is already being authorized.');
        if (!d.serial_number) throw new Problem('capability_not_supported', 'Only serial-number authorization is supported in this release.');
        const r = await createProvision(tx, deps, {
          tenantId: p.tenantId, actor: actor(p), requestId: String(req.id), oltId: d.olt_id, ponPortId: d.pon_port_id, serial: d.serial_number, templateId: b.service_template_id, unauthorizedId: d.id, dryRun: (req.query as { dry_run: boolean }).dry_run,
          ...(b.service_template_version ? { templateVersion: b.service_template_version } : {}), ...(b.model_id ? { modelId: b.model_id } : {}), ...(b.onu_index !== undefined ? { onuIndex: b.onu_index } : {}),
          ...(b.description ? { description: b.description } : {}), ...(b.external_ref ? { externalRef: b.external_ref } : {}), ...(b.address ? { address: b.address } : {}),
          ...(b.overrides ? { overrides: b.overrides } : {}), ...(b.location ? { location: b.location } : {}),
        });
        if (!(req.query as { dry_run: boolean }).dry_run) await auditInTx(req, tx, { action: 'onu.authorize', targetType: 'onu', targetId: r.onuId, metadata: { job_id: r.job.id, unauthorized_onu_id: d.id, serial_number: d.serial_number, template_id: b.service_template_id } });
        return r.job;
      });
      poke();
      return sendJob(db, p.tenantId, reply, job, (req.query as Wait).wait, true);
    });

    api.post('/discovery/unauthorized-onus/:id/ignore', {
      config: { permission: 'discovery:authorize' },
      schema: { params: idParams(), body: { type: ['object', 'null'], additionalProperties: false, properties: { until: { type: ['string', 'null'], format: 'date-time' } } } },
    }, async (req) => {
      const p = principalOf(req);
      const until = (req.body as { until?: string | null } | null)?.until ?? null;
      return db.tenant(p.tenantId, async (tx) => {
        const d = await loadFound(tx, p, (req.params as { id: string }).id, 'discovery:authorize');
        if (d.status === 'authorizing') throw new Problem('conflict', 'This ONU is being authorized.');
        const r = (await sql`UPDATE prov.unauthorized_onu SET status = 'ignored', ignored_until = ${until} WHERE id = ${d.id} RETURNING id, status, ignored_until`.execute(tx)).rows[0];
        await auditInTx(req, tx, { action: 'onu.discovery.ignore', targetType: 'unauthorized_onu', targetId: d.id, metadata: { serial_number: d.serial_number, until } });
        return r;
      });
    });

    api.post('/olts/:id/discover', {
      config: { permission: 'discovery:authorize' },
      schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { ...WAIT } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      const job = await db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id);
        needOnOlt(p, 'discovery:authorize', o);
        const caps = (await sql<{ c: Record<string, { support: string }> }>`SELECT capabilities AS c FROM inv.olt WHERE id = ${o.id}`.execute(tx)).rows[0]!.c;
        if (!caps['onu.discover'] || caps['onu.discover'].support === 'none') throw new Problem('capability_not_supported', 'The OLT\'s driver cannot list unconfigured ONUs; synchronise the OLT first.', { capability: 'onu.discover' });
        const running = (await sql<JobRow>`SELECT * FROM ops.job WHERE olt_id = ${o.id} AND kind = 'olt.discover' AND status IN ('queued', 'running') LIMIT 1`.execute(tx)).rows[0];
        return running ?? enqueue(tx, { tenantId: p.tenantId, kind: 'olt.discover', oltId: o.id, target: { type: 'olt', id: o.id }, priority: 2, maxAttempts: 1, requestedBy: actor(p), requestId: String(req.id), input: {} });
      });
      poke();
      return sendJob(db, p.tenantId, reply, job, (req.query as Wait).wait);
    });

    api.get('/olts/:id/profiles', { config: { permission: 'olt:read' }, schema: { params: idParams(), querystring: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', maxLength: 32 } } } } }, async (req) => {
      const p = principalOf(req);
      const kind = (req.query as { kind?: string }).kind;
      return db.tenant(p.tenantId, async (tx) => {
        const o = await loadOlt(tx, p, (req.params as { id: string }).id);
        const data = (await sql`SELECT id, kind, vendor_ref, name, attributes, managed, synced_at FROM svc.vendor_profile WHERE olt_id = ${o.id} AND removed_at IS NULL AND ${kind ? sql`kind = ${kind}` : sql`true`} ORDER BY kind, name`.execute(tx)).rows;
        return { data };
      });
    });

    // ---- Pre-registered (expected) ONUs ----------------------------------------
    const EXPECTED_COLS = sql`id, serial_number, mac_address::text, loid, template_id, external_ref, description, scope_type, scope_id, overrides, status, matched_onu_id, matched_at, job_id, expires_at, created_by_type, created_by_id, created_at, updated_at, version`;
    api.get('/expected-onus', {
      config: { permission: 'discovery:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: { type: 'string', enum: ['waiting', 'matched', 'provisioned', 'failed', 'expired', 'cancelled'] }, serial_number: SERIAL } } },
    }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'discovery:read');
      const q = req.query as { limit: number; cursor?: string; status?: string; serial_number?: string };
      const c = cursors.decode<{ id: string }>(q.cursor);
      const sn = q.serial_number ? normalizeSerial(q.serial_number) : null;
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string }>`SELECT ${EXPECTED_COLS} FROM prov.expected_onu
        WHERE ${q.status ? sql`status = ${q.status}` : sql`true`} AND ${q.serial_number ? sql`serial_number = ${sn}` : sql`true`} AND ${c ? sql`id < ${c.id}` : sql`true`}
        ORDER BY id DESC LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ id: l.id }));
    });

    api.post('/expected-onus', {
      config: { permission: 'onu:provision' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['serial_number', 'service_template_id'], properties: {
        serial_number: SERIAL, service_template_id: UUID, overrides: OVERRIDES, description: DESC, external_ref: EXT, expires_at: { type: 'string', format: 'date-time' },
        scope: { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { type: 'string', enum: ['tenant', 'site', 'olt', 'pon_port'] }, id: UUID } } } } },
    }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'onu:provision');
      const b = req.body as { serial_number: string; service_template_id: string; overrides?: Record<string, unknown>; description?: string; external_ref?: string; expires_at?: string; scope?: { type: string; id?: string } };
      const serial = serialOrFail(b.serial_number);
      const scope = b.scope ?? { type: 'tenant' };
      if ((scope.type === 'tenant') !== !scope.id) throw new Problem('validation_failed', 'scope.id is required except for the tenant scope.', { errors: [{ path: '/scope/id', code: 'invalid', message: 'give an id for site, olt and pon_port scopes only' }] });
      const r = await db.tenant(p.tenantId, async (tx) => {
        const t = (await sql<{ status: string }>`SELECT status FROM svc.service_template WHERE id = ${b.service_template_id}`.execute(tx)).rows[0];
        if (!t) throw new Problem('validation_failed', 'No such service template.', { errors: [{ path: '/service_template_id', code: 'unknown_template', message: 'not found' }] });
        if (t.status !== 'active') throw new Problem('template_incompatible', `The service template is ${t.status}.`);
        const table = { site: sql`inv.site`, olt: sql`inv.olt`, pon_port: sql`inv.olt_port`, tenant: null }[scope.type as 'site'];
        if (table && !(await sql`SELECT 1 FROM ${table} WHERE id = ${scope.id!}`.execute(tx)).rows.length) throw new Problem('validation_failed', `No such ${scope.type}.`, { errors: [{ path: '/scope/id', code: 'unknown', message: 'not found' }] });
        if ((await sql`SELECT 1 FROM inv.onu WHERE serial_number = ${serial} AND deleted_at IS NULL`.execute(tx)).rows.length) throw new Problem('duplicate_identifier', `An ONU with serial ${serial} is already provisioned.`, { field: 'serial_number' });
        try {
          const row = (await sql<{ id: string }>`INSERT INTO prov.expected_onu (tenant_id, serial_number, template_id, overrides, description, external_ref, scope_type, scope_id, expires_at, created_by_type, created_by_id)
            VALUES (${p.tenantId}, ${serial}, ${b.service_template_id}, ${JSON.stringify(b.overrides ?? {})}::jsonb, ${b.description ?? null}, ${b.external_ref ?? null}, ${scope.type}, ${scope.id ?? null}, ${b.expires_at ?? null}, ${p.type}, ${p.id})
            RETURNING ${EXPECTED_COLS}`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { action: 'expected_onu.create', targetType: 'expected_onu', targetId: row.id, metadata: { serial_number: serial, template_id: b.service_template_id } });
          return row;
        } catch (e) {
          if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', `Serial ${serial} is already pre-registered.`, { field: 'serial_number' });
          throw e;
        }
      });
      // A pre-registered ONU that is already waiting unconfigured is picked up by the next discovery round.
      return reply.code(201).header('location', `/api/v1/expected-onus/${r.id}`).send(r);
    });

    api.get('/expected-onus/:id', { config: { permission: 'discovery:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'discovery:read');
      const r = await db.tenant(p.tenantId, async (tx) => (await sql`SELECT ${EXPECTED_COLS} FROM prov.expected_onu WHERE id = ${(req.params as { id: string }).id}`.execute(tx)).rows[0]);
      if (!r) throw new Problem('not_found', 'No such pre-registration.');
      return r;
    });

    api.delete('/expected-onus/:id', { config: { permission: 'onu:provision' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'onu:provision');
      await db.tenant(p.tenantId, async (tx) => {
        const r = (await sql<{ status: string; serial_number: string }>`SELECT status, serial_number FROM prov.expected_onu WHERE id = ${(req.params as { id: string }).id} FOR UPDATE`.execute(tx)).rows[0];
        if (!r) throw new Problem('not_found', 'No such pre-registration.');
        if (r.status === 'matched') throw new Problem('conflict', 'This ONU is being provisioned; delete the ONU instead.');
        if (r.status === 'waiting') await sql`UPDATE prov.expected_onu SET status = 'cancelled', updated_at = now(), version = version + 1 WHERE id = ${(req.params as { id: string }).id}`.execute(tx);
        await auditInTx(req, tx, { action: 'expected_onu.cancel', targetType: 'expected_onu', targetId: (req.params as { id: string }).id, metadata: { serial_number: r.serial_number } });
      });
      return reply.code(204).send();
    });

    // ---- Auto-authorization rules -------------------------------------------------
    const RULE_BODY = {
      name: { type: 'string', minLength: 1, maxLength: 100 }, priority: { type: 'integer', minimum: 0, maximum: 10000 }, enabled: { type: 'boolean' },
      match: { type: 'object', additionalProperties: false, properties: {
        olt_ids: { type: 'array', maxItems: 100, items: UUID }, pon_port_ids: { type: 'array', maxItems: 500, items: UUID },
        sn_prefixes: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^[A-Za-z0-9]{1,12}$' } }, models: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 64 } } } },
      action: { type: 'object', additionalProperties: false, required: ['template_id'], properties: { template_id: UUID, description_pattern: { type: 'string', maxLength: 128 } } },
    } as const;
    const RULE_COLS = sql`id, name, priority, enabled, match, action, hit_count::int AS hit_count, last_hit_at, created_at, updated_at, version`;
    type RuleIn = { name?: string; priority?: number; enabled?: boolean; match?: Record<string, string[]>; action?: { template_id: string } };
    async function checkRule(tx: Tx, b: RuleIn) {
      if (b.match && !Object.values(b.match).some((v) => v.length)) throw new Problem('validation_failed', 'A rule needs at least one match condition; one that matches every ONU is refused.', { errors: [{ path: '/match', code: 'empty', message: 'give olt_ids, pon_port_ids, sn_prefixes or models' }] });
      if (b.action && !(await sql`SELECT 1 FROM svc.service_template WHERE id = ${b.action.template_id} AND status = 'active'`.execute(tx)).rows.length) throw new Problem('validation_failed', 'No such active service template.', { errors: [{ path: '/action/template_id', code: 'unknown_template', message: 'not found or not active' }] });
      if (b.match) b.match = Object.fromEntries(Object.entries(b.match).map(([k, v]) => [k, k === 'sn_prefixes' ? v.map((s) => s.toUpperCase()) : v]));
    }

    api.get('/auto-authorization-rules', { config: { permission: 'discovery:read' } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'discovery:read');
      return { data: await db.tenant(p.tenantId, async (tx) => (await sql`SELECT ${RULE_COLS} FROM prov.auto_auth_rule ORDER BY priority, created_at`.execute(tx)).rows) };
    });

    api.post('/auto-authorization-rules', { config: { permission: 'onu:provision' }, schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'match', 'action'], properties: RULE_BODY } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'onu:provision');
      const b = req.body as Required<RuleIn>;
      const r = await db.tenant(p.tenantId, async (tx) => {
        await checkRule(tx, b);
        try {
          const row = (await sql<{ id: string }>`INSERT INTO prov.auto_auth_rule (tenant_id, name, priority, enabled, match, action) VALUES (${p.tenantId}, ${b.name}, ${b.priority ?? 100}, ${b.enabled ?? true}, ${JSON.stringify(b.match)}::jsonb, ${JSON.stringify(b.action)}::jsonb) RETURNING ${RULE_COLS}`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { action: 'auto_auth_rule.create', targetType: 'auto_auth_rule', targetId: row.id, metadata: { name: b.name } });
          return row;
        } catch (e) { if (isUniqueViolation(e)) throw new Problem('conflict', `A rule named "${b.name}" exists.`); throw e; }
      });
      return reply.code(201).send(r);
    });

    api.patch('/auto-authorization-rules/:id', { config: { permission: 'onu:provision' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: RULE_BODY } } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'onu:provision');
      const b = req.body as RuleIn;
      return db.tenant(p.tenantId, async (tx) => {
        await checkRule(tx, b);
        const row = (await sql<{ id: string }>`UPDATE prov.auto_auth_rule SET name = coalesce(${b.name ?? null}, name), priority = coalesce(${b.priority ?? null}::int, priority), enabled = coalesce(${b.enabled ?? null}::boolean, enabled),
          match = coalesce(${b.match ? JSON.stringify(b.match) : null}::jsonb, match), action = coalesce(${b.action ? JSON.stringify(b.action) : null}::jsonb, action), updated_at = now(), version = version + 1
          WHERE id = ${(req.params as { id: string }).id} RETURNING ${RULE_COLS}`.execute(tx).catch((e) => { if (isUniqueViolation(e)) throw new Problem('conflict', 'A rule with this name exists.'); throw e; })).rows[0];
        if (!row) throw new Problem('not_found', 'No such rule.');
        await auditInTx(req, tx, { action: 'auto_auth_rule.update', targetType: 'auto_auth_rule', targetId: row.id, metadata: { fields: Object.keys(b) } });
        return row;
      });
    });

    api.delete('/auto-authorization-rules/:id', { config: { permission: 'onu:provision' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'onu:provision');
      await db.tenant(p.tenantId, async (tx) => {
        const r = (await sql<{ name: string }>`DELETE FROM prov.auto_auth_rule WHERE id = ${(req.params as { id: string }).id} RETURNING name`.execute(tx)).rows[0];
        if (!r) throw new Problem('not_found', 'No such rule.');
        await auditInTx(req, tx, { action: 'auto_auth_rule.delete', targetType: 'auto_auth_rule', targetId: (req.params as { id: string }).id, metadata: { name: r.name } });
      });
      return reply.code(204).send();
    });
  };
}
