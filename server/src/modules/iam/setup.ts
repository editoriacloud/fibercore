/**
 * First-run setup (FR-SYS-001). While the installation has no users, a setup
 * token, HMAC(master key, installation id), lets the operator create the first
 * tenant and administrator from the browser. Only someone who can read the
 * server's configuration or logs knows it, so a freshly exposed install cannot
 * be claimed by a stranger. Once any user exists, setup is closed for good.
 */
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import type { IamDeps } from './deps.ts';
import { AuthService } from './auth.ts';
import { assertPasswordOk } from './passwords.ts';
import { meta, sendTokens } from './http.ts';
import { note } from '../audit/hook.ts';

export const deriveSetupToken = (master: Buffer, installationId: string) => createHmac('sha256', master).update(`fibercore setup:${installationId}`).digest('base64url').slice(0, 32);

export async function needsSetup(db: Database): Promise<boolean> {
  return db.system(async (tx) => !(await sql<{ any: boolean }>`SELECT EXISTS (SELECT 1 FROM iam.user) AS any`.execute(tx)).rows[0]!.any);
}

export interface FirstAdmin { tenant: { slug: string; name: string }; admin: { email: string; display_name: string; password: string } }

/** Create the first tenant and its administrator (also used by the CLI). */
export async function createFirstAdmin(db: Database, hash: string, b: FirstAdmin): Promise<{ tenantId: string; userId: string }> {
  return db.system(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(1178825317, 3)`.execute(tx); // serialise concurrent setup attempts
    if ((await sql<{ any: boolean }>`SELECT EXISTS (SELECT 1 FROM iam.user) AS any`.execute(tx)).rows[0]!.any) throw new Problem('setup_completed', 'Setup was already completed. Sign in instead.');
    const tenantId = (await sql<{ id: string }>`INSERT INTO iam.tenant (slug, name, kind) VALUES (${b.tenant.slug}, ${b.tenant.name}, 'operator') RETURNING id`.execute(tx)).rows[0]!.id;
    const userId = (await sql<{ id: string }>`INSERT INTO iam.user (tenant_id, email, display_name, password_hash, status)
      VALUES (${tenantId}, ${b.admin.email}, ${b.admin.display_name}, ${hash}, 'active') RETURNING id`.execute(tx)).rows[0]!.id;
    // The installation owner: tenant administrator plus platform administration.
    await sql`INSERT INTO iam.role_assignment (tenant_id, user_id, role_id)
      SELECT ${tenantId}, ${userId}, id FROM iam.role WHERE tenant_id IS NULL AND key IN ('tenant_admin', 'platform_admin')`.execute(tx);
    return { tenantId, userId };
  });
}

export const SETUP_BODY = { type: 'object', additionalProperties: false, required: ['setup_token', 'tenant', 'admin'], properties: {
  setup_token: { type: 'string', maxLength: 100 },
  tenant: { type: 'object', additionalProperties: false, required: ['slug', 'name'], properties: { slug: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,62}$' }, name: { type: 'string', minLength: 1, maxLength: 200 } } },
  admin: { type: 'object', additionalProperties: false, required: ['email', 'display_name', 'password'], properties: { email: { type: 'string', format: 'email', maxLength: 254 }, display_name: { type: 'string', minLength: 1, maxLength: 200 }, password: { type: 'string', maxLength: 1024 } } },
} } as const;

export function setupRoutes(d: IamDeps) {
  return async (api: FastifyInstance) => {
    api.get('/setup', { config: { permission: 'public' } }, async () => ({ needs_setup: await needsSetup(d.db) }));
    api.post('/setup', { config: { permission: 'public' }, schema: { body: SETUP_BODY } }, async (req, reply) => {
      const b = req.body as FirstAdmin & { setup_token: string };
      if (!(await needsSetup(d.db))) throw new Problem('setup_completed', 'Setup was already completed. Sign in instead.');
      if (!AuthService.same(b.setup_token, await d.setupToken())) throw new Problem('unauthenticated', 'The setup token is not correct. Run `node server.js setup-token` on the server, or look for it in the start-up log.');
      assertPasswordOk(b.admin.password, { email: b.admin.email }, '/admin/password');
      const { tenantId, userId } = await createFirstAdmin(d.db, await d.hasher.hash(b.admin.password), b);
      note(req, { tenantId, actor: { type: 'user', id: userId }, action: 'setup.complete', targetType: 'tenant', targetId: tenantId, metadata: { admin_user_id: userId } });
      const t = await d.auth.openSession(tenantId, userId, ['pwd'], false, meta(req));
      return reply.code(201).send(sendTokens(req, reply, t, d.secureCookies, d.auth.refreshTtlDays * 86_400));
    });
  };
}
