/**
 * Several API processes on one port (FC_API_PROCESSES, FC-P10-008).
 *
 * One Node.js process runs JavaScript on one core, and at about 700 mixed
 * reads a second that core is the limit (FC-P10-007). With
 * FC_API_PROCESSES=N (or `auto`, one per core) the process started by
 * `node server.js` becomes a small supervisor:
 *
 *   - it applies migrations once, then forks N children with FC_ROLE=api that
 *     share the listening port (node:cluster hands each new connection to the
 *     next child), and one child with the remaining roles (worker, poller,
 *     scheduler), which does not listen;
 *   - it restarts a child that dies, stops all of them on SIGTERM, and exits
 *     78 if a child does (a configuration error must not become a restart loop);
 *   - it holds the login rate limits, so N processes do not allow N times the
 *     configured rate;
 *   - it answers /metrics for the whole set: each child's figures with a
 *     `process` label.
 *
 * Socket.IO long-polling needs every request of a session to reach the
 * process that holds the session, but a reverse proxy may send them over any
 * connection, so per-connection balancing cannot promise that. Each API child
 * therefore starts its session ids with its own number and also listens on a
 * loopback port of its own; a long-polling request or WebSocket upgrade for a
 * session of another child is passed to that child's loopback port. Only those
 * requests take the extra hop; WebSocket traffic after the upgrade and every
 * other request are served where they land.
 */
import cluster, { type Worker } from 'node:cluster';
import http, { type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import net, { type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { RateLimiter, useSharedLimits } from './ratelimit.ts';

type Msg =
  | { fc: 'rl'; id: number; name: string; limit: number; windowMs: number; key: string }
  | { fc: 'rl-r'; id: number; wait: number | null }
  | { fc: 'metrics'; id: number }
  | { fc: 'metrics-r'; id: number; text: string }
  | { fc: 'collect'; id: number }
  | { fc: 'collect-r'; id: number; lines: string[] }
  | { fc: 'port'; index: number; port: number }
  | { fc: 'ports'; ports: Record<number, number> };

const isMsg = (m: unknown): m is Msg => typeof m === 'object' && m !== null && typeof (m as { fc?: unknown }).fc === 'string';
const SPEC_ENV = 'FC_CLUSTER_CHILD';

/** What this process is in a cluster: `api:<n>`, `jobs`, or null when not clustered. */
export function childSpec(): { kind: 'api'; index: number } | { kind: 'jobs' } | null {
  const v = cluster.isWorker ? process.env[SPEC_ENV] : undefined;
  if (!v) return null;
  if (v === 'jobs') return { kind: 'jobs' };
  const m = /^api:(\d+)$/.exec(v);
  return m ? { kind: 'api', index: Number(m[1]) } : null;
}

// ------------------------------------------------------------------ metrics

/**
 * Merge Prometheus text from several processes: one TYPE line per metric,
 * then every process's samples with a `process` label added.
 */
export function mergeMetrics(parts: readonly { process: string; lines: readonly string[] }[]): string {
  const types = new Map<string, string>();
  const samples = new Map<string, string[]>();
  const add = (name: string, line: string) => { const s = samples.get(name); if (s) s.push(line); else samples.set(name, [line]); };
  for (const p of parts) {
    for (const line of p.lines) {
      const t = /^# TYPE (\S+) (\S+)$/.exec(line);
      if (t) { if (!types.has(t[1]!)) types.set(t[1]!, t[2]!); if (!samples.has(t[1]!)) samples.set(t[1]!, []); continue; }
      const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})? (\S+)$/.exec(line);
      if (!m) continue;
      const labels = m[3] ? `process="${p.process}",${m[3]}` : `process="${p.process}"`;
      add(m[1]!, `${m[1]}{${labels}} ${m[4]}`);
    }
  }
  const out: string[] = [];
  for (const [name, lines] of samples) {
    const t = types.get(name);
    if (t) out.push(`# TYPE ${name} ${t}`);
    out.push(...lines);
  }
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------------ primary

/** Database connections each API process may hold when N share DATABASE_POOL_MAX. */
export const apiPoolSize = (poolMax: number, processes: number) => Math.max(4, Math.ceil(poolMax / processes));

export interface PrimaryOptions {
  readonly apiProcesses: number;
  /** DATABASE_POOL_MAX: the API processes share it, the process with the other roles keeps it. */
  readonly poolMax: number;
  /** Roles for the child that does not listen (empty: no such child). */
  readonly otherRoles: readonly string[];
  readonly shutdownTimeoutMs: number;
  readonly log: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

/** Run the supervisor. Never returns; exits when its children are stopped. */
export function runPrimary(o: PrimaryOptions): void {
  // Each process has its own pool. The API processes split DATABASE_POOL_MAX (at least 4 each), so N of
  // them use about the connections one did; the jobs process keeps it for its concurrent jobs.
  const apiPool = String(apiPoolSize(o.poolMax, o.apiProcesses));
  const specs = [
    ...Array.from({ length: o.apiProcesses }, (_, i) => ({ spec: `api:${i}`, role: 'api', pool: apiPool })),
    ...(o.otherRoles.length ? [{ spec: 'jobs', role: o.otherRoles.join(','), pool: String(o.poolMax) }] : []),
  ];
  const children = new Map<string, Worker>();
  const ports: Record<number, number> = {};
  const limits = new Map<string, RateLimiter>();
  const crashes = new Map<string, number[]>();
  const pending = new Map<number, { lines: { process: string; lines: string[] }[]; want: number; done: () => void }>();
  let seq = 0;
  let restarts = 0;
  let stopping = false;
  let exitCode = 0;
  const started = Date.now();

  const send = (w: Worker, m: Msg) => { if (w.isConnected()) w.send(m); };
  const broadcastPorts = () => { for (const [s, w] of children) if (s.startsWith('api:')) send(w, { fc: 'ports', ports }); };

  const fork = (spec: string, role: string, pool: string) => {
    const w = cluster.fork({ [SPEC_ENV]: spec, FC_ROLE: role, FC_MIGRATE_ON_START: 'false', FC_API_PROCESSES: '1', DATABASE_POOL_MAX: pool });
    children.set(spec, w);
    w.on('message', (m: unknown) => { if (isMsg(m)) onMessage(w, spec, m); });
    // A message to a child that is exiting can fail (EPIPE) after isConnected() said yes; that must never stop the supervisor.
    w.on('error', (e) => o.log.warn({ child: spec, err: e.message }, 'message to a child process failed'));
    w.on('exit', (code, signal) => {
      if (children.get(spec) === w) children.delete(spec);
      if (stopping) { if (!children.size) process.exit(exitCode); return; }
      // The others route long-polling sessions by port: tell them this one is gone (not while all are stopping).
      if (spec.startsWith('api:')) { delete ports[Number(spec.slice(4))]; broadcastPorts(); }
      if (code === 78) { o.log.warn({ child: spec }, 'a child process found a configuration error; stopping'); void stop('child-config-error', 78); return; }
      // Restart at once, then back off if it keeps dying (up to 30 s).
      const now = Date.now();
      const recent = (crashes.get(spec) ?? []).filter((t) => now - t < 60_000);
      recent.push(now); crashes.set(spec, recent);
      const delay = Math.min(30_000, recent.length <= 1 ? 0 : 1000 * 2 ** (recent.length - 2));
      restarts++;
      o.log.warn({ child: spec, code, signal, restart_in_ms: delay }, 'child process exited; restarting');
      setTimeout(() => { if (!stopping) fork(spec, role, pool); }, delay).unref();
    });
  };

  const onMessage = (w: Worker, spec: string, m: Msg) => {
    switch (m.fc) {
      case 'rl': {
        const k = `${m.name}:${m.limit}:${m.windowMs}`;
        let rl = limits.get(k);
        if (!rl) { rl = new RateLimiter(m.limit, m.windowMs); limits.set(k, rl); }
        send(w, { fc: 'rl-r', id: m.id, wait: rl.hit(m.key) });
        return;
      }
      case 'port': ports[m.index] = m.port; broadcastPorts(); return;
      case 'metrics': {
        const id = ++seq;
        const live = [...children.entries()].filter(([, c]) => c.isConnected());
        const own = [
          '# TYPE fc_cluster_processes gauge', `fc_cluster_processes ${children.size}`,
          '# TYPE fc_cluster_restarts_total counter', `fc_cluster_restarts_total ${restarts}`,
          '# TYPE fc_cluster_uptime_seconds gauge', `fc_cluster_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`,
          '# TYPE process_resident_memory_bytes gauge', `process_resident_memory_bytes ${process.memoryUsage().rss}`,
        ];
        const finish = () => {
          const p = pending.get(id); if (!p) return;
          pending.delete(id);
          send(w, { fc: 'metrics-r', id: m.id, text: mergeMetrics([{ process: 'supervisor', lines: own }, ...p.lines.sort((a, b) => a.process.localeCompare(b.process))]) });
        };
        pending.set(id, { lines: [], want: live.length, done: finish });
        for (const [, c] of live) send(c, { fc: 'collect', id });
        setTimeout(finish, 2000).unref(); // a child that does not answer is left out
        if (!live.length) finish();
        return;
      }
      case 'collect-r': {
        const p = pending.get(m.id); if (!p) return;
        p.lines.push({ process: spec, lines: m.lines });
        if (p.lines.length >= p.want) p.done();
        return;
      }
      default:
    }
  };

  const stop = async (signal: string, code = 0) => {
    if (stopping) return;
    stopping = true;
    exitCode = code;
    o.log.info({ signal, children: children.size }, 'stopping child processes');
    for (const w of children.values()) w.process.kill('SIGTERM');
    setTimeout(() => {
      for (const w of children.values()) w.process.kill('SIGKILL');
      process.exit(code || 1);
    }, o.shutdownTimeoutMs + 2000).unref();
    if (!children.size) process.exit(code);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));

  for (const s of specs) fork(s.spec, s.role, s.pool);
  o.log.info({ api_processes: o.apiProcesses, api_pool_max: Number(apiPool), jobs_pool_max: o.poolMax, other_roles: o.otherRoles, pid: process.pid }, 'supervisor started');
}

// ------------------------------------------------------------------ child

/** The child's side: requests to the supervisor, and long-polling routing for API children. */
export class ClusterChild {
  readonly spec: NonNullable<ReturnType<typeof childSpec>>;
  private seq = 0;
  private readonly waiting = new Map<number, (m: Msg) => void>();
  private collect: () => string[] = () => [];
  private ports: Record<number, number> = {};

  constructor(spec: NonNullable<ReturnType<typeof childSpec>>) {
    this.spec = spec;
    process.on('message', (m: unknown) => {
      if (!isMsg(m)) return;
      if (m.fc === 'collect') { process.send?.({ fc: 'collect-r', id: m.id, lines: this.collect() } satisfies Msg); return; }
      if (m.fc === 'ports') { this.ports = m.ports; return; }
      if ('id' in m) { const r = this.waiting.get(m.id); if (r) { this.waiting.delete(m.id); r(m); } }
    });
    // Rate limits live in the supervisor; if it does not answer, the process counts on its own.
    useSharedLimits(async (name, limit, windowMs, key) => {
      const r = await this.request({ fc: 'rl', id: 0, name, limit, windowMs, key }, 1000);
      return (r as { wait: number | null }).wait;
    });
  }

  get index(): number | null { return this.spec.kind === 'api' ? this.spec.index : null; }

  private request(m: Msg & { id: number }, timeoutMs: number): Promise<Msg> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiting.delete(id); reject(new Error('supervisor did not answer')); }, timeoutMs);
      this.waiting.set(id, (r) => { clearTimeout(t); resolve(r); });
      process.send?.({ ...m, id });
    });
  }

  /** This process's metric lines, for the supervisor's /metrics. */
  setMetrics(fn: () => string[]) { this.collect = fn; }

  /** /metrics of every process in the set. */
  async metrics(): Promise<string> {
    return ((await this.request({ fc: 'metrics', id: 0 }, 5000)) as { text: string }).text;
  }

  /**
   * Route Socket.IO requests to the child that holds the session. Call after
   * the Socket.IO server is attached to `server`; `setIdPrefix` must make the
   * session ids start with `<index>.`.
   */
  async routeRealtime(server: Server, path: string): Promise<void> {
    const me = this.index;
    if (me === null) return;
    const owner = (url: string | undefined): number | null => {
      if (!url || !url.startsWith(path)) return null;
      const sid = new URL(url, 'http://x').searchParams.get('sid');
      const m = sid ? /^(\d+)\./.exec(sid) : null;
      const n = m ? Number(m[1]) : null;
      return n !== null && n !== me && this.ports[n] ? n : null;
    };
    const reqs = server.listeners('request') as ((req: IncomingMessage, res: ServerResponse) => void)[];
    const ups = server.listeners('upgrade') as ((req: IncomingMessage, s: Duplex, head: Buffer) => void)[];
    server.removeAllListeners('request'); server.removeAllListeners('upgrade');
    const local = {
      request: (req: IncomingMessage, res: ServerResponse) => { for (const l of reqs) l.call(server, req, res); },
      upgrade: (req: IncomingMessage, s: Duplex, head: Buffer) => { for (const l of ups) l.call(server, req, s, head); },
    };
    server.on('request', (req: IncomingMessage, res: ServerResponse) => {
      const n = owner(req.url);
      if (n === null) { local.request(req, res); return; }
      const up = http.request({ host: '127.0.0.1', port: this.ports[n], method: req.method, path: req.url, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res);
      });
      up.on('error', () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
      req.pipe(up);
    });
    server.on('upgrade', (req: IncomingMessage, s: Duplex, head: Buffer) => {
      const n = owner(req.url);
      if (n === null) { local.upgrade(req, s, head); return; }
      const up = net.connect(this.ports[n]!, '127.0.0.1', () => {
        let h = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
        for (let i = 0; i < req.rawHeaders.length; i += 2) h += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
        up.write(h + '\r\n');
        if (head.length) up.write(head);
        s.pipe(up).pipe(s);
      });
      const end = () => { s.destroy(); up.destroy(); };
      up.on('error', end); s.on('error', end);
    });
    // The loopback port other children pass this child's sessions to. Not shared with the cluster.
    const inner = http.createServer(local.request);
    inner.on('upgrade', (req: IncomingMessage, s: Socket, head: Buffer) => local.upgrade(req, s, head));
    await new Promise<void>((resolve) => inner.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve));
    process.send?.({ fc: 'port', index: me, port: (inner.address() as net.AddressInfo).port } satisfies Msg);
    server.on('close', () => inner.close());
  }
}
