/**
 * Webhook delivery (FC-P4-001 §10.3, FR-WHK-001…009).
 *
 *  - The outbox sink turns each committed event into one delivery row per
 *    matching endpoint (type pattern, then the OLT/site/tag filter).
 *  - The delivery worker claims due rows with SKIP LOCKED (any number of
 *    worker processes), POSTs the CloudEvent signed with every live secret,
 *    records the attempt, and retries with back-off for 24 h before `dead`.
 *  - SSRF guard: the host is resolved on every attempt, every address is
 *    checked, and the connection goes to the checked address only.
 *  - An endpoint failing continuously for 24 h becomes `disabled_failing`.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { sql } from 'kysely';
import type { Database, Tx } from '../../platform/db.ts';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';
import type { SealedColumn } from '../../platform/keyrotation.ts';
import { emit, toCloudEvent, type CloudEvent, type OutboxRow, type OutboxSink } from '../../platform/outbox.ts';

export const BACKOFF_S = [10, 30, 120, 600, 1800, 3600];
export const GIVE_UP_MS = 24 * 3600_000;

export interface EndpointRow {
  id: string; tenant_id: string; name: string; url: string; event_types: string[]; filter: { site_ids?: string[]; olt_ids?: string[]; tags?: string[] };
  status: 'active' | 'paused' | 'disabled_failing'; allow_http: boolean; allow_private_target: boolean; timeout_ms: number;
  consecutive_failures: number; last_success_at: Date | null; created_at: Date;
}

export function typeMatches(patterns: readonly string[], type: string): boolean {
  return patterns.some((p) => p === '*' || p === type || (p.endsWith('.*') && type.startsWith(p.slice(0, -1))));
}

// ---------------------------------------------------------------- secrets
const ctxOf = (endpointId: string) => `intg.webhook_secret:${endpointId}`;
/** For master-key rotation (FC-P10-013). */
export const SEALED_WEBHOOK_SECRETS: SealedColumn = { table: 'intg.webhook_secret', id: 'id', column: 'secret_enc', storage: 'bytea', contextColumn: 'endpoint_id', context: ctxOf };
export const newSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;
export const sealSecret = (master: Keyring, endpointId: string, secret: string) => Buffer.from(JSON.stringify(master.seal(secret, ctxOf(endpointId))));

export async function liveSecrets(tx: Tx, master: Keyring, endpointId: string): Promise<string[]> {
  const rows = (await sql<{ secret_enc: Buffer }>`SELECT secret_enc FROM intg.webhook_secret WHERE endpoint_id = ${endpointId} AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC`.execute(tx)).rows;
  return rows.map((r) => master.open(JSON.parse(r.secret_enc.toString()) as Sealed, ctxOf(endpointId)));
}

/** `t=<unix>,v1=<hex>[,v1=<hex>]`: HMAC-SHA256 over "<t>.<body>" with each live secret. */
export function signature(secrets: readonly string[], body: string, t = Math.floor(Date.now() / 1000)): string {
  return [`t=${t}`, ...secrets.map((s) => `v1=${createHmac('sha256', s).update(`${t}.${body}`).digest('hex')}`)].join(',');
}

// ---------------------------------------------------------------- SSRF guard
const always = new BlockList(); // never, not even with allow_private_target
for (const [a, p] of [['0.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) always.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['fe80::', 10], ['ff00::', 8]] as const) always.addSubnet(a, p, 'ipv6');
const priv = new BlockList();
for (const [a, p] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['100.64.0.0', 10], ['198.18.0.0', 15]] as const) priv.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::1', 128], ['fc00::', 7]] as const) priv.addSubnet(a, p, 'ipv6');

export function addressProblem(ip: string, allowPrivate: boolean): string | null {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const addr = mapped ? mapped[1]! : ip;
  const fam = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
  if (always.check(addr, fam)) return 'a link-local, multicast or unspecified address';
  if (!allowPrivate && priv.check(addr, fam)) return 'a private or loopback address (an administrator can allow private targets for this endpoint)';
  return null;
}

/** Static checks before saving an endpoint. */
export function urlProblem(raw: string, allowHttp: boolean): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return 'not a valid URL'; }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowHttp)) return allowHttp ? 'must be http(s)' : 'must use https (an administrator can allow http for this endpoint)';
  if (u.username || u.password) return 'must not contain credentials; receivers authenticate requests by their signature';
  if (u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname === 'metadata.google.internal') return 'a local or metadata host name';
  return null;
}

// ---------------------------------------------------------------- HTTP
export interface AttemptResult { status: number | null; latencyMs: number; error: string | null; excerpt: string | null; headers: Record<string, string> | null; requestHeaders: Record<string, string> }

export async function post(ep: Pick<EndpointRow, 'url' | 'allow_http' | 'allow_private_target' | 'timeout_ms'>, body: string, headers: Record<string, string>): Promise<AttemptResult> {
  const t0 = Date.now();
  const res = (status: number | null, error: string | null, excerpt: string | null = null, h: Record<string, string> | null = null): AttemptResult =>
    ({ status, latencyMs: Date.now() - t0, error, excerpt, headers: h, requestHeaders: headers });
  const bad = urlProblem(ep.url, ep.allow_http);
  if (bad) return res(null, `ssrf_blocked: ${bad}`);
  const u = new URL(ep.url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addrs: { address: string; family: number }[];
  try { addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true }); } catch (e) { return res(null, `dns: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
  for (const a of addrs) { const why = addressProblem(a.address, ep.allow_private_target); if (why) return res(null, `ssrf_blocked: ${host} resolves to ${a.address}, ${why}`); }
  const pinned = addrs[0]!;
  return new Promise<AttemptResult>((resolve) => {
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) }, timeout: ep.timeout_ms,
      // Connect to the address that was checked, never to a fresh resolution (DNS rebinding).
      lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) => (o?.all ? cb(null, [pinned]) : cb(null, pinned.address, pinned.family))) as never,
    }, (r: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      r.on('data', (c: Buffer) => { if (size < 4096) chunks.push(c); size += c.length; });
      r.on('end', () => {
        const h: Record<string, string> = {};
        for (const k of ['content-type', 'retry-after', 'server']) if (typeof r.headers[k] === 'string') h[k] = r.headers[k] as string;
        resolve(res(r.statusCode ?? null, null, Buffer.concat(chunks).toString('utf8').slice(0, 4096), h));
      });
      r.on('error', (e) => resolve(res(r.statusCode ?? null, `read: ${e.message}`)));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e: NodeJS.ErrnoException) => resolve(res(null, e.message === 'timeout' ? 'timeout' : /certificate|SSL|TLS/i.test(e.message) ? `tls: ${e.message}` : `connect: ${e.code ?? e.message}`)));
    req.end(body);
  });
}

// ---------------------------------------------------------------- sink
type Ctx = { olts: Map<string, { site_id: string | null; tags: string[] }>; onus: Map<string, string[]> };
const oltOf = (e: CloudEvent) => {
  const d = (e.data ?? {}) as { olt_id?: unknown };
  if (typeof d.olt_id === 'string') return d.olt_id;
  return e.subject.startsWith('olts/') ? e.subject.slice(5) : null;
};
function filterMatches(f: EndpointRow['filter'], e: CloudEvent, c: Ctx): boolean {
  const any = (f.olt_ids?.length ?? 0) + (f.site_ids?.length ?? 0) + (f.tags?.length ?? 0);
  if (!any) return true;
  const oltId = oltOf(e);
  const olt = oltId ? c.olts.get(oltId) : undefined;
  if (f.olt_ids?.length && !(oltId && f.olt_ids.includes(oltId))) return false;
  if (f.site_ids?.length && !(olt?.site_id && f.site_ids.includes(olt.site_id))) return false;
  if (f.tags?.length) {
    const tags = e.subject.startsWith('onus/') ? c.onus.get(e.subject.slice(5)) ?? [] : olt?.tags ?? [];
    if (!f.tags.some((t) => tags.includes(t))) return false;
  }
  return true;
}

/** Fan-out of committed events to delivery rows (runs in the dispatch transaction). */
export function webhookSink(wake: () => void): OutboxSink {
  return {
    name: 'webhooks',
    async deliver(tx, events) {
      const relevant = events.filter((e) => e.type !== 'fibercore.ping');
      if (!relevant.length) return;
      const tenants = [...new Set(relevant.map((e) => e.tenantid))];
      const eps = (await sql<EndpointRow>`SELECT * FROM intg.webhook_endpoint WHERE tenant_id = ANY(${tenants}::uuid[]) AND status IN ('active', 'paused')`.execute(tx)).rows;
      if (!eps.length) return;
      const c: Ctx = { olts: new Map(), onus: new Map() };
      if (eps.some((ep) => Object.keys(ep.filter ?? {}).length)) {
        const oltIds = [...new Set(relevant.map(oltOf).filter((x): x is string => !!x))];
        const onuIds = [...new Set(relevant.filter((e) => e.subject.startsWith('onus/')).map((e) => e.subject.slice(5)))];
        if (oltIds.length) for (const r of (await sql<{ id: string; site_id: string | null; tags: string[] }>`SELECT id, site_id, tags FROM inv.olt WHERE id = ANY(${oltIds}::uuid[])`.execute(tx)).rows) c.olts.set(r.id, r);
        if (onuIds.length) for (const r of (await sql<{ id: string; tags: string[] }>`SELECT id, tags FROM inv.onu WHERE id = ANY(${onuIds}::uuid[])`.execute(tx)).rows) c.onus.set(r.id, r.tags);
      }
      const rows: { tenant_id: string; endpoint_id: string; event_id: string; event_type: string }[] = [];
      for (const e of relevant) for (const ep of eps) {
        if (ep.tenant_id === e.tenantid && typeMatches(ep.event_types, e.type) && filterMatches(ep.filter ?? {}, e, c)) rows.push({ tenant_id: ep.tenant_id, endpoint_id: ep.id, event_id: e.id, event_type: e.type });
      }
      if (!rows.length) return;
      await sql`INSERT INTO intg.webhook_delivery (tenant_id, endpoint_id, event_id, event_type, status, next_attempt_at)
        SELECT t, ep, ev, ty, 'pending', now() FROM unnest(${rows.map((r) => r.tenant_id)}::uuid[], ${rows.map((r) => r.endpoint_id)}::uuid[], ${rows.map((r) => r.event_id)}::uuid[], ${rows.map((r) => r.event_type)}::text[]) AS x(t, ep, ev, ty)`.execute(tx);
      wake();
    },
  };
}

// ---------------------------------------------------------------- worker
export interface DeliveryRow { id: string; created_at: Date; tenant_id: string; endpoint_id: string; event_id: string; event_type: string; status: string; attempts: number }

export function nextDelay(attempts: number): number {
  const base = BACKOFF_S[attempts - 1] ?? 3600;
  return Math.round(base * (0.8 + Math.random() * 0.4) * 1000);
}

/** One attempt of one delivery; updates the delivery and the endpoint. Returns the attempt result. */
/** `force` (test pings) delivers to a paused endpoint too. */
export async function attempt(db: Database, master: Keyring, installationId: string, version: string, d: DeliveryRow, force = false): Promise<AttemptResult | null> {
  const prep = await db.tenant(d.tenant_id, async (tx) => {
    const ep = (await sql<EndpointRow>`SELECT * FROM intg.webhook_endpoint WHERE id = ${d.endpoint_id}`.execute(tx)).rows[0];
    const ev = (await sql<OutboxRow>`SELECT * FROM intg.outbox_event WHERE event_id = ${d.event_id}`.execute(tx)).rows[0];
    if (!ep || ep.status === 'disabled_failing' || !ev) {
      await sql`UPDATE intg.webhook_delivery SET status = 'suppressed', next_attempt_at = NULL, completed_at = now(),
        last_error = ${!ep ? 'endpoint deleted' : !ev ? 'event no longer retained' : 'endpoint disabled'} WHERE id = ${d.id}`.execute(tx);
      return null;
    }
    if (ep.status === 'paused' && !force) {
      await sql`UPDATE intg.webhook_delivery SET next_attempt_at = now() + interval '1 minute' WHERE id = ${d.id}`.execute(tx);
      return null;
    }
    return { ep, ev: toCloudEvent(ev, installationId), secrets: await liveSecrets(tx, master, ep.id) };
  });
  if (!prep) return null;
  const body = JSON.stringify(prep.ev);
  const n = d.attempts + 1;
  const headers = { 'content-type': 'application/cloudevents+json', 'user-agent': `FiberCore-Webhooks/${version}`, 'fibercore-event-id': d.event_id, 'fibercore-delivery-id': d.id,
    'fibercore-delivery-attempt': String(n), 'fibercore-signature': signature(prep.secrets, body) };
  const r = await post(prep.ep, body, headers);
  const ok = r.status !== null && r.status >= 200 && r.status < 300;
  await db.tenant(d.tenant_id, async (tx) => {
    const errText = ok ? null : (r.error ?? `HTTP ${r.status}`);
    await sql`INSERT INTO intg.webhook_attempt (delivery_id, tenant_id, attempt, request_headers, response_status, response_headers, response_excerpt, latency_ms, error)
      VALUES (${d.id}, ${d.tenant_id}, ${n}, ${JSON.stringify(r.requestHeaders)}, ${r.status}, ${r.headers ? JSON.stringify(r.headers) : null}, ${r.excerpt}, ${r.latencyMs}, ${errText})`.execute(tx);
    if (ok) {
      await sql`UPDATE intg.webhook_delivery SET status = 'succeeded', attempts = ${n}, next_attempt_at = NULL, completed_at = now(), last_response_status = ${r.status}, last_error = NULL
        WHERE id = ${d.id}`.execute(tx);
      await sql`UPDATE intg.webhook_endpoint SET consecutive_failures = 0, last_success_at = now() WHERE id = ${d.endpoint_id}`.execute(tx);
      return;
    }
    const dead = Date.now() - new Date(d.created_at).getTime() + nextDelay(n) > GIVE_UP_MS || (r.status !== null && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 && n >= 3);
    await sql`UPDATE intg.webhook_delivery SET status = ${dead ? 'dead' : 'retrying'}, attempts = ${n}, last_response_status = ${r.status}, last_error = ${errText?.slice(0, 1000) ?? null},
      next_attempt_at = ${dead ? null : new Date(Date.now() + nextDelay(n))}, completed_at = ${dead ? new Date() : null} WHERE id = ${d.id}`.execute(tx);
    const ep = (await sql<{ consecutive_failures: number; status: string; failing_since: Date }>`UPDATE intg.webhook_endpoint SET consecutive_failures = consecutive_failures + 1, last_failure_at = now()
      WHERE id = ${d.endpoint_id} RETURNING consecutive_failures, status, coalesce(last_success_at, created_at) AS failing_since`.execute(tx)).rows[0];
    if (ep && ep.status === 'active' && ep.consecutive_failures >= 5 && Date.now() - new Date(ep.failing_since).getTime() > GIVE_UP_MS) {
      await sql`UPDATE intg.webhook_endpoint SET status = 'disabled_failing', disabled_at = now() WHERE id = ${d.endpoint_id}`.execute(tx);
      await emit(tx, { tenantId: d.tenant_id, type: 'webhook.disabled', subjectType: 'webhook', subjectId: d.endpoint_id, data: { webhook_id: d.endpoint_id, name: prep.ep.name, consecutive_failures: ep.consecutive_failures, last_error: errText } });
    }
  });
  return r;
}

/** Claims due deliveries (a 2-minute lease through next_attempt_at) and attempts them. */
export async function runDue(db: Database, master: Keyring, installationId: string, version: string, max = 20): Promise<number> {
  const due = await db.system(async (tx) => (await sql<DeliveryRow>`UPDATE intg.webhook_delivery d SET next_attempt_at = now() + interval '2 minutes'
    FROM (SELECT id, created_at FROM intg.webhook_delivery WHERE status IN ('pending', 'retrying') AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT ${max} FOR UPDATE SKIP LOCKED) x
    WHERE d.id = x.id AND d.created_at = x.created_at RETURNING d.*`.execute(tx)).rows);
  // Per endpoint in order; endpoints in parallel.
  const byEp = new Map<string, DeliveryRow[]>();
  for (const d of due.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))) byEp.set(d.endpoint_id, [...(byEp.get(d.endpoint_id) ?? []), d]);
  await Promise.all([...byEp.values()].map(async (list) => { for (const d of list) await attempt(db, master, installationId, version, d).catch(() => undefined); }));
  return due.length;
}
