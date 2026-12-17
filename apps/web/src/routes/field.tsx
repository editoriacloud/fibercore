/**
 * Field view (FC-P9-004 §4, D134): the technician's phone screen. Find an ONU
 * by serial, customer reference or a scanned label; see its state and a large
 * live Rx readout; take a fresh reading after cleaning or re-splicing; check
 * the documented fibre path; save the ONU's location from the phone; reboot.
 * The app can be installed from the browser (manifest + service worker).
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, describeError, type Page } from '../lib/api.ts';
import { ago, dbm, num, onuState, signalLevel, SIGNAL } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { useSession } from '../lib/session.tsx';
import type { Job, Onu } from '../lib/types.ts';
import { Badge, Button, Confirm, Empty, ErrorBox, Loading, toast } from '../components/ui.tsx';
import { FibrePath } from '../components/odn.tsx';

const route = getRouteApi('/field');
export interface FieldSearch { q?: string; onu?: string }
type OnuGeo = Onu & { lat?: number | null; lng?: number | null };

export function Field() {
  const s = route.useSearch();
  const nav = useNavigate();
  const [text, setText] = useState(s.q ?? '');
  const [scan, setScan] = useState(false);
  useEffect(() => {
    const h = setTimeout(() => { const q = text.trim(); if ((q.length >= 2 ? q : undefined) !== s.q) void nav({ to: '/field', search: { ...s, q: q.length >= 2 ? q : undefined }, replace: true }); }, 300);
    return () => clearTimeout(h);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const hits = useQuery({ queryKey: ['onus', 'field', s.q], enabled: !!s.q && !s.onu, queryFn: ({ signal }) => api.get<Page<Onu>>('/onus', { q: s.q!, limit: 20 }, signal) });
  const canScan = typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices;

  if (s.onu) return <FieldOnu id={s.onu} back={() => void nav({ to: '/field', search: { q: s.q } })} />;
  return (
    <div className="field-view">
      <h1 className="field-title">{t('Field')}</h1>
      <form role="search" className="field-search" onSubmit={(e) => { e.preventDefault(); const one = hits.data?.data.length === 1 ? hits.data.data[0] : undefined; if (one) void nav({ to: '/field', search: { q: s.q, onu: one.id } }); }}>
        <label htmlFor="field-q" className="sr-only">{t('Serial number or customer reference')}</label>
        <input id="field-q" className="input big" type="search" inputMode="search" autoComplete="off" autoCapitalize="characters" spellCheck={false}
          placeholder={t('Serial number or customer reference')} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        {canScan && <Button onClick={() => setScan(true)}>{t('Scan label')}</Button>}
      </form>
      {scan && <Scanner onCode={(c) => { setScan(false); setText(c); }} onClose={() => setScan(false)} />}
      {!s.q ? <p className="muted">{t('Type at least 2 characters of the serial number, customer reference or description.')}</p>
        : hits.isPending ? <Loading /> : hits.isError ? <ErrorBox error={hits.error} retry={() => void hits.refetch()} />
        : !hits.data.data.length ? <Empty>{t('No ONU matches “{q}”.', { q: s.q })}</Empty> : (
          <ul className="field-hits" aria-label={t('Results')}>
            {hits.data.data.map((o) => {
              const st = onuState(o.admin_state !== 'enabled' ? 'disabled' : o.oper_state);
              const sig = SIGNAL[signalLevel(o.latest?.onu_rx_dbm, o.latest?.signal_level)]!;
              return (
                <li key={o.id}>
                  <Link to="/field" search={{ q: s.q, onu: o.id }}>
                    <span className="hit-name">{o.external_ref ?? o.description ?? o.serial_number}</span>
                    <span className="mono muted">{o.serial_number}</span>
                    <span className="hit-st"><Badge level={st.level} label={st.label} /> <Badge level={sig.level} label={o.latest?.onu_rx_dbm != null ? dbm(o.latest.onu_rx_dbm) : sig.label} plain /></span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}

function FieldOnu({ id, back }: { id: string; back: () => void }) {
  const { canAny } = useSession();
  const qc = useQueryClient();
  const onu = useQuery({ queryKey: ['onu', id], queryFn: ({ signal }) => api.get<OnuGeo>(`/onus/${id}`, undefined, signal), refetchInterval: 15_000 });
  const [reading, setReading] = useState(false);
  const [before, setBefore] = useState<number | null | undefined>(undefined);
  const [reboot, setReboot] = useState(false);
  const [locating, setLocating] = useState(false);

  if (onu.isPending) return <Loading />;
  if (onu.isError) return <div className="field-view"><button type="button" className="btn ghost" onClick={back}>‹ {t('Back')}</button><ErrorBox error={onu.error} retry={() => void onu.refetch()} /></div>;
  const o = onu.data;
  const st = onuState(o.admin_state !== 'enabled' ? 'disabled' : o.oper_state);
  const rx = o.latest?.onu_rx_dbm;
  const sig = SIGNAL[signalLevel(rx, o.latest?.signal_level)]!;
  const name = o.external_ref ?? o.description ?? o.serial_number ?? 'ONU';
  const delta = before !== undefined && before != null && rx != null ? Math.round((rx - before) * 10) / 10 : null;

  const readNow = async () => {
    setReading(true);
    setBefore(rx);
    try {
      const j = await api.post<Job>(`/onus/${o.id}/read-optical`, null, { wait: 30 });
      if (j.status !== 'succeeded') toast('warning', j.error?.detail ?? t('The reading has not finished yet; it will appear here.'));
      await qc.invalidateQueries({ queryKey: ['onu', o.id] });
    } catch (e) { toast('critical', describeError(e).detail || describeError(e).title); } finally { setReading(false); }
  };
  const saveLocation = () => {
    if (!navigator.geolocation) { toast('warning', t('This browser cannot share its location.')); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(async (pos) => {
      try {
        const saved = await api.patch<OnuGeo>(`/onus/${o.id}`, { lat: Math.round(pos.coords.latitude * 1e6) / 1e6, lng: Math.round(pos.coords.longitude * 1e6) / 1e6 }, o.version);
        qc.setQueryData(['onu', o.id], saved);
        toast('good', t('Location saved (accurate to about {m} m).', { m: Math.round(pos.coords.accuracy) }));
      } catch (e) { toast('critical', describeError(e).detail || describeError(e).title); } finally { setLocating(false); }
    }, (err) => { setLocating(false); toast('warning', err.code === err.PERMISSION_DENIED ? t('Location permission was refused.') : t('Could not get a location fix.')); }, { enableHighAccuracy: true, timeout: 20_000 });
  };

  return (
    <div className="field-view">
      <button type="button" className="btn ghost" onClick={back}>‹ {t('Back')}</button>
      <h1 className="field-title">{name}</h1>
      <p className="muted field-sub"><span className="mono">{o.serial_number}</span> · {o.olt_name} {o.pon_port_name}:{o.onu_index}{o.address ? ` · ${o.address}` : ''}</p>
      <div className="field-state"><Badge level={st.level} label={st.label} />{o.oper_state_changed_at && <span className="muted">{t('since {when}', { when: ago(o.oper_state_changed_at) })}</span>}</div>

      <section className={`rx-big ${sig.level}`} aria-label={t('Received power')}>
        <div className="rx-label">{t('ONU Rx')}</div>
        <div className="rx-value num" aria-live="polite"><span dir="ltr">{num(rx, 1)}<small> dBm</small></span></div>
        <div className="rx-meta"><Badge level={sig.level} label={sig.label} plain />
          {delta != null && delta !== 0 && <span className={delta > 0 ? 'better' : 'worse'}>{delta > 0 ? t('{db} dB better', { db: delta.toFixed(1) }) : t('{db} dB worse', { db: Math.abs(delta).toFixed(1) })}</span>}</div>
        <div className="rx-meta muted">{t('OLT Rx')} {dbm(o.latest?.olt_rx_dbm)}{o.latest?.distance_m != null ? ` · ${num(o.latest.distance_m)} m` : ''}{o.latest?.measured_at ? ` · ${t('measured {when}', { when: ago(o.latest.measured_at) })}` : ''}</div>
        <Button kind="primary" busy={reading} onClick={() => void readNow()}>{reading ? t('Reading…') : t('Read again now')}</Button>
      </section>

      <div className="field-actions">
        {canAny('onu:update') && <Button busy={locating} onClick={saveLocation}>{t('Save my location for this ONU')}</Button>}
        {o.lat != null && o.lng != null && <a className="btn" href={`https://www.openstreetmap.org/directions?to=${o.lat}%2C${o.lng}`} target="_blank" rel="noreferrer noopener">{t('Directions')}</a>}
        {canAny('onu:reboot') && o.provisioning_status === 'provisioned' && <Button onClick={() => setReboot(true)}>{t('Reboot')}</Button>}
        <Link className="btn ghost" to="/onus/$onuId" params={{ onuId: o.id }}>{t('Full details')}</Link>
      </div>

      {canAny('odn:read') && <FibrePath onuId={o.id} compact />}

      <Confirm open={reboot} title={t('Reboot {name}?', { name })} action={t('Reboot')} body={t('The customer loses service for about a minute while the ONU restarts.')}
        onConfirm={async () => { const j = await api.post<Job>(`/onus/${o.id}/reboot`); toast('neutral', t('Reboot queued.'), <Link to="/jobs" search={{ job: j.id }}>{t('Open job')}</Link>); }}
        onClose={() => setReboot(false)} />
    </div>
  );
}

/** Reads a serial-number barcode or QR code with the camera where the browser has BarcodeDetector. */
function Scanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.showModal();
    let stream: MediaStream | null = null, stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stop) return;
        video.current!.srcObject = stream;
        await video.current!.play();
        const Detector = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        const d = new Detector({ formats: ['code_128', 'code_39', 'qr_code', 'data_matrix', 'ean_13'] });
        while (!stop) {
          const found = await d.detect(video.current!).catch(() => []);
          const code = found.map((f) => f.rawValue.trim()).find((v) => v.length >= 4);
          if (code) { onCode(code.replace(/^.*?(?:SN|S\/N)[:\s]*/i, '').slice(0, 64)); return; }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch (e) { setErr((e as Error).name === 'NotAllowedError' ? t('Camera permission was refused.') : t('The camera is not available.')); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((tr) => tr.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <dialog ref={ref} className="scanner" aria-label={t('Scan label')} onClose={onClose} onCancel={onClose}>
      {err ? <p role="alert">{err}</p> : <video ref={video} muted playsInline aria-label={t('Camera')} />}
      <p className="muted">{t('Point the camera at the serial-number label.')}</p>
      <Button onClick={() => ref.current?.close()}>{t('Cancel')}</Button>
    </dialog>
  );
}
