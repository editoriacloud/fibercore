/** Regions and sites (FR-INV-020, P4 §12). */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { LIMIT_SCHEMA, page, type Cursors } from '../../platform/pagination.ts';
import { auditInTx } from '../audit/hook.ts';
import { diff } from '../audit/service.ts';
import { principalOf } from '../iam/guard.ts';
import { etag, idParams, ifMatch } from '../iam/http.ts';
import { assertTenantWide, isFkViolation, siteScope } from './scope.ts';

const CODE = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$' } as const;
const SITE_PROPS = {
  code: CODE, name: { type: 'string', minLength: 1, maxLength: 200 }, region_id: { type: ['string', 'null'], format: 'uuid' },
  kind: { type: 'string', enum: ['central_office', 'pop', 'cabinet', 'building', 'datacenter', 'other'] },
  address: { type: ['string', 'null'], maxLength: 500 }, lat: { type: ['number', 'null'], minimum: -90, maximum: 90 }, lng: { type: ['number', 'null'], minimum: -180, maximum: 180 },
  tags: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 50 } },
} as const;
type SiteIn = { code?: string; name?: string; region_id?: string | null; kind?: string; address?: string | null; lat?: number | null; lng?: number | null; tags?: string[] };
const FIELDS = ['code', 'name', 'region_id', 'kind', 'address', 'lat', 'lng', 'tags'] as const;

const SITE_SQL = sql`SELECT s.id, s.code, s.name, s.kind, s.region_id, s.address, s.lat::float8 AS lat, s.lng::float8 AS lng, s.tags,
  (SELECT count(*)::int FROM inv.olt o WHERE o.site_id = s.id AND o.deleted_at IS NULL) AS olt_count, s.created_at, s.updated_at, s.version FROM inv.site s`;

const dup = (e: unknown, what: string) => { if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', `A ${what} with this code already exists.`, { field: 'code' }); if (isFkViolation(e)) throw new Problem('validation_failed', 'region_id does not name a region of this tenant.', { errors: [{ path: '/region_id', code: 'unknown_region', message: 'unknown region' }] }); throw e; };
const geo = (b: { lat?: number | null; lng?: number | null }) => { if (('lat' in b) !== ('lng' in b) || (b.lat == null) !== (b.lng == null)) throw new Problem('validation_failed', 'Give lat and lng together.', { errors: [{ path: '/lat', code: 'pair', message: 'lat and lng go together' }] }); };

export function siteRoutes(db: Database, cursors: Cursors) {
  return async (api: FastifyInstance) => {
    // ---- Regions (tenant-wide grouping) ----
    api.get('/regions', { config: { permission: 'site:read' } }, async (req) => {
      const p = principalOf(req);
      return { data: await db.tenant(p.tenantId, async (tx) => (await sql`SELECT id, code, name, parent_id, created_at, updated_at, version FROM inv.region ORDER BY code`.execute(tx)).rows), page: { has_more: false, next_cursor: null } };
    });
    api.post('/regions', { config: { permission: 'site:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['code', 'name'], properties: { code: CODE, name: { type: 'string', minLength: 1, maxLength: 200 }, parent_id: { type: ['string', 'null'], format: 'uuid' } } } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'site:write');
      const b = req.body as { code: string; name: string; parent_id?: string | null };
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const row = (await sql<{ id: string }>`INSERT INTO inv.region (tenant_id, code, name, parent_id) VALUES (${p.tenantId}, ${b.code}, ${b.name}, ${b.parent_id ?? null}) RETURNING id, code, name, parent_id, created_at, updated_at, version`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { targetId: row.id, metadata: { code: b.code, name: b.name } });
          return row;
        });
        return reply.code(201).send(r);
      } catch (e) { return dup(e, 'region'); }
    });
    api.patch('/regions/:id', { config: { permission: 'site:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { code: CODE, name: { type: 'string', minLength: 1, maxLength: 200 }, parent_id: { type: ['string', 'null'], format: 'uuid' } } } } }, async (req) => {
      const p = principalOf(req);
      assertTenantWide(p, 'site:write');
      const id = (req.params as { id: string }).id;
      const b = req.body as { code?: string; name?: string; parent_id?: string | null };
      if (b.parent_id === id) throw new Problem('validation_failed', 'A region cannot be its own parent.');
      try {
        return await db.tenant(p.tenantId, async (tx) => {
          const cur = (await sql<Record<string, unknown>>`SELECT code, name, parent_id FROM inv.region WHERE id = ${id} FOR UPDATE`.execute(tx)).rows[0];
          if (!cur) throw new Problem('not_found', 'No such region.');
          if (b.parent_id) {
            const loop = (await sql<{ hit: boolean }>`WITH RECURSIVE up AS (SELECT id, parent_id FROM inv.region WHERE id = ${b.parent_id} UNION ALL SELECT r.id, r.parent_id FROM inv.region r JOIN up ON r.id = up.parent_id) SELECT EXISTS (SELECT 1 FROM up WHERE id = ${id}) AS hit`.execute(tx)).rows[0]!.hit;
            if (loop) throw new Problem('validation_failed', 'That parent would make a loop of regions.');
          }
          const row = (await sql<Record<string, unknown>>`UPDATE inv.region SET code = coalesce(${b.code ?? null}, code), name = coalesce(${b.name ?? null}, name),
              parent_id = ${'parent_id' in b ? sql`${b.parent_id}::uuid` : sql`parent_id`} WHERE id = ${id} RETURNING id, code, name, parent_id, created_at, updated_at, version`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { changes: diff(cur, row, ['code', 'name', 'parent_id']) });
          return row;
        });
      } catch (e) { return dup(e, 'region'); }
    });
    api.delete('/regions/:id', { config: { permission: 'site:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'site:write');
      try {
        await db.tenant(p.tenantId, async (tx) => {
          const n = Number((await sql`DELETE FROM inv.region WHERE id = ${(req.params as { id: string }).id}`.execute(tx)).numAffectedRows ?? 0);
          if (!n) throw new Problem('not_found', 'No such region.');
          await auditInTx(req, tx);
        });
      } catch (e) { if (isFkViolation(e)) throw new Problem('conflict', 'The region still has sub-regions. Move or delete them first.'); throw e; }
      return reply.code(204).send();
    });

    // ---- Sites ----
    api.get('/sites', {
      config: { permission: 'site:read' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: LIMIT_SCHEMA, cursor: { type: 'string' }, region_id: { type: 'string', format: 'uuid' }, kind: SITE_PROPS.kind, tag: { type: 'string', maxLength: 50 }, q: { type: 'string', maxLength: 100 } } } },
    }, async (req) => {
      const p = principalOf(req);
      const q = req.query as { limit: number; cursor?: string; region_id?: string; kind?: string; tag?: string; q?: string };
      const c = cursors.decode<{ n: string; id: string }>(q.cursor);
      const rows = await db.tenant(p.tenantId, async (tx) => (await sql<{ id: string; name: string }>`${SITE_SQL} WHERE ${siteScope(p, 'site:read')}
        ${q.region_id ? sql`AND s.region_id = ${q.region_id}` : sql``} ${q.kind ? sql`AND s.kind = ${q.kind}` : sql``} ${q.tag ? sql`AND ${q.tag} = ANY(s.tags)` : sql``}
        ${q.q ? sql`AND (s.name ILIKE ${'%' + q.q.replace(/[\\%_]/g, '\\$&') + '%'} OR s.code ILIKE ${'%' + q.q.replace(/[\\%_]/g, '\\$&') + '%'})` : sql``}
        ${c ? sql`AND (s.name, s.id) > (${c.n}, ${c.id}::uuid)` : sql``} ORDER BY s.name, s.id LIMIT ${q.limit + 1}`.execute(tx)).rows);
      return page(rows, q.limit, (l) => cursors.encode({ n: l.name, id: l.id }));
    });

    api.get('/sites/:id', { config: { permission: 'site:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, async (tx) => (await sql<{ version: number }>`${SITE_SQL} WHERE s.id = ${(req.params as { id: string }).id} AND ${siteScope(p, 'site:read')}`.execute(tx)).rows[0]);
      if (!r) throw new Problem('not_found', 'No such site.');
      return reply.header('etag', etag(r.version)).send(r);
    });

    api.post('/sites', { config: { permission: 'site:write' }, schema: { body: { type: 'object', additionalProperties: false, required: ['code', 'name'], properties: SITE_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'site:write');
      const b = req.body as SiteIn;
      geo(b);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const id = (await sql<{ id: string }>`INSERT INTO inv.site (tenant_id, code, name, region_id, kind, address, lat, lng, tags)
            VALUES (${p.tenantId}, ${b.code}, ${b.name}, ${b.region_id ?? null}, ${b.kind ?? 'central_office'}, ${b.address ?? null}, ${b.lat ?? null}, ${b.lng ?? null}, ${b.tags ?? []}::text[]) RETURNING id`.execute(tx)).rows[0]!.id;
          const row = (await sql<Record<string, unknown> & { id: string; version: number }>`${SITE_SQL} WHERE s.id = ${id}`.execute(tx)).rows[0]!;
          await auditInTx(req, tx, { targetId: id, metadata: { code: b.code, name: b.name } });
          await emit(tx, { tenantId: p.tenantId, type: 'site.created', subjectType: 'site', subjectId: id, data: { code: b.code, name: b.name } });
          return row;
        });
        return reply.code(201).header('location', `/api/v1/sites/${r.id}`).header('etag', etag(r.version)).send(r);
      } catch (e) { return dup(e, 'site'); }
    });

    api.patch('/sites/:id', { config: { permission: 'site:write' }, schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: SITE_PROPS } } }, async (req, reply) => {
      const p = principalOf(req);
      const id = (req.params as { id: string }).id;
      const b = req.body as SiteIn;
      if ('lat' in b || 'lng' in b) geo(b);
      const want = ifMatch(req);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const cur = (await sql<Record<string, unknown> & { version: number }>`${SITE_SQL} WHERE s.id = ${id} AND ${siteScope(p, 'site:read')} FOR UPDATE OF s`.execute(tx)).rows[0];
          if (!cur) throw new Problem('not_found', 'No such site.');
          const s = p.grants.scope('site:write');
          if (s !== 'all' && !(s?.sites.includes(id))) throw new Problem('permission_denied', 'This needs the site:write permission for this site.', { permission: 'site:write' });
          if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The site is at version ${cur.version}.`);
          const set = FIELDS.filter((f) => f in b).map((f) => sql`${sql.ref(f)} = ${f === 'tags' ? sql`${b.tags}::text[]` : sql`${(b as Record<string, unknown>)[f] ?? null}`}`);
          await sql`UPDATE inv.site SET ${sql.join(set, sql`, `)} WHERE id = ${id}`.execute(tx);
          const row = (await sql<Record<string, unknown> & { version: number }>`${SITE_SQL} WHERE s.id = ${id}`.execute(tx)).rows[0]!;
          const changes = diff(cur, row, FIELDS);
          await auditInTx(req, tx, { changes });
          if (changes) await emit(tx, { tenantId: p.tenantId, type: 'site.updated', subjectType: 'site', subjectId: id, data: { changed: Object.keys(changes) } });
          return row;
        });
        return reply.header('etag', etag(r.version)).send(r);
      } catch (e) { return dup(e, 'site'); }
    });

    api.delete('/sites/:id', { config: { permission: 'site:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'site:write');
      const id = (req.params as { id: string }).id;
      await db.tenant(p.tenantId, async (tx) => {
        const cur = (await sql<{ olts: number }>`SELECT (SELECT count(*)::int FROM inv.olt WHERE site_id = s.id AND deleted_at IS NULL) AS olts FROM inv.site s WHERE s.id = ${id} FOR UPDATE`.execute(tx)).rows[0];
        if (!cur) throw new Problem('not_found', 'No such site.');
        if (cur.olts) throw new Problem('conflict', `The site still has ${cur.olts} OLT(s). Move or remove them first.`);
        // Removed OLTs keep their history but let go of the site.
        await sql`UPDATE inv.olt SET site_id = NULL WHERE site_id = ${id} AND deleted_at IS NOT NULL`.execute(tx);
        try { await sql`DELETE FROM inv.site WHERE id = ${id}`.execute(tx); } catch (e) { if (isFkViolation(e)) throw new Problem('conflict', 'Collectors or warehouses still belong to this site.'); throw e; }
        await auditInTx(req, tx);
        await emit(tx, { tenantId: p.tenantId, type: 'site.deleted', subjectType: 'site', subjectId: id, data: {} });
      });
      return reply.code(204).send();
    });
  };
}
