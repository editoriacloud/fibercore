# @fibercore/sdk

TypeScript and JavaScript client for the FiberCore API. Its types are generated from the OpenAPI document, so a wrong path, a missing parameter or a misspelt field is a compile error. It has no runtime dependencies and runs in Node 22+, browsers, Deno and Bun.

```ts
import { createClient, FiberCoreError } from '@fibercore/sdk';

const fc = createClient({ baseUrl: 'https://noc.example.net', apiKey: process.env.FC_API_KEY });

// Every ONU with loss of signal on one OLT, page by page.
for await (const onu of fc.paginate('/onus', { query: { olt_id, oper_state: 'los' } })) {
  console.log(onu.external_ref, onu.serial_number);
}

// Reboot and wait up to 30 s for the result.
const job = await fc.post('/onus/{onu_id}/reboot', { path: { onu_id }, query: { wait: 30 }, body: { reason: 'Customer call 4411' } });

// Edit with optimistic concurrency: a 412 means someone changed it first.
const site = await fc.get('/sites/{site_id}', { path: { site_id } });
try {
  await fc.patch('/sites/{site_id}', { path: { site_id }, body: { name: 'HQ' }, ifMatch: `"${site.version}"` });
} catch (e) {
  if (e instanceof FiberCoreError && e.status === 412) { /* reload and retry */ }
}
```

| Feature | Behaviour |
|---|---|
| Authentication | `apiKey` (an `fc_live_…` key), or `token` as a string or a function that returns a fresh access token |
| Errors | Non-2xx answers throw `FiberCoreError` with `status`, `code` and the full RFC 9457 `problem` |
| Retries | After 429 and 503, waiting as long as the server says (`Retry-After` or `retry_after`), up to `retries` (default 2). **Only GET, PUT and DELETE are retried**: a POST could repeat a device action |
| Pagination | `paginate()` follows `page.next_cursor` |
| Jobs | `waitForJob(id)` long-polls `GET /jobs/{id}?wait=` until the job finishes |

The types are in `src/schema.ts`, generated from `docs/phase-4/openapi/fibercore-v1.yaml`. After changing the document, run `npm run sdk:generate` at the repository root. A test fails while the file is out of date.

The full reference is served by every FiberCore server at `/api/docs/`. The machine-readable document is at `/api/v1/openapi.json`.
