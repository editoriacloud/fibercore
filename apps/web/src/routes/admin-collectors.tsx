/**
 * Remote collectors (FC-P8-008, FC-P10-009): agents inside the ISP network
 * that forward traps and reach OLTs the core cannot. The token is shown once;
 * the key the collector enrolls with it is shown as a fingerprint (FC-P10-012).
 */
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useCollectors } from '../lib/collectors.ts';
import { useSession } from '../lib/session.tsx';
import { ago } from '../lib/format.ts';
import type { Collector } from '../lib/types.ts';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Loading, PageHead, toast } from '../components/ui.tsx';
import { OneTimeSecret } from '../components/admin.tsx';

const STATUS: Record<Collector['status'], { level: 'good' | 'warning' | 'neutral' | 'critical'; label: string }> = {
  connected: { level: 'good', label: 'Connected' }, disconnected: { level: 'critical', label: 'Disconnected' },
  pending_enrollment: { level: 'warning', label: 'Not yet connected' }, revoked: { level: 'neutral', label: 'Revoked' },
};

export function AdminCollectors() {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const list = useCollectors();
  const [creating, setCreating] = useState(false);
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [rotate, setRotate] = useState<Collector | null>(null);
  const [del, setDel] = useState<Collector | null>(null);
  const manage = canAny('collector:manage');
  return (
    <>
      <PageHead title="Collectors" sub="Agents inside your network that forward SNMP traps and reach OLTs the server cannot" />
      <Card title="Collectors" body={false} tools={manage && <Button kind="primary" size="sm" onClick={() => setCreating(true)}>New collector</Button>}>
        {list.isPending ? <Loading /> : list.isError ? <ErrorBox error={list.error} retry={() => void list.refetch()} /> : !list.data.data.length ? (
          <Empty>No collectors. Run one next to OLTs on a private network (FC_ROLE=collector), then pick it on those OLTs.</Empty>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Collectors table">
            <table className="t">
              <thead><tr><th>Name</th><th>Status</th><th>Key</th><th>Can</th><th>Host</th><th>Version</th><th>Last heard from</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{list.data.data.map((c) => {
                const st = STATUS[c.status] ?? STATUS.disconnected;
                const can = [c.capabilities?.traps && 'traps', c.capabilities?.polling && 'polling'].filter(Boolean).join(', ');
                return (
                  <tr key={c.id}>
                    <td>{c.name}</td>
                    <td><Badge level={st.level} label={st.label} plain /></td>
                    <td>
                      {c.key_fingerprint ? <code className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }} title={c.enrolled_at ? `Enrolled ${new Date(c.enrolled_at).toLocaleString()}` : undefined}>{c.key_fingerprint}</code>
                        : <span className="muted">{c.status === 'revoked' ? '—' : 'Not enrolled yet'}</span>}
                      {c.key_rejected_at && c.status !== 'revoked' && (
                        <div style={{ marginTop: 4 }}><Badge level="warning" label="Another key refused" plain />
                          <div className="muted" style={{ fontSize: 12 }}>{ago(c.key_rejected_at)}: <code className="mono" style={{ overflowWrap: 'anywhere' }}>{c.key_rejected_fingerprint}</code>. Someone may hold this collector's token; issue a new one.</div></div>)}
                    </td>
                    <td>{can || <span className="muted">—</span>}{c.status !== 'revoked' && c.capabilities?.traps && !c.capabilities?.polling && <div className="muted" style={{ fontSize: 12 }}>Upgrade it to poll OLTs</div>}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{[c.hostname, c.last_ip].filter(Boolean).join(' · ') || <span className="muted">—</span>}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{c.software_version ?? <span className="muted">—</span>}</td>
                    <td>{c.last_seen_at ? ago(c.last_seen_at) : <span className="muted">never</span>}</td>
                    <td className="r">{manage && <span className="btn-row" style={{ justifyContent: 'flex-end' }}>
                      <Button size="sm" kind="ghost" onClick={() => setRotate(c)} aria-label={c.status === 'revoked' ? `Enable ${c.name}` : `New token for ${c.name}`}>{c.status === 'revoked' ? 'Enable' : 'New token'}</Button>
                      {c.status !== 'revoked' && <Button size="sm" kind="ghost" onClick={() => setDel(c)} aria-label={`Revoke ${c.name}`}>Revoke</Button>}
                    </span>}</td>
                  </tr>);
              })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {creating && <NewCollector onClose={() => setCreating(false)} onCreated={(name, t) => { setCreating(false); setToken({ name, token: t }); }} />}
      {token && (
        <Drawer open title={`Collector ${token.name}`} onClose={() => setToken(null)} footer={<Button kind="primary" onClick={() => setToken(null)}>Done</Button>}>
          <OneTimeSecret label="Collector token" value={token.token}>
            <p className="muted" style={{ marginBottom: 0 }}>Start the collector with <code className="mono">FC_ROLE=collector</code>, <code className="mono">FC_COLLECTOR_CORE_URL</code> set to this server’s address and <code className="mono">FC_COLLECTOR_TOKEN</code> set to this token. It connects out to the server; nothing needs to reach it. On its first connection it enrolls its key: check that the fingerprint shown here matches the one in the collector’s log.</p>
          </OneTimeSecret>
        </Drawer>
      )}
      <Confirm open={!!rotate} title={`New token for ${rotate?.name ?? ''}?`} action="Issue token"
        body="The current token stops working at once, and the collector's enrolled key is forgotten: the next collector to start with the new token enrolls its own key. Use this when a token may have leaked or the collector moved to a new machine." onClose={() => setRotate(null)}
        onConfirm={async () => { const r = await api.post<{ token: string }>(`/collectors/${rotate!.id}/rotate-token`); setToken({ name: rotate!.name, token: r.token }); void qc.invalidateQueries({ queryKey: ['collectors'] }); }} />
      <Confirm open={!!del} title={`Revoke ${del?.name ?? ''}?`} action="Revoke" danger typeToConfirm={del?.name}
        body="The collector stops at once: its traps are refused and OLTs reached through it cannot be polled until you give them another collector, or none." onClose={() => setDel(null)}
        onConfirm={async () => { await api.del(`/collectors/${del!.id}`); void qc.invalidateQueries({ queryKey: ['collectors'] }); toast('good', 'Collector revoked.'); }} />
    </>
  );
}

function NewCollector({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, token: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const c = await api.post<{ token: string }>('/collectors', { name: name.trim() });
      void qc.invalidateQueries({ queryKey: ['collectors'] });
      onCreated(name.trim(), c.token);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Drawer open title="New collector" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="collector-form" busy={busy}>Create collector</Button></>}>
      <form id="collector-form" onSubmit={submit}>
        <div className="field"><label htmlFor="c-name">Name</label><span className="hint" id="c-name-h">Where it runs, e.g. "Harbour POP". You pick it by this name on OLTs.</span>
          <input id="c-name" className="input" required maxLength={100} aria-describedby="c-name-h" value={name} onChange={(e) => setName(e.target.value)} /></div>
        {err != null && <ErrorBox error={err} />}
      </form>
    </Drawer>
  );
}
