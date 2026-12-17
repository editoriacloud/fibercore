/**
 * FiberCore API client (FC-P10-001, D140). Types come from the OpenAPI document
 * (src/schema.ts, generated); the client is plain `fetch` with no runtime
 * dependencies, so it runs in Node 22+, browsers, Deno and Bun.
 *
 *   const fc = createClient({ baseUrl: 'https://noc.example.net', apiKey: process.env.FC_API_KEY });
 *   const onus = await fc.get('/onus', { query: { oper_state: 'los', limit: 50 } });
 *   for await (const o of fc.paginate('/onus', { query: { olt_id } })) console.log(o.serial_number);
 *   const job = await fc.post('/onus/{onu_id}/reboot', { path: { onu_id }, query: { wait: 30 } });
 */
import type { components, operations, paths } from './schema.ts';

export type { components, operations, paths };
export type Schemas = components['schemas'];

type Method = 'get' | 'put' | 'post' | 'patch' | 'delete';
type Op<P extends keyof paths, M extends Method> = paths[P][M] extends infer O ? (O extends { responses: unknown } ? O : never) : never;
/** Paths that have an operation for method M. */
export type PathsFor<M extends Method> = { [P in keyof paths]: Op<P, M> extends never ? never : P }[keyof paths];

type Params<O> = O extends { parameters: infer X } ? X : Record<string, never>;
type PathParams<O> = Params<O> extends { path: infer X } ? ([X] extends [never] ? never : X extends Record<string, unknown> ? X : never) : never;
type Query<O> = Params<O> extends { query?: infer X } ? ([X] extends [never] ? never : X) : never;
type RB<O> = O extends { requestBody?: infer R } ? R : undefined;
type Body<O> = [NonNullable<RB<O>>] extends [never] ? never : NonNullable<RB<O>> extends { content: { 'application/json': infer B } } ? B : never;
/** True when the operation's `requestBody` property is not optional. */
type BodyRequired<O> = O extends { requestBody: unknown } ? ({} extends Pick<O, 'requestBody'> ? false : true) : false;
type JsonOf<R> = R extends { content: { 'application/json': infer J } } ? J : R extends { content: { [k: string]: infer T } } ? T : undefined;
/** The body of the operation's success response (200, else 201, else 202, else nothing). */
export type Result<O> = O extends { responses: infer R }
  ? R extends { 200: infer X } ? JsonOf<X> : R extends { 201: infer X } ? JsonOf<X> : R extends { 202: infer X } ? JsonOf<X> : undefined
  : never;

export interface CallOptions {
  /** Extra request headers. */
  headers?: Record<string, string>;
  /** Optimistic concurrency: the ETag you read (PATCH/DELETE answer 412 if it changed). */
  ifMatch?: string;
  signal?: AbortSignal;
}
export type RequestOptions<O> = CallOptions
  & ([PathParams<O>] extends [never] ? { path?: undefined } : { path: PathParams<O> })
  & ([Query<O>] extends [never] ? { query?: undefined } : { query?: Query<O> })
  & ([Body<O>] extends [never] ? { body?: undefined } : BodyRequired<O> extends true ? { body: Body<O> } : { body?: Body<O> });
type Args<O> = [PathParams<O>] extends [never] ? ([Body<O>] extends [never] ? [opts?: RequestOptions<O>] : BodyRequired<O> extends true ? [opts: RequestOptions<O>] : [opts?: RequestOptions<O>]) : [opts: RequestOptions<O>];

/** An RFC 9457 problem answered by the server. */
export interface Problem { type?: string; title?: string; status?: number; detail?: string; code?: string; trace_id?: string; [k: string]: unknown }

export class FiberCoreError extends Error {
  readonly status: number;
  readonly problem: Problem;
  readonly method: string;
  readonly path: string;
  constructor(status: number, problem: Problem, method: string, path: string) {
    super(`${method} ${path}: ${status} ${problem.detail ?? problem.title ?? 'request failed'}`);
    this.name = 'FiberCoreError';
    this.status = status; this.problem = problem; this.method = method; this.path = path;
  }
  /** The problem code, e.g. `not_found`, `permission_denied`, `capability_unsupported`. */
  get code(): string | undefined { return typeof this.problem.code === 'string' ? this.problem.code : undefined; }
}

export interface ClientOptions {
  /** The FiberCore server, e.g. `https://noc.example.net` (the client adds `/api/v1`). */
  baseUrl: string;
  /** An API key (`fc_live_…`); sent as a bearer token. */
  apiKey?: string;
  /** Or an access token, or a function that returns a fresh one for each request. */
  token?: string | (() => string | Promise<string>);
  /** Retries after 429 (rate limited) and 503 (draining), honouring the server's wait. Only for GET, PUT and DELETE, which are safe to repeat. Default 2. */
  retries?: number;
  /** Longest wait between retries, in ms. Default 30 000. */
  maxRetryDelayMs?: number;
  fetch?: typeof fetch;
  /** Sent as `user-agent` where the runtime allows it. */
  userAgent?: string;
}

const SAFE_TO_REPEAT = new Set(['GET', 'PUT', 'DELETE']);
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason); }, { once: true });
});

/** `/onus/{onu_id}` with `{ onu_id: 'x' }` → `/onus/x`; a missing value is an error, never `undefined` in the URL. */
export function fillPath(path: string, values: Record<string, unknown> = {}): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = values[name];
    if (v === undefined || v === null || v === '') throw new TypeError(`missing path parameter ${name} for ${path}`);
    return encodeURIComponent(String(v));
  });
}

/** Query string: undefined values are left out, arrays are comma lists (`oper_state=los,offline`). */
export function queryString(q: Record<string, unknown> = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

function retryDelay(res: Response, problem: Problem, attempt: number, max: number): number {
  const header = Number(res.headers.get('retry-after'));
  const hint = Number.isFinite(header) && header > 0 ? header : Number(problem.retry_after);
  const ms = Number.isFinite(hint) && hint > 0 ? hint * 1000 : 500 * 2 ** attempt;
  return Math.min(ms, max);
}

export function createClient(options: ClientOptions) {
  const base = options.baseUrl.replace(/\/+$/, '') + '/api/v1';
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const retries = options.retries ?? 2;
  const maxDelay = options.maxRetryDelayMs ?? 30_000;

  async function auth(): Promise<string | undefined> {
    if (options.apiKey) return options.apiKey;
    if (typeof options.token === 'function') return options.token();
    return options.token;
  }

  /** Untyped request; the typed methods below are the usual entry points. */
  async function request<T = unknown>(method: string, path: string, opts: { path?: unknown; query?: unknown; body?: unknown } & CallOptions = {}): Promise<T> {
    const url = base + fillPath(path, opts.path as Record<string, unknown>) + queryString(opts.query as Record<string, unknown>);
    const headers: Record<string, string> = { accept: 'application/json, text/csv;q=0.5', ...opts.headers };
    const token = await auth();
    if (token) headers.authorization = `Bearer ${token}`;
    if (opts.ifMatch) headers['if-match'] = opts.ifMatch;
    if (options.userAgent) headers['user-agent'] = options.userAgent;
    const init: RequestInit = { method: method.toUpperCase(), headers, ...(opts.signal ? { signal: opts.signal } : {}) };
    if (opts.body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(url, init);
      if (res.ok) {
        if (res.status === 204 || res.status === 304) return undefined as T;
        const type = res.headers.get('content-type') ?? '';
        return (type.includes('json') ? await res.json() : await res.text()) as T;
      }
      const text = await res.text();
      let problem: Problem;
      try { problem = JSON.parse(text) as Problem; } catch { problem = { title: res.statusText, detail: text.slice(0, 500) }; }
      if ((res.status === 429 || res.status === 503) && attempt < retries && SAFE_TO_REPEAT.has(init.method!)) {
        await sleep(retryDelay(res, problem, attempt, maxDelay), opts.signal);
        continue;
      }
      throw new FiberCoreError(res.status, problem, init.method!, path);
    }
  }

  const call = <M extends Method>(m: M) => <P extends PathsFor<M>>(path: P, ...[opts]: Args<Op<P, M>>): Promise<Result<Op<P, M>>> =>
    request(m, path as string, (opts ?? {}) as Parameters<typeof request>[2]);

  const client = {
    get: call('get'), post: call('post'), put: call('put'), patch: call('patch'), delete: call('delete'),
    request,

    /**
     * Every item of a list, page by page (cursor pagination, P4 §6), e.g.
     * `for await (const onu of fc.paginate('/onus', { query: { olt_id } }))`.
     */
    async *paginate<P extends PathsFor<'get'>>(path: P, ...[opts]: Args<Op<P, 'get'>>): AsyncGenerator<Result<Op<P, 'get'>> extends { data?: (infer I)[] } ? I : never> {
      let cursor: string | null | undefined;
      const o = (opts ?? {}) as { query?: Record<string, unknown> } & Record<string, unknown>;
      do {
        const page = await request<{ data?: unknown[]; page?: { next_cursor?: string | null; has_more?: boolean } }>('get', path as string, { ...o, query: { ...o.query, ...(cursor ? { cursor } : {}) } });
        for (const item of page.data ?? []) yield item as never;
        cursor = page.page?.has_more ? page.page.next_cursor : null;
      } while (cursor);
    },

    /** Poll a job until it finishes (or `timeoutMs` passes), using the server's long-poll `?wait=`. */
    async waitForJob(jobId: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Schemas['Job']> {
      const until = Date.now() + (opts.timeoutMs ?? 300_000);
      for (;;) {
        const left = Math.ceil((until - Date.now()) / 1000);
        const wait = Math.max(0, Math.min(60, left));
        const job = await request<Schemas['Job']>('get', '/jobs/{job_id}', { path: { job_id: jobId }, query: { wait }, ...(opts.signal ? { signal: opts.signal } : {}) });
        if (['succeeded', 'succeeded_with_warnings', 'failed', 'rolled_back', 'cancelled'].includes(String(job.status))) return job;
        if (left <= 0) throw new FiberCoreError(408, { title: 'Timed out', detail: `Job ${jobId} is still ${String(job.status)}.`, code: 'timeout' }, 'GET', '/jobs/{job_id}');
      }
    },
  };
  return client;
}

export type FiberCoreClient = ReturnType<typeof createClient>;
