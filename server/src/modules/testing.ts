/**
 * Test-only module, registered only when FC_TEST_ROUTES=true (refused in
 * production by config validation). Lets the end-to-end suite drive the
 * platform through the built artefact: create a tenant, enqueue a job, and
 * receive its events over realtime, across processes.
 */
import type { FcModule } from '../platform/modules.ts';
import { enqueue } from '../platform/jobs.ts';

export const testingModule: FcModule = {
  name: 'testing',
  register(ctx) {
    ctx.routes((api) => {
      api.post('/__test/tenants', { config: { permission: 'public' }, schema: { body: { type: 'object', required: ['slug'], properties: { slug: { type: 'string' } } } } }, async (req) => {
        const { slug } = req.body as { slug: string };
        return ctx.db.system(async (tx) => tx.insertInto('iam.tenant').values({ slug, name: slug }).returning('id').executeTakeFirstOrThrow());
      });
      api.post('/__test/jobs', { config: { permission: 'public' }, schema: { body: { type: 'object', required: ['tenant_id'], properties: { tenant_id: { type: 'string' }, ms: { type: 'integer' }, olt_id: { type: 'string' } } } } }, async (req, reply) => {
        const b = req.body as { tenant_id: string; ms?: number; olt_id?: string };
        const job = await ctx.db.tenant(b.tenant_id, (tx) => enqueue(tx, { tenantId: b.tenant_id, kind: 'test.sleep', input: { ms: b.ms ?? 10 }, oltId: b.olt_id ?? null, requestedBy: { type: 'system' }, requestId: String(req.id) }));
        return reply.code(202).send(job);
      });
      api.get('/__test/tenants/:tenant/jobs/:id', { config: { permission: 'public' } }, async (req) => {
        const p = req.params as { tenant: string; id: string };
        return ctx.db.tenant(p.tenant, (tx) => tx.selectFrom('ops.job').selectAll().where('id', '=', p.id).executeTakeFirstOrThrow());
      });
    });
    ctx.job('test.sleep', async (j) => {
      await new Promise((r) => setTimeout(r, Number((j.job.input as { ms: number }).ms)));
      return { pid: process.pid };
    });
    ctx.realtimeAuth(async (h) => (typeof h.auth.test_tenant === 'string' ? { tenantId: h.auth.test_tenant } : null));
  },
};
