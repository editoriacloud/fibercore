/**
 * Module 8b: webhooks (FC-P8-008). Endpoint management, signed delivery with
 * retries and the SSRF guard, the delivery log and the event catalogue.
 */
import { sql } from 'kysely';
import type { FcModule } from '../../platform/modules.ts';
import { Cursors } from '../../platform/pagination.ts';
import { runDue, SEALED_WEBHOOK_SECRETS, webhookSink } from './delivery.ts';
import { webhookRoutes } from './routes.ts';

declare const __FC_VERSION__: string;
const VERSION = typeof __FC_VERSION__ === 'string' ? __FC_VERSION__ : '0.0.0-dev';

export { signature, typeMatches, addressProblem } from './delivery.ts';

export const webhooksModule: FcModule = {
  name: 'webhooks',
  sealed: { columns: [SEALED_WEBHOOK_SECRETS] },
  register(ctx) {
    const master = ctx.cfg.masterKey!;
    let wakeUp: (() => void) | null = null;
    const wake = () => wakeUp?.();
    let installation: Promise<string> | null = null;
    const installationId = () => (installation ??= ctx.db.system(async (tx) => (await sql<{ id: string }>`SELECT id FROM ops.installation`.execute(tx)).rows[0]!.id));
    const stats = { delivered: 0 };
    ctx.sink(webhookSink(wake));
    ctx.routes(webhookRoutes(ctx.db, master, new Cursors(master), { installationId, version: VERSION, wake }));
    ctx.service('worker', 'webhook-delivery', async () => {
      let stopped = false;
      let timer: NodeJS.Timeout | null = null;
      let running: Promise<void> | null = null;
      const loop = async () => {
        timer = null;
        try {
          const id = await installationId();
          for (let n = 1; n > 0 && !stopped;) { n = await runDue(ctx.db, master, id, VERSION); stats.delivered += n; }
        } catch (e) { ctx.log.warn({ err: (e as Error).message }, 'webhook delivery round failed'); }
        if (!stopped) timer = setTimeout(() => { running = loop(); }, 2000);
      };
      wakeUp = () => { if (timer && !stopped) { clearTimeout(timer); timer = setTimeout(() => { running = loop(); }, 50); } };
      running = loop();
      return { async stop() { stopped = true; if (timer) clearTimeout(timer); await running; } };
    });
    ctx.metrics(() => ['# TYPE fc_webhook_attempts_total counter', `fc_webhook_attempts_total ${stats.delivered}`]);
  },
};
