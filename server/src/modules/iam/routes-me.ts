/**
 * The signed-in user's own preferences and saved views (FC-P9-004 §5–6), and
 * the web UI's runtime settings. Users only; API keys have no preferences.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Config } from '../../platform/config.ts';
import { Problem } from '../../platform/errors.ts';
import type { IamDeps } from './deps.ts';
import { principalOf } from './guard.ts';
import { idParams } from './http.ts';
import { userOnly } from './routes-auth.ts';

const PAGE = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,39}$' } as const;
const VIEW_PROPS = {
  name: { type: 'string', minLength: 1, maxLength: 80 },
  query: { type: 'object', maxProperties: 30, additionalProperties: { type: ['string', 'number', 'boolean'], maxLength: 200 } },
  columns: { type: ['array', 'null'], maxItems: 40, uniqueItems: true, items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' } },
  shared: { type: 'boolean' },
} as const;
const VIEW_SQL = sql`SELECT v.id, v.page, v.name, v.query, v.columns, v.shared, v.created_at, v.updated_at, v.version, v.user_id,
  (SELECT display_name FROM iam.user u WHERE u.id = v.user_id) AS owner_name FROM iam.saved_view v`;

export function meRoutes(d: IamDeps, cfg: Config) {
  return async (api: FastifyInstance) => {
    api.get('/ui/config', { config: { permission: 'authenticated', allowRestricted: true } }, async () => ({
      map: { tile_url: cfg.map.tileUrl, attribution: cfg.map.attribution },
    }));

    api.patch('/auth/me', {
      config: { permission: 'authenticated' },
      schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
        display_name: { type: 'string', minLength: 1, maxLength: 200 },
        locale: { type: ['string', 'null'], pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$', maxLength: 35 },
        timezone: { type: ['string', 'null'], maxLength: 64 } } } },
    }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      const b = req.body as { display_name?: string; locale?: string | null; timezone?: string | null };
      if (b.timezone) { try { new Intl.DateTimeFormat('en', { timeZone: b.timezone }); } catch { throw new Problem('validation_failed', 'Unknown time zone.', { field: 'timezone' }); } }
      await d.db.tenant(p.tenantId, (tx) => sql`UPDATE iam.user SET
          display_name = ${'display_name' in b ? sql`${b.display_name}` : sql`display_name`},
          locale = ${'locale' in b ? sql`${b.locale}` : sql`locale`},
          timezone = ${'timezone' in b ? sql`${b.timezone}` : sql`timezone`}
        WHERE id = ${p.id}`.execute(tx));
      return reply.code(204).send();
    });

    // ---- Saved views ----
    const view = (r: Record<string, unknown>, me: string) => {
      const { user_id, ...rest } = r;
      return { ...rest, mine: user_id === me };
    };
    api.get('/auth/views', {
      config: { permission: 'authenticated' },
      schema: { querystring: { type: 'object', additionalProperties: false, required: ['page'], properties: { page: PAGE } } },
    }, async (req) => {
      const p = userOnly(principalOf(req));
      const { page } = req.query as { page: string };
      const rows = await d.db.tenant(p.tenantId, async (tx) => (await sql<Record<string, unknown>>`${VIEW_SQL}
        WHERE v.page = ${page} AND (v.user_id = ${p.id} OR v.shared) ORDER BY v.user_id = ${p.id} DESC, lower(v.name) LIMIT 200`.execute(tx)).rows);
      return { data: rows.map((r) => view(r, p.id)), page: { has_more: false, next_cursor: null } };
    });
    api.post('/auth/views', {
      config: { permission: 'authenticated' },
      schema: { body: { type: 'object', additionalProperties: false, required: ['page', 'name'], properties: { page: PAGE, ...VIEW_PROPS } } },
    }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      const b = req.body as { page: string; name: string; query?: object; columns?: string[] | null; shared?: boolean };
      const r = await d.db.tenant(p.tenantId, async (tx) => {
        const n = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM iam.saved_view WHERE user_id = ${p.id}`.execute(tx)).rows[0]!.n;
        if (n >= 200) throw new Problem('quota_exceeded', 'You have 200 saved views; delete some first.');
        const id = (await sql<{ id: string }>`INSERT INTO iam.saved_view (tenant_id, user_id, page, name, query, columns, shared)
          VALUES (${p.tenantId}, ${p.id}, ${b.page}, ${b.name}, ${JSON.stringify(b.query ?? {})}::jsonb, ${b.columns ?? null}, ${b.shared ?? false}) RETURNING id`.execute(tx)).rows[0]!.id;
        return (await sql<Record<string, unknown>>`${VIEW_SQL} WHERE v.id = ${id}`.execute(tx)).rows[0]!;
      });
      return reply.code(201).header('location', `/api/v1/auth/views/${r.id as string}`).send(view(r, p.id));
    });
    api.patch('/auth/views/:id', {
      config: { permission: 'authenticated' },
      schema: { params: idParams(), body: { type: 'object', additionalProperties: false, minProperties: 1, properties: VIEW_PROPS } },
    }, async (req) => {
      const p = userOnly(principalOf(req));
      const id = (req.params as { id: string }).id;
      const b = req.body as { name?: string; query?: object; columns?: string[] | null; shared?: boolean };
      return d.db.tenant(p.tenantId, async (tx) => {
        const set = [
          ...('name' in b ? [sql`name = ${b.name}`] : []),
          ...('query' in b ? [sql`query = ${JSON.stringify(b.query)}::jsonb`] : []),
          ...('columns' in b ? [sql`columns = ${b.columns ?? null}`] : []),
          ...('shared' in b ? [sql`shared = ${b.shared}`] : []),
        ];
        const ok = (await sql`UPDATE iam.saved_view SET ${sql.join(set)} WHERE id = ${id} AND user_id = ${p.id} RETURNING id`.execute(tx)).rows.length;
        if (!ok) throw new Problem('not_found', 'No such saved view of yours.');
        return view((await sql<Record<string, unknown>>`${VIEW_SQL} WHERE v.id = ${id}`.execute(tx)).rows[0]!, p.id);
      });
    });
    api.delete('/auth/views/:id', { config: { permission: 'authenticated' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = userOnly(principalOf(req));
      const id = (req.params as { id: string }).id;
      const n = await d.db.tenant(p.tenantId, async (tx) => (await sql`DELETE FROM iam.saved_view WHERE id = ${id} AND user_id = ${p.id} RETURNING id`.execute(tx)).rows.length);
      if (!n) throw new Problem('not_found', 'No such saved view of yours.');
      return reply.code(204).send();
    });
  };
}
