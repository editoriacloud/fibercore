/**
 * Live updates (FC-P6-001 §9): one Socket.IO connection at /api/v1/realtime,
 * authenticated with the access token. Events never patch device state
 * optimistically (D41); they mark the matching queries stale, batched to at
 * most one refetch round per second. Hidden tabs disconnect and refetch on return.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { keysFor } from './realtime-keys.ts';
import { tokens } from './api.ts';

export interface CloudEvent { id: string; type: string; subject?: string; time: string; data?: Record<string, unknown> }
export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'paused' | 'offline';

const TOPICS = ['onu.*', 'olt.*', 'alarm.*', 'incident.*', 'job.*', 'configuration.*'];

interface LiveValue { status: LiveStatus; paused: boolean; setPaused: (p: boolean) => void; last: CloudEvent | null }
const Ctx = createContext<LiveValue>({ status: 'offline', paused: false, setPaused: () => {}, last: null });

export function RealtimeProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>('offline');
  const [paused, setPaused] = useState(false);
  const [last, setLast] = useState<CloudEvent | null>(null);
  const pending = useRef(new Set<string>());
  const sock = useRef<Socket | null>(null);

  useEffect(() => {
    if (!enabled || paused) { setStatus(paused ? 'paused' : 'offline'); return; }
    const s = io({ path: '/api/v1/realtime', transports: ['websocket', 'polling'], auth: (cb) => cb({ token: tokens.get() }), reconnectionDelayMax: 10_000 });
    sock.current = s;
    setStatus('connecting');
    s.on('connect', () => { s.emit('subscribe', { topics: TOPICS }); setStatus('live'); });
    s.on('disconnect', () => setStatus('reconnecting'));
    s.io.on('reconnect_attempt', () => setStatus('reconnecting'));
    s.on('cloudevent', (e: CloudEvent) => {
      if (e.type === 'fibercore.ping') return;
      for (const k of keysFor(e.type)) pending.current.add(JSON.stringify(k));
      setLast(e);
    });
    const flush = setInterval(() => {
      if (!pending.current.size) return;
      const keys = [...pending.current].map((k) => JSON.parse(k) as QueryKey);
      pending.current.clear();
      for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
    }, 1000);
    // A new access token: reconnect so the server sees it.
    const unsub = tokens.subscribe((t) => { if (t && s.connected) { s.disconnect(); s.connect(); } });
    const vis = () => {
      if (document.hidden) s.disconnect();
      else { s.connect(); void qc.invalidateQueries(); }
    };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(flush); unsub(); document.removeEventListener('visibilitychange', vis); s.close(); sock.current = null; };
  }, [enabled, paused, qc]);

  return <Ctx.Provider value={{ status, paused, setPaused, last }}>{children}</Ctx.Provider>;
}

export const useLive = () => useContext(Ctx);
