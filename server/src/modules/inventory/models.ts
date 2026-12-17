/**
 * ONU model catalogue (FR-INV-011). Built-in models are defined here and
 * synced at start (tenant_id NULL, read-only); tenants add their own, which
 * win over built-ins when both match. Equipment-ID patterns are
 * case-insensitive globs (`*`, `?`), not regular expressions, so a tenant
 * pattern can never make matching slow (D72).
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { auditInTx } from '../audit/hook.ts';
import { diff } from '../audit/service.ts';
import { principalOf } from '../iam/guard.ts';
import { etag, idParams, ifMatch } from '../iam/http.ts';
import { assertTenantWide } from './scope.ts';

type DeviceType = 'sfu' | 'hgu' | 'mdu' | 'sbu' | 'sfp_onu' | 'other';
interface ModelDef { vendor: string; model: string; equipment_id_patterns: string[]; device_type: DeviceType; technologies?: string[]; eth_ports: number; pots_ports?: number; wifi_bands?: string[]; catv?: boolean; usb_ports?: number; capabilities?: Record<string, unknown>; vendor_type_profiles?: Record<string, Record<string, string>> }

/** The 4-character vendor ID at the start of a GPON serial number (ITU-T G.984.3), mapped to the catalogue's vendor key. */
export const VENDOR_CODES: Record<string, string> = { HWTC: 'huawei', HWTT: 'huawei', ZTEG: 'zte', ALCL: 'nokia', FHTT: 'fiberhome', VSOL: 'vsol', TPLG: 'tplink', CDTC: 'cdata', ZNTS: 'zte', GPON: 'generic' };

const hgu = { tr069: true, omci_wan: true, ipv6: true };
const sfu = { tr069: false, omci_wan: false, ipv6: true };
export const BUILTIN_MODELS: readonly ModelDef[] = [
  { vendor: 'huawei', model: 'HG8310M', equipment_id_patterns: ['HG8310M*'], device_type: 'sfu', eth_ports: 1, capabilities: sfu },
  { vendor: 'huawei', model: 'EG8010H', equipment_id_patterns: ['EG8010H*'], device_type: 'sfu', eth_ports: 1, capabilities: sfu },
  { vendor: 'huawei', model: 'HG8245H', equipment_id_patterns: ['HG8245H', 'HG8245H-*'], device_type: 'hgu', eth_ports: 4, pots_ports: 2, wifi_bands: ['2.4'], usb_ports: 1, capabilities: hgu },
  { vendor: 'huawei', model: 'HG8245H5', equipment_id_patterns: ['HG8245H5*'], device_type: 'hgu', eth_ports: 4, pots_ports: 2, wifi_bands: ['2.4', '5'], usb_ports: 1, capabilities: hgu },
  { vendor: 'huawei', model: 'HG8546M', equipment_id_patterns: ['HG8546M*'], device_type: 'hgu', eth_ports: 4, pots_ports: 1, wifi_bands: ['2.4'], usb_ports: 1, capabilities: hgu },
  { vendor: 'huawei', model: 'EG8145V5', equipment_id_patterns: ['EG8145V5*'], device_type: 'hgu', eth_ports: 4, pots_ports: 1, wifi_bands: ['2.4', '5'], usb_ports: 1, capabilities: hgu },
  { vendor: 'huawei', model: 'EG8145X6', equipment_id_patterns: ['EG8145X6*'], device_type: 'hgu', eth_ports: 4, pots_ports: 1, wifi_bands: ['2.4', '5'], usb_ports: 1, capabilities: { ...hgu, wifi6: true } },
  { vendor: 'zte', model: 'F601', equipment_id_patterns: ['F601*'], device_type: 'sfu', eth_ports: 1, capabilities: sfu, vendor_type_profiles: { zte: { onu_type: 'ZTE-F601' } } },
  { vendor: 'zte', model: 'F612', equipment_id_patterns: ['F612*'], device_type: 'sfu', eth_ports: 1, pots_ports: 1, capabilities: sfu, vendor_type_profiles: { zte: { onu_type: 'ZTE-F612' } } },
  { vendor: 'zte', model: 'F660', equipment_id_patterns: ['F660*'], device_type: 'hgu', eth_ports: 4, pots_ports: 2, wifi_bands: ['2.4'], usb_ports: 1, capabilities: hgu, vendor_type_profiles: { zte: { onu_type: 'ZTE-F660' } } },
  { vendor: 'zte', model: 'F670L', equipment_id_patterns: ['F670L*'], device_type: 'hgu', eth_ports: 4, pots_ports: 1, wifi_bands: ['2.4', '5'], usb_ports: 1, capabilities: hgu, vendor_type_profiles: { zte: { onu_type: 'ZTE-F670L' } } },
  { vendor: 'nokia', model: 'G-010G-A', equipment_id_patterns: ['G-010G-A*', 'G010GA*'], device_type: 'sfu', eth_ports: 1, capabilities: sfu },
  { vendor: 'nokia', model: 'G-140W-C', equipment_id_patterns: ['G-140W-C*', 'G140WC*'], device_type: 'hgu', eth_ports: 4, pots_ports: 1, wifi_bands: ['2.4', '5'], usb_ports: 1, capabilities: hgu },
  { vendor: 'fiberhome', model: 'AN5506-01-A', equipment_id_patterns: ['AN5506-01-A*', '5506-01-A*'], device_type: 'sfu', eth_ports: 1, capabilities: sfu },
  { vendor: 'fiberhome', model: 'AN5506-04-F', equipment_id_patterns: ['AN5506-04-F*', '5506-04-F*'], device_type: 'hgu', eth_ports: 4, pots_ports: 2, wifi_bands: ['2.4'], usb_ports: 1, capabilities: hgu },
  { vendor: 'vsol', model: 'V2801S', equipment_id_patterns: ['V2801S*'], device_type: 'sfu', eth_ports: 1, capabilities: sfu },
  { vendor: 'vsol', model: 'V2802GWT', equipment_id_patterns: ['V2802GWT*'], device_type: 'hgu', eth_ports: 2, pots_ports: 1, wifi_bands: ['2.4'], capabilities: hgu },
  { vendor: 'vsol', model: 'V2801E', equipment_id_patterns: ['V2801E*'], device_type: 'sfu', technologies: ['epon'], eth_ports: 1, capabilities: sfu },
];

export async function syncBuiltinModels(db: Database) {
  await db.system(async (tx) => {
    // Several processes start together: one seeds, the others wait and find it done.
    await sql`SELECT pg_advisory_xact_lock(1178825317, 5)`.execute(tx);
    for (const m of BUILTIN_MODELS) {
      const vals = { patterns: m.equipment_id_patterns, type: m.device_type, tech: m.technologies ?? ['gpon'], eth: m.eth_ports, pots: m.pots_ports ?? 0, wifi: m.wifi_bands ?? [], catv: m.catv ?? false, usb: m.usb_ports ?? 0, caps: JSON.stringify(m.capabilities ?? {}), vtp: JSON.stringify(m.vendor_type_profiles ?? {}) };
      await sql`UPDATE inv.onu_model SET equipment_id_patterns = ${vals.patterns}::text[], device_type = ${vals.type}, technologies = ${vals.tech}::text[], eth_ports = ${vals.eth}, pots_ports = ${vals.pots},
          wifi_bands = ${vals.wifi}::text[], catv = ${vals.catv}, usb_ports = ${vals.usb}, capabilities = ${vals.caps}::jsonb, vendor_type_profiles = ${vals.vtp}::jsonb
        WHERE tenant_id IS NULL AND lower(vendor) = lower(${m.vendor}) AND lower(model) = lower(${m.model})
          AND (equipment_id_patterns, device_type, technologies, eth_ports, pots_ports, wifi_bands, catv, usb_ports, capabilities, vendor_type_profiles)
              IS DISTINCT FROM (${vals.patterns}::text[], ${vals.type}, ${vals.tech}::text[], ${vals.eth}::smallint, ${vals.pots}::smallint, ${vals.wifi}::text[], ${vals.catv}, ${vals.usb}::smallint, ${vals.caps}::jsonb, ${vals.vtp}::jsonb)`.execute(tx);
      await sql`INSERT INTO inv.onu_model (tenant_id, vendor, model, equipment_id_patterns, device_type, technologies, eth_ports, pots_ports, wifi_bands, catv, usb_ports, capabilities, vendor_type_profiles, is_builtin)
        SELECT NULL, ${m.vendor}, ${m.model}, ${vals.patterns}::text[], ${vals.type}, ${vals.tech}::text[], ${vals.eth}, ${vals.pots}, ${vals.wifi}::text[], ${vals.catv}, ${vals.usb}, ${vals.caps}::jsonb, ${vals.vtp}::jsonb, true
        WHERE NOT EXISTS (SELECT 1 FROM inv.onu_model WHERE tenant_id IS NULL AND lower(vendor) = lower(${m.vendor}) AND lower(model) = lower(${m.model}))`.execute(tx);
    }
  });
}

/** Glob → anchored, case-insensitive RegExp. Only `*` and `?` are special. */
export const globToRegExp = (g: string) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');

/** Find the catalogue model for an ONU (tenant models first). Returns null when nothing matches. */
export async function matchModel(tx: Tx, serialOrVendor: string | null, equipmentId: string | null): Promise<{ id: string; vendor: string; model: string } | null> {
  if (!equipmentId) return null;
  const vendor = serialOrVendor ? VENDOR_CODES[serialOrVendor.slice(0, 4).toUpperCase()] ?? null : null;
  const rows = (await sql<{ id: string; vendor: string; model: string; equipment_id_patterns: string[]; tenant_id: string | null }>`SELECT id, vendor, model, equipment_id_patterns, tenant_id FROM inv.onu_model
    ${vendor && vendor !== 'generic' ? sql`WHERE lower(vendor) = ${vendor}` : sql``} ORDER BY tenant_id NULLS LAST, model`.execute(tx)).rows;
  const hit = rows.find((r) => r.equipment_id_patterns.some((g) => globToRegExp(g).test(equipmentId.trim())));
  return hit ? { id: hit.id, vendor: hit.vendor, model: hit.model } : null;
}

const MODEL_PROPS = {
  vendor: { type: 'string', pattern: '^[a-z0-9_-]{2,32}$' }, model: { type: 'string', minLength: 1, maxLength: 100 },
  equipment_id_patterns: { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', pattern: '^[A-Za-z0-9 ._*?/+-]{1,64}$' } },
  device_type: { type: 'string', enum: ['sfu', 'hgu', 'mdu', 'sbu', 'sfp_onu', 'other'] },
  technologies: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['gpon', 'xgpon', 'xgspon', 'epon', '10gepon'] } },
  eth_ports: { type: 'integer', minimum: 0, maximum: 48 }, pots_ports: { type: 'integer', minimum: 0, maximum: 48 }, usb_ports: { type: 'integer', minimum: 0, maximum: 8 },
  wifi_bands: { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['2.4', '5', '6'] } }, catv: { type: 'boolean' },
  capabilities: { type: 'object', maxProperties: 50 }, vendor_type_profiles: { type: 'object', maxProperties: 20, additionalProperties: { type: 'object', maxProperties: 20, additionalProperties: { type: 'string', maxLength: 100 } } },
} as const;
const FIELDS = Object.keys(MODEL_PROPS) as (keyof typeof MODEL_PROPS)[];
const ARR = new Set(['equipment_id_patterns', 'technologies', 'wifi_bands']);
const OBJ = new Set(['capabilities', 'vendor_type_profiles']);
const val = (f: string, v: unknown) => ARR.has(f) ? sql`${v as string[]}::text[]` : OBJ.has(f) ? sql`${JSON.stringify(v ?? {})}::jsonb` : sql`${v ?? null}`;
const SELECT = sql`SELECT id, vendor, model, equipment_id_patterns, device_type, technologies, eth_ports, pots_ports, wifi_bands, catv, usb_ports, capabilities, vendor_type_profiles, is_builtin,
  (SELECT count(*)::int FROM inv.onu u WHERE u.model_id = m.id AND u.deleted_at IS NULL) AS onu_count, created_at, updated_at, version FROM inv.onu_model m`;

export function modelRoutes(db: Database) {
  return async (api: FastifyInstance) => {
    api.get('/onu-models', { config: { permission: 'onu:read' }, schema: { querystring: { type: 'object', additionalProperties: false, properties: { vendor: { type: 'string', maxLength: 32 }, device_type: MODEL_PROPS.device_type, equipment_id: { type: 'string', maxLength: 64 } } } } }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { vendor?: string; device_type?: string; equipment_id?: string };
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ equipment_id_patterns: string[] }>`${SELECT} WHERE true ${q.vendor ? sql`AND lower(vendor) = lower(${q.vendor})` : sql``} ${q.device_type ? sql`AND device_type = ${q.device_type}` : sql``}
        ORDER BY vendor, model`.execute(tx)).rows);
      const data = q.equipment_id ? rows.filter((r) => r.equipment_id_patterns.some((g) => globToRegExp(g).test(q.equipment_id!))) : rows;
      return { data, page: { has_more: false, next_cursor: null } };
    });
    api.get('/onu-models/:id', { config: { permission: 'onu:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, async (tx) => (await sql<{ version: number }>`${SELECT} WHERE id = ${(req.params as { id: string }).id}`.execute(tx)).rows[0]);
      if (!r) throw new Problem('not_found', 'No such ONU model.');
      return reply.header('etag', etag(r.version)).send(r);
    });
    api.post('/onu-models', { config: { permission: 'template:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['vendor', 'model', 'device_type'], properties: MODEL_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const b = req.body as Record<string, unknown>;
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const given = FIELDS.filter((f) => f in b);
          const id = (await sql<{ id: string }>`INSERT INTO inv.onu_model (tenant_id, ${sql.join(given.map((f) => sql.ref(f)))}) VALUES (${p.tenantId}, ${sql.join(given.map((f) => val(f, b[f])))}) RETURNING id`.execute(tx)).rows[0]!.id;
          await auditInTx(req, tx, { targetId: id, metadata: { vendor: b.vendor, model: b.model } });
          return (await sql<{ id: string }>`${SELECT} WHERE id = ${id}`.execute(tx)).rows[0]!;
        });
        return reply.code(201).header('location', `/api/v1/onu-models/${r.id}`).send(r);
      } catch (e) { if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'This tenant already has a model with this vendor and name.', { field: 'model' }); throw e; }
    });
    api.patch('/onu-models/:id', { config: { permission: 'template:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: MODEL_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const id = (req.params as { id: string }).id;
      const b = req.body as Record<string, unknown>;
      const want = ifMatch(req);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const cur = (await sql<Record<string, unknown> & { is_builtin: boolean; version: number }>`${SELECT} WHERE id = ${id}`.execute(tx)).rows[0];
          if (!cur) throw new Problem('not_found', 'No such ONU model.');
          if (cur.is_builtin) throw new Problem('conflict', 'Built-in models cannot be changed. Create a tenant model with the same patterns; it takes precedence.');
          if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The model is at version ${cur.version}.`);
          const given = FIELDS.filter((f) => f in b);
          await sql`UPDATE inv.onu_model SET ${sql.join(given.map((f) => sql`${sql.ref(f)} = ${val(f, b[f])}`), sql`, `)} WHERE id = ${id}`.execute(tx);
          const row = (await sql<Record<string, unknown> & { version: number }>`${SELECT} WHERE id = ${id}`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { changes: diff(cur, row, FIELDS) });
          return row;
        });
        return reply.header('etag', etag(r.version)).send(r);
      } catch (e) { if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'This tenant already has a model with this vendor and name.', { field: 'model' }); throw e; }
    });
    api.delete('/onu-models/:id', { config: { permission: 'template:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'template:write');
      const id = (req.params as { id: string }).id;
      await db.tenant(p.tenantId, async (tx) => {
        const cur = (await sql<{ is_builtin: boolean; onu_count: number }>`${SELECT} WHERE id = ${id}`.execute(tx)).rows[0];
        if (!cur) throw new Problem('not_found', 'No such ONU model.');
        if (cur.is_builtin) throw new Problem('conflict', 'Built-in models cannot be deleted.');
        if (cur.onu_count) throw new Problem('conflict', `${cur.onu_count} ONU(s) use this model. Change them first.`);
        await sql`DELETE FROM inv.onu_model WHERE id = ${id}`.execute(tx);
        await auditInTx(req, tx);
      });
      return reply.code(204).send();
    });
  };
}

/** GPON serial in vendor form (HWTC1A2B3C4D); the 16-hex form is converted. Null if not a GPON serial. */
export function normalizeSerial(s: string): string | null {
  const v = s.trim().toUpperCase().replace(/^([A-Z0-9]{4})-([0-9A-F]{8})$/, '$1$2');
  if (/^[0-9A-F]{16}$/.test(v)) {
    const vendor = Buffer.from(v.slice(0, 8), 'hex').toString('latin1');
    return /^[A-Z0-9]{4}$/.test(vendor) ? vendor + v.slice(8) : null;
  }
  return /^[A-Z0-9]{4}[0-9A-F]{8}$/.test(v) ? v : null;
}
