/**
 * Realtime gateway (P4 §10, D27). Socket.IO at /api/v1/realtime; long-polling
 * fallback for proxies without WebSocket (D46). Each socket must be
 * authorized to a tenant before it receives anything but `fibercore.ping`:
 * the IAM module supplies `authorize`; without it nothing is delivered
 * (fail-closed). Clients choose what they receive with
 *   socket.emit('subscribe', { topics: ['onu.*', 'job.succeeded', 'jobs/<id>'] })
 * A topic with "/" matches the event subject, otherwise the type ("*" suffix allowed).
 */
import { randomBytes } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { Server as SocketServer, type Socket } from 'socket.io';
import type { CloudEvent } from './outbox.ts';

export interface RealtimePrincipal { readonly tenantId: string; readonly canSee?: (e: CloudEvent) => boolean }
export type RealtimeAuthorize = (handshake: { headers: Record<string, string | string[] | undefined>; auth: Record<string, unknown> }) => Promise<RealtimePrincipal | null>;

const MAX_TOPICS = 50;
export const REALTIME_PATH = '/api/v1/realtime';

export function topicMatches(topic: string, e: CloudEvent): boolean {
  if (topic.includes('/')) return e.subject === topic;
  if (topic === '*') return true;
  if (topic.endsWith('.*')) return e.type.startsWith(topic.slice(0, -1));
  return e.type === topic;
}

export class RealtimeGateway {
  readonly io: SocketServer;
  delivered = 0;
  private readonly authorizers: RealtimeAuthorize[] = [];

  /**
   * `idPrefix`: in a cluster, session ids start with the process number, so
   * a long-polling request can be passed to the process holding its session
   * (FC-P10-008).
   */
  constructor(server: HttpServer, opts: { idPrefix?: string } = {}) {
    this.io = new SocketServer(server, { path: REALTIME_PATH, serveClient: false, transports: ['polling', 'websocket'], maxHttpBufferSize: 64 * 1024 });
    if (opts.idPrefix) {
      const prefix = opts.idPrefix;
      (this.io.engine as unknown as { generateId: () => string }).generateId = () => prefix + randomBytes(15).toString('base64url');
    }
    // Authorize during the handshake, before 'connection' fires, so no client
    // message can arrive before its principal is known.
    this.io.use((s, next) => {
      const run = async () => {
        for (const a of this.authorizers) {
          try { const p = await a({ headers: s.handshake.headers, auth: s.handshake.auth ?? {} }); if (p) return p; } catch { /* try the next */ }
        }
        return null;
      };
      void run().then((p) => { s.data.principal = p; s.data.topics = []; next(); });
    });
    this.io.on('connection', (s) => this.onConnect(s));
  }

  /** Installed by the IAM module (and the test module). */
  addAuthorizer(fn: RealtimeAuthorize) { this.authorizers.push(fn); }

  get clients() { return this.io.engine.clientsCount; }

  private onConnect(s: Socket) {
    const principal = s.data.principal as RealtimePrincipal | null;
    if (principal) void s.join(`tenant:${principal.tenantId}`);
    s.on('subscribe', (msg: { topics?: unknown }, ack?: (r: object) => void) => {
      if (!principal) { ack?.({ ok: false, code: 'unauthenticated' }); return; }
      const topics = Array.isArray(msg?.topics) ? msg.topics.filter((t): t is string => typeof t === 'string' && t.length <= 200).slice(0, MAX_TOPICS) : [];
      s.data.topics = topics;
      ack?.({ ok: true, topics });
    });
    // Unauthorized sockets stay connected (the UI shows "not signed in") and receive only this ping.
    s.emit('cloudevent', { specversion: '1.0', type: 'fibercore.ping', source: '/fibercore', id: randomBytes(8).toString('hex'), time: new Date().toISOString(), datacontenttype: 'application/json', data: { authorized: !!principal } });
  }

  /** Fan out committed events to the sockets of each event's tenant. */
  publish(events: readonly CloudEvent[]) {
    for (const e of events) {
      const room = this.io.sockets.adapter.rooms.get(`tenant:${e.tenantid}`);
      if (!room) continue;
      for (const id of room) {
        const s = this.io.sockets.sockets.get(id);
        if (!s) continue;
        const p = s.data.principal as RealtimePrincipal | undefined;
        if (!p || p.tenantId !== e.tenantid || (p.canSee && !p.canSee(e))) continue;
        if (!(s.data.topics as string[]).some((t) => topicMatches(t, e))) continue;
        s.emit('cloudevent', e);
        this.delivered++;
      }
    }
  }

  close() { this.io.close(); }
}
