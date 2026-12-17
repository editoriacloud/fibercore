/**
 * Service catalogue (FR-PRV-013/014): VLANs, bandwidth profiles and service
 * templates with immutable, numbered versions. A template is vendor-neutral;
 * `resolveTemplate` turns a version plus per-ONU overrides into the intent a
 * driver plans from.
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { principalOf } from '../iam/guard.ts';
import { idParams, UUID } from '../iam/http.ts';
import { assertTenantWide } from '../inventory/scope.ts';

const PARAM_REF = '^\\{\\{[a-z][a-z0-9_]*\\}\\}$';
export const SPEC_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['technology', 'services'],
  properties: {
    technology: { type: 'string', enum: ['gpon', 'xgspon', 'epon', 'any'] },
    applies_to: { type: 'object', additionalProperties: false, properties: {
      device_types: { type: 'array', items: { type: 'string', enum: ['sfu', 'hgu', 'mdu', 'sbu', 'sfp_onu'] } }, model_ids: { type: 'array', maxItems: 100, items: UUID } } },
    parameters: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false, required: ['name', 'type'], properties: {
      name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' }, type: { type: 'string', enum: ['string', 'integer', 'boolean', 'vlan', 'secret'] },
      required: { type: 'boolean', default: false }, default: { type: ['string', 'integer', 'boolean'] } } } },
    services: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'object', additionalProperties: false, required: ['name', 'kind', 'vlan'], properties: {
      name: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,31}$' }, kind: { type: 'string', enum: ['internet', 'iptv', 'voip', 'management', 'tr069', 'other'] },
      vlan: { oneOf: [{ type: 'integer', minimum: 1, maximum: 4094 }, { type: 'string', pattern: PARAM_REF }] },
      user_vlan: { oneOf: [{ type: 'integer', minimum: 0, maximum: 4094 }, { type: 'string', pattern: PARAM_REF }] },
      bandwidth_profile_id: UUID, uni_mode: { type: 'string', enum: ['access', 'trunk', 'translate', 'transparent', 'qinq'], default: 'access' },
      uni_ports: { type: 'array', maxItems: 24, items: { type: 'integer', minimum: 1, maximum: 24 } }, multicast: { type: 'boolean', default: false } } } },
    wan: { type: 'object', additionalProperties: false, properties: {
      mode: { type: 'string', enum: ['bridge', 'pppoe', 'dhcp', 'static'] }, service: { type: 'string', maxLength: 32 },
      pppoe_username: { type: 'string', maxLength: 128 }, pppoe_password: { type: 'string', maxLength: 128 }, nat: { type: 'boolean' }, ipv6: { type: 'boolean' } } },
    acs_preset_id: UUID,
    // Additive (D88): OLT-side profiles for OLTs that provision through named line/service profiles.
    olt_profiles: { type: 'object', additionalProperties: false, properties: { line: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.\\-/]{0,63}$' }, service: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.\\-/]{0,63}$' } } },
  },
} as const;

export interface TemplateSpec {
  technology: 'gpon' | 'xgspon' | 'epon' | 'any';
  applies_to?: { device_types?: string[]; model_ids?: string[] };
  parameters?: { name: string; type: 'string' | 'integer' | 'boolean' | 'vlan' | 'secret'; required?: boolean; default?: string | number | boolean }[];
  services: { name: string; kind: string; vlan: number | string; user_vlan?: number | string; bandwidth_profile_id?: string; uni_mode?: string; uni_ports?: number[]; multicast?: boolean }[];
  wan?: { mode?: string; service?: string; pppoe_username?: string; pppoe_password?: string; nat?: boolean; ipv6?: boolean };
  acs_preset_id?: string;
  olt_profiles?: { line?: string; service?: string };
}

/** The resolved, vendor-neutral intent stored per ONU (secrets are never stored in it). */
export interface ServiceIntent {
  template_id: string; template_version_id: string; version_no: number; technology: string;
  olt_profiles: { line?: string; service?: string };
  services: { name: string; kind: string; svlan: number; cvlan: number | null; gemport: number; upstream_kbps?: number; downstream_kbps?: number; uni_ports?: number[]; multicast: boolean }[];
  parameters: Record<string, string | number | boolean>;
  wan?: { mode?: string; service?: string };
}

function specProblems(spec: TemplateSpec): { path: string; code: string; message: string }[] {
  const errors: { path: string; code: string; message: string }[] = [];
  // The validator may coerce a numeric VLAN to a string (oneOf integer | "{{param}}"): undo that.
  for (const s of spec.services ?? []) for (const f of ['vlan', 'user_vlan'] as const) if (typeof s[f] === 'string' && /^\d+$/.test(s[f] as string)) s[f] = Number(s[f]);
  const params = new Map((spec.parameters ?? []).map((p) => [p.name, p]));
  if (params.size !== (spec.parameters ?? []).length) errors.push({ path: '/spec/parameters', code: 'duplicate', message: 'parameter names must be unique' });
  const names = new Set<string>();
  spec.services.forEach((s, i) => {
    if (names.has(s.name)) errors.push({ path: `/spec/services/${i}/name`, code: 'duplicate', message: 'service names must be unique' });
    names.add(s.name);
    for (const f of ['vlan', 'user_vlan'] as const) {
      const v = s[f];
      if (typeof v === 'string') {
        const p = params.get(v.slice(2, -2));
        if (!p) errors.push({ path: `/spec/services/${i}/${f}`, code: 'unknown_parameter', message: `${v} is not declared in parameters` });
        else if (p.type !== 'vlan' && p.type !== 'integer') errors.push({ path: `/spec/services/${i}/${f}`, code: 'wrong_type', message: `${v} must be a vlan or integer parameter` });
      }
    }
  });
  if (spec.wan?.service && !names.has(spec.wan.service)) errors.push({ path: '/spec/wan/service', code: 'unknown_service', message: 'not one of the services' });
  for (const p of spec.parameters ?? []) if (p.default !== undefined && checkValue(p.type, p.default) === null) errors.push({ path: `/spec/parameters/${p.name}`, code: 'invalid_default', message: `default is not a valid ${p.type}` });
  return errors;
}

function checkValue(type: string, v: unknown): string | number | boolean | null {
  switch (type) {
    case 'vlan': { const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 4094 ? (n as number) : null; }
    case 'integer': { const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v; return Number.isInteger(n) ? (n as number) : null; }
    case 'boolean': return typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : null;
    default: return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
  }
}

const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest();

/** Template version + overrides → intent. Throws validation_failed with every problem. */
export async function resolveTemplate(tx: Tx, templateId: string, versionNo: number | undefined, overrides: Record<string, unknown> = {}): Promise<{ intent: ServiceIntent; hash: Buffer; warnings: string[] }> {
  const t = (await sql<{ id: string; status: string; spec: TemplateSpec; version_id: string; version_no: number }>`
    SELECT t.id, t.status, v.spec, v.id AS version_id, v.version_no FROM svc.service_template t
      JOIN svc.service_template_version v ON v.template_id = t.id AND ${versionNo ? sql`v.version_no = ${versionNo}` : sql`v.id = t.current_version_id`}
     WHERE t.id = ${templateId}`.execute(tx)).rows[0];
  if (!t) throw new Problem('validation_failed', versionNo ? 'No such service template version.' : 'No such service template.', { errors: [{ path: '/service_template_id', code: 'unknown_template', message: 'not found' }] });
  if (t.status === 'archived') throw new Problem('template_incompatible', 'The service template is archived.');
  const spec = t.spec;
  const errors: { path: string; code: string; message: string }[] = [];
  const declared = new Map((spec.parameters ?? []).map((p) => [p.name, p]));
  for (const k of Object.keys(overrides)) if (!declared.has(k)) errors.push({ path: `/overrides/${k}`, code: 'unknown_parameter', message: 'not a parameter of this template' });
  const values: Record<string, string | number | boolean> = {};
  for (const p of declared.values()) {
    const raw = overrides[p.name] ?? p.default;
    if (raw === undefined) { if (p.required) errors.push({ path: `/overrides/${p.name}`, code: 'required', message: 'required by the template' }); continue; }
    const v = checkValue(p.type, raw);
    if (v === null) errors.push({ path: `/overrides/${p.name}`, code: 'invalid', message: `must be a ${p.type}` });
    else values[p.name] = v;
  }
  const num = (v: number | string | undefined, path: string): number | undefined => {
    if (v === undefined || typeof v === 'number') return v;
    const x = values[v.slice(2, -2)];
    if (typeof x !== 'number') { errors.push({ path, code: 'required', message: `${v} has no value` }); return undefined; }
    return x;
  };
  const bw = new Map<string, { up_max_kbps: number | null; down_pir_kbps: number | null }>();
  for (const id of new Set(spec.services.map((s) => s.bandwidth_profile_id).filter((x): x is string => !!x))) {
    const r = (await sql<{ up_max_kbps: number | null; down_pir_kbps: number | null }>`SELECT up_max_kbps, down_pir_kbps FROM svc.bandwidth_profile WHERE id = ${id}`.execute(tx)).rows[0];
    if (r) bw.set(id, r); else errors.push({ path: '/spec/services', code: 'unknown_bandwidth_profile', message: `bandwidth profile ${id} no longer exists` });
  }
  const services = spec.services.map((s, i) => {
    const svlan = num(s.vlan, `/spec/services/${i}/vlan`) ?? 0;
    const uv = num(s.user_vlan, `/spec/services/${i}/user_vlan`);
    const b = s.bandwidth_profile_id ? bw.get(s.bandwidth_profile_id) : undefined;
    return {
      name: s.name, kind: s.kind, svlan, cvlan: uv === undefined ? svlan : uv === 0 ? null : uv, gemport: i + 1,
      ...(b?.up_max_kbps ? { upstream_kbps: b.up_max_kbps } : {}), ...(b?.down_pir_kbps ? { downstream_kbps: b.down_pir_kbps } : {}),
      ...(s.uni_ports?.length ? { uni_ports: s.uni_ports } : {}), multicast: s.multicast ?? false,
    };
  });
  if (errors.length) throw new Problem('validation_failed', 'The service template cannot be applied with these values.', { errors });
  const warnings: string[] = [];
  if (spec.wan?.mode && spec.wan.mode !== 'bridge') warnings.push('WAN settings (PPPoE/DHCP/static) are applied through an ACS, which is not configured by this release; the ONU gets its VLANs only.');
  const shown = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, declared.get(k)?.type === 'secret' ? '[redacted]' : v]));
  const intent: ServiceIntent = {
    template_id: t.id, template_version_id: t.version_id, version_no: t.version_no, technology: spec.technology,
    olt_profiles: spec.olt_profiles ?? {}, services, parameters: shown,
    ...(spec.wan ? { wan: { ...(spec.wan.mode ? { mode: spec.wan.mode } : {}), ...(spec.wan.service ? { service: spec.wan.service } : {}) } } : {}),
  };
  return { intent, hash: hashOf(intent), warnings };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const TEMPLATE_SQL = sql`SELECT t.id, t.key, t.name, t.description, t.status, t.created_at, t.updated_at, t.version,
  CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object('id', v.id, 'version_no', v.version_no, 'spec', v.spec, 'notes', v.notes, 'created_at', v.created_at) END AS current_version,
  (SELECT count(*)::int FROM prov.onu_service_state s JOIN svc.service_template_version sv ON sv.id = s.template_version_id WHERE sv.template_id = t.id) AS onu_count
  FROM svc.service_template t LEFT JOIN svc.service_template_version v ON v.id = t.current_version_id`;

const BW_PROPS = {
  name: { type: 'string', minLength: 1, maxLength: 64 }, up_dba_type: { type: 'string', enum: ['fixed', 'assured', 'assured_max', 'max', 'fixed_assured_max'] },
  up_fixed_kbps: { type: 'integer', minimum: 0 }, up_assured_kbps: { type: 'integer', minimum: 0 }, up_max_kbps: { type: 'integer', minimum: 1 },
  down_cir_kbps: { type: 'integer', minimum: 0 }, down_pir_kbps: { type: 'integer', minimum: 1 }, burst_kbytes: { type: 'integer', minimum: 0 }, priority: { type: 'integer', minimum: 0, maximum: 7 },
} as const;
const BW_FIELDS = Object.keys(BW_PROPS);

const dupe = (what: string) => (e: unknown) => { if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', `${what} already exists.`); if ((e as { code?: string }).code === '23514') throw new Problem('validation_failed', `The ${what.toLowerCase()} is not consistent (for example assured above maximum).`); throw e; };

export function catalogRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    // ---- VLANs ----
    api.get('/vlans', { config: { permission: 'template:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, purpose: { type: 'string', maxLength: 32 } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; purpose?: string };
      const c = cursors.decode<{ v: number; id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; vlan_id: number }>`SELECT id, vlan_id, outer_vlan_id, name, purpose, scope_type, scope_id, description, created_at, version FROM svc.vlan
        WHERE true ${q.purpose ? sql`AND purpose = ${q.purpose}` : sql``} ${c ? sql`AND (vlan_id, id) > (${c.v}, ${c.id}::uuid)` : sql``} ORDER BY vlan_id, id LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ v: l.vlan_id, id: l.id }));
    });
    api.post('/vlans', { config: { permission: 'template:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['vlan_id', 'name', 'purpose'], properties: {
      vlan_id: { type: 'integer', minimum: 1, maximum: 4094 }, outer_vlan_id: { type: 'integer', minimum: 1, maximum: 4094 }, name: { type: 'string', minLength: 1, maxLength: 64 },
      purpose: { type: 'string', enum: ['internet', 'iptv', 'voip', 'management', 'tr069', 'walled_garden', 'transit', 'other'] },
      scope: { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: { type: 'string', enum: ['site', 'olt'] }, id: UUID } }, description: { type: 'string', maxLength: 500 } } } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as { vlan_id: number; outer_vlan_id?: number; name: string; purpose: string; scope?: { type: string; id: string }; description?: string };
      const r = await db.tenant(p.tenantId, async (tx) => {
        if (b.scope && !(await sql`SELECT 1 FROM ${sql.raw(b.scope.type === 'site' ? 'inv.site' : 'inv.olt')} WHERE id = ${b.scope.id}`.execute(tx)).rows.length) throw new Problem('validation_failed', `No such ${b.scope.type}.`);
        const row = (await sql<{ id: string }>`INSERT INTO svc.vlan (tenant_id, vlan_id, outer_vlan_id, name, purpose, scope_type, scope_id, description)
          VALUES (${p.tenantId}, ${b.vlan_id}, ${b.outer_vlan_id ?? null}, ${b.name}, ${b.purpose}, ${b.scope?.type ?? 'tenant'}, ${b.scope?.id ?? null}, ${b.description ?? null})
          RETURNING id, vlan_id, outer_vlan_id, name, purpose, scope_type, scope_id, description, created_at, version`.execute(tx).catch(dupe('This VLAN'))).rows[0]!;
        await auditInTx(req, tx, { targetType: 'vlan', targetId: row.id });
        return row;
      });
      return reply.code(201).header('location', `/api/v1/vlans/${r.id}`).send(r);
    });
    api.delete('/vlans/:id', { config: { permission: 'template:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      await db.tenant(p.tenantId, async (tx) => {
        const r = await sql`DELETE FROM svc.vlan WHERE id = ${(req.params as { id: string }).id}`.execute(tx);
        if (!Number(r.numAffectedRows)) throw new Problem('not_found', 'No such VLAN.');
        await auditInTx(req, tx, { targetType: 'vlan', targetId: (req.params as { id: string }).id });
      });
      return reply.code(204).send();
    });

    // ---- Bandwidth profiles ----
    api.get('/bandwidth-profiles', { config: { permission: 'template:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string };
      const c = cursors.decode<{ n: string; id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; name: string }>`SELECT * FROM svc.bandwidth_profile WHERE true ${c ? sql`AND (name, id) > (${c.n}, ${c.id}::uuid)` : sql``} ORDER BY name, id LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ n: l.name, id: l.id }));
    });
    api.post('/bandwidth-profiles', { config: { permission: 'template:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: BW_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as Record<string, unknown>;
      const given = BW_FIELDS.filter((f) => f in b);
      const r = await db.tenant(p.tenantId, async (tx) => {
        const row = (await sql<{ id: string }>`INSERT INTO svc.bandwidth_profile (tenant_id ${given.length ? sql`, ${sql.join(given.map((f) => sql.ref(f)))}` : sql``})
          VALUES (${p.tenantId} ${given.length ? sql`, ${sql.join(given.map((f) => sql`${b[f]}`))}` : sql``}) RETURNING *`.execute(tx).catch(dupe('A bandwidth profile with this name'))).rows[0]!;
        await auditInTx(req, tx, { targetType: 'bandwidth_profile', targetId: row.id });
        return row;
      });
      return reply.code(201).header('location', `/api/v1/bandwidth-profiles/${r.id}`).send(r);
    });
    api.patch('/bandwidth-profiles/:id', { config: { permission: 'template:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: BW_PROPS } } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as Record<string, unknown>;
      const given = BW_FIELDS.filter((f) => f in b);
      return db.tenant(p.tenantId, async (tx) => {
        const row = (await sql<{ id: string }>`UPDATE svc.bandwidth_profile SET ${sql.join(given.map((f) => sql`${sql.ref(f)} = ${b[f]}`))} WHERE id = ${(req.params as { id: string }).id} RETURNING *`.execute(tx).catch(dupe('A bandwidth profile with this name'))).rows[0];
        if (!row) throw new Problem('not_found', 'No such bandwidth profile.');
        await auditInTx(req, tx, { targetType: 'bandwidth_profile', targetId: row.id });
        return row;
      });
    });

    // ---- Service templates ----
    api.get('/service-templates', { config: { permission: 'template:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, status: { type: 'string', enum: ['draft', 'active', 'archived'] } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; status?: string };
      const c = cursors.decode<{ k: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ key: string }>`${TEMPLATE_SQL} WHERE true ${q.status ? sql`AND t.status = ${q.status}` : sql``} ${c ? sql`AND t.key > ${c.k}` : sql``} ORDER BY t.key LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ k: l.key }));
    });
    api.get('/service-templates/:id', { config: { permission: 'template:read' }, schema: { params: idParams() } }, async (req) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, async (tx) => {
        const t = (await sql`${TEMPLATE_SQL} WHERE t.id = ${(req.params as { id: string }).id}`.execute(tx)).rows[0];
        if (!t) throw new Problem('not_found', 'No such service template.');
        const versions = (await sql`SELECT id, version_no, notes, created_at, created_by FROM svc.service_template_version WHERE template_id = ${(req.params as { id: string }).id} ORDER BY version_no`.execute(tx)).rows;
        return { ...t, versions };
      });
      return r;
    });
    const addVersion = async (tx: Tx, tenantId: string, templateId: string, spec: TemplateSpec, notes: string | null, by: string, makeCurrent: boolean) => {
      const errors = specProblems(spec);
      if (errors.length) throw new Problem('validation_failed', 'The service template is not valid.', { errors });
      for (const s of spec.services) if (s.bandwidth_profile_id && !(await sql`SELECT 1 FROM svc.bandwidth_profile WHERE id = ${s.bandwidth_profile_id}`.execute(tx)).rows.length) throw new Problem('validation_failed', 'A referenced bandwidth profile does not exist.', { errors: [{ path: '/spec/services', code: 'unknown_bandwidth_profile', message: s.bandwidth_profile_id }] });
      const no = (await sql<{ n: number }>`SELECT coalesce(max(version_no), 0) + 1 AS n FROM svc.service_template_version WHERE template_id = ${templateId}`.execute(tx)).rows[0]!.n;
      const v = (await sql<{ id: string }>`INSERT INTO svc.service_template_version (tenant_id, template_id, version_no, spec, spec_hash, notes, created_by)
        VALUES (${tenantId}, ${templateId}, ${no}, ${JSON.stringify(spec)}::jsonb, ${hashOf(spec)}, ${notes}, ${by}) RETURNING id`.execute(tx)).rows[0]!.id;
      if (makeCurrent) await sql`UPDATE svc.service_template SET current_version_id = ${v}, updated_at = now(), version = version + 1 WHERE id = ${templateId}`.execute(tx);
      await emit(tx, { tenantId, type: 'template.version_created', subjectType: 'service_template', subjectId: templateId, data: { template_id: templateId, version_no: no, current: makeCurrent } });
      return no;
    };
    api.post('/service-templates', { config: { permission: 'template:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['key', 'name', 'spec'], properties: {
      key: { type: 'string', pattern: '^[a-z0-9][a-z0-9_.-]{1,62}$' }, name: { type: 'string', minLength: 1, maxLength: 128 }, description: { type: 'string', maxLength: 1000 },
      status: { type: 'string', enum: ['draft', 'active'], default: 'active' }, spec: SPEC_SCHEMA } } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as { key: string; name: string; description?: string; status: string; spec: TemplateSpec };
      const r = await db.tenant(p.tenantId, async (tx) => {
        const id = (await sql<{ id: string }>`INSERT INTO svc.service_template (tenant_id, key, name, description, status) VALUES (${p.tenantId}, ${b.key}, ${b.name}, ${b.description ?? null}, ${b.status}) RETURNING id`.execute(tx).catch(dupe('A service template with this key'))).rows[0]!.id;
        await addVersion(tx, p.tenantId, id, b.spec, null, p.id, true);
        await auditInTx(req, tx, { targetType: 'service_template', targetId: id });
        return (await sql`${TEMPLATE_SQL} WHERE t.id = ${id}`.execute(tx)).rows[0] as { id: string };
      });
      return reply.code(201).header('location', `/api/v1/service-templates/${r.id}`).send(r);
    });
    api.post('/service-templates/:id/versions', { config: { permission: 'template:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, required: ['spec'], properties: {
      spec: SPEC_SCHEMA, notes: { type: 'string', maxLength: 1000 }, make_current: { type: 'boolean', default: true } } } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as { spec: TemplateSpec; notes?: string; make_current: boolean };
      const id = (req.params as { id: string }).id;
      const r = await db.tenant(p.tenantId, async (tx) => {
        if (!(await sql`SELECT 1 FROM svc.service_template WHERE id = ${id} FOR UPDATE`.execute(tx)).rows.length) throw new Problem('not_found', 'No such service template.');
        const no = await addVersion(tx, p.tenantId, id, b.spec, b.notes ?? null, p.id, b.make_current);
        await auditInTx(req, tx, { targetType: 'service_template', targetId: id, metadata: { version_no: no } });
        return (await sql`${TEMPLATE_SQL} WHERE t.id = ${id}`.execute(tx)).rows[0];
      });
      return reply.code(201).send(r);
    });
    api.patch('/service-templates/:id', { config: { permission: 'template:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
      name: { type: 'string', minLength: 1, maxLength: 128 }, description: { type: ['string', 'null'], maxLength: 1000 }, status: { type: 'string', enum: ['draft', 'active', 'archived'] },
      current_version_no: { type: 'integer', minimum: 1 } } } } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as { name?: string; description?: string | null; status?: string; current_version_no?: number };
      const id = (req.params as { id: string }).id;
      return db.tenant(p.tenantId, async (tx) => {
        let vid: string | undefined;
        if (b.current_version_no) {
          vid = (await sql<{ id: string }>`SELECT id FROM svc.service_template_version WHERE template_id = ${id} AND version_no = ${b.current_version_no}`.execute(tx)).rows[0]?.id;
          if (!vid) throw new Problem('validation_failed', 'No such version.', { errors: [{ path: '/current_version_no', code: 'unknown_version', message: 'not found' }] });
        }
        const r = await sql`UPDATE svc.service_template SET name = coalesce(${b.name ?? null}, name), description = CASE WHEN ${'description' in b} THEN ${b.description ?? null} ELSE description END,
          status = coalesce(${b.status ?? null}, status), current_version_id = coalesce(${vid ?? null}::uuid, current_version_id), updated_at = now(), version = version + 1 WHERE id = ${id}`.execute(tx);
        if (!Number(r.numAffectedRows)) throw new Problem('not_found', 'No such service template.');
        await auditInTx(req, tx, { targetType: 'service_template', targetId: id });
        return (await sql`${TEMPLATE_SQL} WHERE t.id = ${id}`.execute(tx)).rows[0];
      });
    });
  };
}
