// Compile-time checks (run by `npm run typecheck`): wrong paths, missing parameters and bodies do not compile.
import { test } from 'node:test';
import { createClient } from '../src/index.ts';

test('types (checked by tsc)', () => {
  const fc = createClient({ baseUrl: 'http://x', fetch: (async () => new Response('{}')) as unknown as typeof fetch });
  const typed = async () => {
    const onu = await fc.get('/onus/{onu_id}', { path: { onu_id: 'x' } });
    const sn: string | null | undefined = onu.serial_number; void sn;
    // @ts-expect-error unknown path
    await fc.get('/no-such-path');
    // @ts-expect-error path parameter required
    await fc.get('/onus/{onu_id}');
    // @ts-expect-error body required to create a site
    await fc.post('/sites');
    // @ts-expect-error GET has no body
    await fc.get('/alarms', { body: {} });
  };
  void typed;
});
