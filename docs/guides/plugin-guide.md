# FiberCore OSS — Plugin and Integration Guide

| Field | Value |
|---|---|
| Document | FC-GUIDE-EXT |
| Applies to | 0.9.0-dev |
| Audience | Developers connecting FiberCore to other systems (billing, CRM, ticketing, monitoring) or extending it |
| See also | [Driver SDK guide](driver-sdk-guide.md), the API reference at `/api/docs/` on every server, [`packages/sdk`](../../packages/sdk/README.md) |

## 1. Extension points — what exists today

FiberCore is extended at **defined seams**, not by loading arbitrary code into the server. That is deliberate: the server holds every OLT credential, so any code inside it has full trust (D36). The seams:

| Seam | For | Status |
|---|---|---|
| **REST API** (`/api/v1`, OpenAPI 3.1) | Everything the UI does: provisioning, inventory, ODN, stock, alarms, reports | Available; the UI uses only this API |
| **TypeScript SDK** (`@fibercore/sdk`) | Typed client for the API | Available ([`packages/sdk`](../../packages/sdk/)) |
| **Webhooks** | Push events to other systems (signed, retried) | Available, 50+ event types |
| **Realtime** (Socket.IO) | Live event stream for dashboards and NOC tools | Available |
| **Drivers** | Support for more OLT vendors and models | Available as **bundled** drivers, added in the source tree ([Driver SDK guide](driver-sdk-guide.md)) |
| **Prometheus metrics** | Monitoring | Available (`/metrics`) |
| **Server modules** (`FcModule`) | Features inside the server | Internal API for FiberCore's own modules; a new feature is a pull request (see [Developer guide](developer-guide.md)) |
| Installing third-party drivers at runtime (`driver install` with integrity pinning) | Vendor drivers shipped outside the release | **Designed (FC-P5-001 §4.2), not built.** Today a driver is added to `packages/drivers` and the release is rebuilt |
| Declarative driver profiles (templates and parsers as data) | Long-tail white-label OLTs without code | **Designed (D34), not built** |

There is no separate "plugin" mechanism that runs third-party code in the server. Integrations live outside FiberCore and talk to it through the API, webhooks and realtime. Vendor support goes into drivers.

## 2. The API

- Reference: `https://<server>/api/docs/` (Swagger UI) and `https://<server>/api/v1/openapi.json`. The source is [`docs/phase-4/openapi/fibercore-v1.yaml`](../phase-4/openapi/fibercore-v1.yaml); a test keeps it identical to the routes.
- **Authentication:** an API key in `Authorization: Bearer fc_live_…` (create it in Administration → API keys with the narrowest scopes and allowed addresses).
- **Conventions:**
  - Errors are RFC 9457 problems: `{ type, title, status, code, detail, errors[] }`. Branch on `code`, not on text.
  - Lists use cursors: `?limit=…`, then `page.next_cursor` → `?cursor=…`.
  - Updates use optimistic concurrency: send `If-Match: "<version>"`; a `412` means someone changed it first.
  - Device actions return a **job** (`202`). Add `?wait=30` to wait up to 30 s, or poll `GET /jobs/{id}?wait=…`.
  - `429` and `503` carry `Retry-After`. Do not retry a `POST` that may have reached a device without checking the job.

Example with the SDK:

```ts
import { createClient } from '@fibercore/sdk';
const fc = createClient({ baseUrl: 'https://noc.example.net', apiKey: process.env.FC_API_KEY });

for await (const onu of fc.paginate('/onus', { query: { oper_state: 'los' } })) console.log(onu.serial_number);
const job = await fc.post('/onus/{onu_id}/reboot', { path: { onu_id }, query: { wait: 30 }, body: { reason: 'Ticket 4411' } });
```

Typical billing/CRM integration: create a customer's service by authorizing an ONU with a template and `external_ref` = the customer id; suspend and resume on non-payment (`/onus/{id}/suspend`, `/resume`); listen for `onu.offline` and `onu.signal.low` to open tickets.

## 3. Webhooks

Create endpoints in Administration → Webhooks (or `POST /webhooks`). Each delivery is an HTTP `POST` with a **CloudEvents 1.0** JSON body:

```json
{ "specversion": "1.0", "id": "…", "source": "…", "type": "onu.offline", "time": "2026-12-17T08:30:00Z",
  "subject": "onus/…", "tenantid": "…", "sequence": "…", "datacontenttype": "application/json", "data": { … } }
```

Headers: `content-type: application/cloudevents+json`, `fibercore-event-id`, `fibercore-delivery-id`, `fibercore-delivery-attempt`, `fibercore-signature`.

**Verify every request** before acting on it:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret, toleranceS = 300) {
  const parts = Object.groupBy(header.split(','), (p) => p.split('=')[0]);
  const t = Number(parts.t?.[0].slice(2));
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceS) return false;          // replay window
  const want = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  return (parts.v1 ?? []).some((p) => {                                           // two during a secret rotation
    const got = Buffer.from(p.slice(3), 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
```

Behaviour you can rely on:

- Answer `2xx` quickly (within the endpoint timeout); do the work asynchronously.
- Failed deliveries are retried after 10 s, 30 s, 2 min, 10 min, 30 min and then hourly, for 24 hours. Then the endpoint is disabled and a `webhook.disabled` event is sent.
- Delivery is **at least once**: de-duplicate on `fibercore-event-id` (or the CloudEvent `id`). Use `sequence` to order events.
- Subscribing to `onu.*` includes ONU event types added in later versions.

Event families: `onu.*` (online, offline, los, dying_gasp, discovered, provisioning_started/provisioned/provisioning_failed, imported, updated, deleted, enabled, disabled, suspended, resumed, rebooted, service.changed, signal.low/critical/overload/ok), `olt.*` (created, updated, deleted, online, offline, reachability_changed, lifecycle_changed, inventory_synced, inventory_changed, trap, restarted, link_down, link_up), `configuration.changed`, `alarm.*`, `incident.*`, `job.succeeded`, `job.failed`, `site.*`, `odn.tree_changed`, `stock.moved`, `webhook.disabled`, `fibercore.ping` (test events). The full list with payloads is in the API reference.

## 4. Realtime stream

Socket.IO at path `/api/v1/realtime` (WebSocket, with long-polling fallback). Authenticate with an access token or API key in the handshake, then subscribe to topics:

```js
import { io } from 'socket.io-client';
const s = io('https://noc.example.net', { path: '/api/v1/realtime', auth: { token: process.env.FC_API_KEY } });
s.emit('subscribe', { topics: ['onu.*', 'alarm.*', 'jobs/<job-id>'] }, (ack) => console.log(ack));
s.on('cloudevent', (e) => console.log(e.type, e.subject));   // each event is a CloudEvent
```

A topic containing `/` matches the event subject; otherwise it matches the type (`*` suffix allowed). You only receive events your permissions and OLT scope allow. Realtime is for live screens; for reliable integration use webhooks, which are retried.

## 5. Writing a new driver

See the [Driver SDK guide](driver-sdk-guide.md). In short: implement the `Driver` contract in `packages/drivers/src/<vendor>/`, test it against a scripted simulator, add it to `BUNDLED_DRIVERS`, rebuild the release.
