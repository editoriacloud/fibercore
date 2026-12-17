// The TypeScript SDK (packages/sdk) against a real FiberCore app: typed calls, ETags,
// problems and pagination behave as documented (FC-P10-001, D140).
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../src/platform/db.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule } from '../src/modules/inventory/index.ts';
import { createClient, FiberCoreError } from '../../packages/sdk/src/index.ts';
import { needsDb, openDb, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, setupAdmin } from './helpers/app.ts';

/** `fetch` that goes through app.inject, so the SDK talks to the real routes without a socket. */
const injectFetch = (app: () => FastifyInstance) => (async (input: string, init: RequestInit = {}) => {
  const u = new URL(input);
  const r = await app().inject({ method: (init.method ?? 'GET') as 'GET', url: u.pathname + u.search, headers: init.headers as Record<string, string>, ...(init.body ? { payload: String(init.body) } : {}) });
  return new Response(r.statusCode === 204 || r.statusCode === 304 ? null : r.body, { status: r.statusCode, headers: r.headers as Record<string, string> });
}) as unknown as typeof fetch;

describe('SDK against the API', needsDb, () => {
  let db: Database;
  let app: FastifyInstance;
  let token = '';
  const { call } = client(() => app);
  before(async () => {
    await resetDatabase();
    db = openDb();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule]);
    ({ token } = await setupAdmin(db, call));
  });
  after(async () => { await app?.close(); await db?.close(); });

  test('create, read, update with If-Match, list with pagination, delete; problems become FiberCoreError', async () => {
    const fc = createClient({ baseUrl: 'http://fibercore.test', token, fetch: injectFetch(() => app) });
    const region = await fc.post('/regions', { body: { code: 'NBO', name: 'Nairobi' } });
    const created = await fc.post('/sites', { body: { code: 'HQ', name: 'Head office', kind: 'central_office', region_id: region.id } });
    for (const code of ['A1', 'A2', 'A3']) await fc.post('/sites', { body: { code, name: code, kind: 'cabinet' } });
    const site = await fc.get('/sites/{site_id}', { path: { site_id: created.id } });
    assert.equal(site.name, 'Head office');
    const changed = await fc.patch('/sites/{site_id}', { path: { site_id: created.id }, body: { name: 'HQ Nairobi' }, ifMatch: `"${site.version}"` });
    assert.equal(changed.name, 'HQ Nairobi');
    await assert.rejects(fc.patch('/sites/{site_id}', { path: { site_id: created.id }, body: { name: 'Stale' }, ifMatch: `"${site.version}"` }),
      (e: FiberCoreError) => e instanceof FiberCoreError && e.status === 412);
    const codes: string[] = [];
    for await (const s of fc.paginate('/sites', { query: { limit: 2 } })) codes.push(s.code);
    assert.deepEqual(codes.sort(), ['A1', 'A2', 'A3', 'HQ']);
    await fc.delete('/sites/{site_id}', { path: { site_id: created.id } });
    await assert.rejects(fc.get('/sites/{site_id}', { path: { site_id: created.id } }), (e: FiberCoreError) => e.code === 'not_found' && e.status === 404);
    const users = await fc.get('/users');
    assert.equal(users.data?.[0]?.email, 'admin@acme.test');
    const anonymous = createClient({ baseUrl: 'http://fibercore.test', fetch: injectFetch(() => app) });
    await assert.rejects(anonymous.get('/sites'), (e: FiberCoreError) => e.status === 401);
  });
});
