/**
 * Map (FC-P9-004 §3, D132): sites, OLTs, ODN enclosures and ONUs that have
 * coordinates, drawn by FiberCore itself (no map library). A tile background
 * appears only when the operator configures FC_MAP_TILE_URL; otherwise the
 * map shows the markers on a plain canvas with a scale bar. ONUs load for the
 * visible area from zoom 13. Every marker is also in the list view.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { api, type Page } from '../lib/api.ts';
import { onuState, type Level } from '../lib/format.ts';
import { t, tk } from '../lib/i18n.ts';
import { urlNumber } from '../lib/search.ts';
import { bboxParam, fit, MAX_ZOOM, MIN_ZOOM, pan, scaleBar, tiles, tileUrl, toScreen, viewBounds, zoomAround, type View } from '../lib/geo.ts';
import type { Olt, Onu } from '../lib/types.ts';
import { Badge, Button, Card, Empty, ErrorBox, PageHead } from '../components/ui.tsx';

const route = getRouteApi('/map');
export interface MapSearch { lat?: string; lng?: string; z?: string; layers?: string; sel?: string; list?: string }

interface Geo { lat: number | null; lng: number | null }
interface Site extends Geo { id: string; code: string; name: string; kind: string; address: string | null }
interface OdnNode extends Geo { id: string; kind: string; code: string; name: string | null; address: string | null }
type OltGeo = Olt & Geo;
type OnuGeo = Onu & Geo;

type Kind = 'site' | 'olt' | 'node' | 'onu';
interface Marker { key: string; kind: Kind; id: string; lat: number; lng: number; label: string; sub: string; level: Level }

const LAYERS: { key: Kind; label: string }[] = [
  { key: 'site', label: tk('Sites') }, { key: 'olt', label: tk('OLTs') }, { key: 'node', label: tk('Enclosures and poles') }, { key: 'onu', label: tk('ONUs') },
];
const ONU_ZOOM = 13;
const has = (g: Geo): g is Geo & { lat: number; lng: number } => g.lat != null && g.lng != null;

export function MapPage() {
  const s = route.useSearch();
  const nav = useNavigate();
  const layers = new Set((s.layers ?? 'site,olt,node,onu').split(',') as Kind[]);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [view, setView] = useState<View | null>(() => (s.lat && s.lng && s.z ? { center: { lat: Number(s.lat), lng: Number(s.lng) }, zoom: Number(s.z) } : null));

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.round(e!.contentRect.width), h: Math.round(e!.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cfg = useQuery({ queryKey: ['ui-config'], queryFn: () => api.get<{ map: { tile_url: string | null; attribution: string | null } }>('/ui/config'), staleTime: Infinity });
  const olts = useQuery({ queryKey: ['olts', 'names'], queryFn: () => api.get<Page<OltGeo>>('/olts', { limit: 500 }), staleTime: 60_000 });
  const sites = useQuery({ queryKey: ['sites', 'all'], queryFn: () => api.get<Page<Site>>('/sites', { limit: 500 }), staleTime: 60_000 });
  const bounds = view ? viewBounds(view, size.w, size.h) : null;
  const bbox = bounds ? bboxParam(bounds) : null;
  const [debounced, setDebounced] = useState(bbox);
  useEffect(() => { const h = setTimeout(() => setDebounced(bbox), 250); return () => clearTimeout(h); }, [bbox]);
  const allNodes = useQuery({ queryKey: ['odn', 'nodes', 'first'], enabled: !view, queryFn: () => api.get<Page<OdnNode>>('/odn/nodes', { limit: 500 }) });
  const nodes = useQuery({ queryKey: ['odn', 'nodes', debounced], enabled: !!debounced, queryFn: () => api.get<Page<OdnNode>>('/odn/nodes', { bbox: debounced!, limit: 500 }), placeholderData: (p) => p });
  const onuOn = layers.has('onu') && (view?.zoom ?? 0) >= ONU_ZOOM;
  const onus = useQuery({ queryKey: ['onus', 'map', debounced], enabled: !!debounced && onuOn, queryFn: () => api.get<Page<OnuGeo>>('/onus', { bbox: debounced!, limit: 500 }), placeholderData: (p) => p });

  const markers = useMemo(() => {
    const m: Marker[] = [];
    if (layers.has('site')) for (const x of sites.data?.data ?? []) if (has(x)) m.push({ key: `site:${x.id}`, kind: 'site', id: x.id, lat: x.lat, lng: x.lng, label: x.name, sub: x.address ?? x.code, level: 'neutral' });
    if (layers.has('olt')) for (const x of olts.data?.data ?? []) if (has(x)) m.push({ key: `olt:${x.id}`, kind: 'olt', id: x.id, lat: x.lat, lng: x.lng, label: x.name, sub: x.model ?? x.vendor ?? '', level: x.reachability === 'reachable' ? 'good' : x.reachability === 'unreachable' ? 'critical' : 'neutral' });
    if (layers.has('node')) for (const x of (view ? nodes.data : allNodes.data)?.data ?? []) if (has(x)) m.push({ key: `node:${x.id}`, kind: 'node', id: x.id, lat: x.lat, lng: x.lng, label: x.code, sub: [x.kind, x.name, x.address].filter(Boolean).join(' · '), level: 'neutral' });
    if (onuOn) for (const x of onus.data?.data ?? []) if (has(x)) { const st = onuState(x.admin_state !== 'enabled' ? 'disabled' : x.oper_state); m.push({ key: `onu:${x.id}`, kind: 'onu', id: x.id, lat: x.lat, lng: x.lng, label: x.external_ref ?? x.serial_number ?? x.id.slice(0, 8), sub: `${st.label} · ${x.olt_name} ${x.pon_port_name}:${x.onu_index}`, level: st.level }); }
    return m;
  }, [sites.data, olts.data, nodes.data, allNodes.data, onus.data, onuOn, s.layers, view]); // eslint-disable-line react-hooks/exhaustive-deps

  // First view: fit everything that has a location.
  useEffect(() => {
    if (view || olts.isPending || sites.isPending || allNodes.isPending || size.w < 50) return;
    setView(fit(markers, size.w, size.h) ?? { center: { lat: 0, lng: 20 }, zoom: MIN_ZOOM });
  }, [view, olts.isPending, sites.isPending, allNodes.isPending, markers, size]);

  // Keep the view in the URL (shareable), without flooding history.
  useEffect(() => {
    if (!view) return;
    const h = setTimeout(() => void nav({ to: '/map', search: { ...s, lat: urlNumber(Number(view.center.lat.toFixed(5))), lng: urlNumber(Number(view.center.lng.toFixed(5))), z: urlNumber(view.zoom) }, replace: true }), 400);
    return () => clearTimeout(h);
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // Wheel zoom needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView((v) => (v ? zoomAround(v, e.deltaY < 0 ? 1 : -1, e.clientX - r.left, e.clientY - r.top, r.width, r.height) : v));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const drag = useRef<{ x: number; y: number; moved: boolean; key: string | null } | null>(null);
  const sel = s.sel ? markers.find((m) => m.key === s.sel) : undefined;
  const select = (key: string | undefined) => void nav({ to: '/map', search: { ...s, sel: key }, replace: true });
  const setLayers = (k: Kind, on: boolean) => { const n = new Set(layers); if (on) n.add(k); else n.delete(k); void nav({ to: '/map', search: { ...s, layers: [...n].join(',') }, replace: true }); };
  const zoomBy = (dz: number) => setView((v) => (v ? zoomAround(v, dz, size.w / 2, size.h / 2, size.w, size.h) : v));
  const fitAll = () => { const f = fit(markers, size.w, size.h); if (f) setView(f); };
  const onKey = (e: React.KeyboardEvent) => {
    const step = 80;
    const d: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (d[e.key]) { e.preventDefault(); setView((v) => (v ? pan(v, ...d[e.key]!) : v)); }
    else if (e.key === '+' || e.key === '=') zoomBy(1);
    else if (e.key === '-') zoomBy(-1);
    else if (e.key === '0') fitAll();
  };
  const placed = useMemo(() => (view ? placeLabels(markers, view, size.w, size.h, s.sel) : []), [markers, view, size, s.sel]);
  const tileTpl = cfg.data?.map.tile_url;
  const bar = view ? scaleBar(view) : null;
  const list = s.list === '1';
  const err = olts.error ?? sites.error ?? nodes.error ?? onus.error;

  return (
    <>
      <PageHead title={t('Map')} sub={onuOn ? undefined : layers.has('onu') ? t('Zoom in to see ONUs') : undefined}
        actions={<>
          <div className="seg" role="group" aria-label={t('Show as')}>
            <button type="button" aria-pressed={!list} onClick={() => void nav({ to: '/map', search: { ...s, list: undefined }, replace: true })}>{t('Map')}</button>
            <button type="button" aria-pressed={list} onClick={() => void nav({ to: '/map', search: { ...s, list: '1' }, replace: true })}>{t('List')}</button>
          </div>
          <Link className="btn" to="/network">{t('PON trees')}</Link>
        </>} />
      <fieldset className="plain map-layers">
        <legend className="sr-only">{t('Layers')}</legend>
        {LAYERS.map((l) => <label key={l.key}><input type="checkbox" checked={layers.has(l.key)} onChange={(e) => setLayers(l.key, e.target.checked)} /><MarkerIcon kind={l.key} level={l.key === 'onu' ? 'good' : 'neutral'} /> {t(l.label)}</label>)}
      </fieldset>
      {err && <ErrorBox error={err} />}
      <div className={`map-wrap${list ? ' hidden' : ''}`}>
        <div className="map" ref={box} dir="ltr" tabIndex={0} role="application" aria-roledescription={t('map')}
          aria-label={t('Map with {n} markers. Arrow keys move, plus and minus zoom, 0 fits everything. The list view has every marker.', { n: markers.length })}
          onKeyDown={onKey}
          onPointerDown={(e) => { if (e.button !== 0) return; drag.current = { x: e.clientX, y: e.clientY, moved: false, key: (e.target as Element).closest('[data-key]')?.getAttribute('data-key') ?? null }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
            d.moved = true; d.x = e.clientX; d.y = e.clientY;
            setView((v) => (v ? pan(v, dx, dy) : v));
          }}
          onPointerUp={() => {
            const d = drag.current; drag.current = null;
            if (!d || d.moved) return;
            select(d.key ?? undefined);
          }}
          onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setView((v) => (v ? zoomAround(v, 1, e.clientX - r.left, e.clientY - r.top, r.width, r.height) : v)); }}>
          {view && tileTpl && <div className="map-tiles" aria-hidden="true">
            {tiles(view, size.w, size.h).map((tl) => <img key={`${tl.z}/${tl.x}/${tl.y}/${tl.left}`} alt="" draggable={false} src={tileUrl(tileTpl, tl)}
              style={{ transform: `translate(${tl.left}px, ${tl.top}px)`, width: 256 * 2 ** (view.zoom - tl.z), height: 256 * 2 ** (view.zoom - tl.z) }} />)}
          </div>}
          {view && <svg className="map-svg" width={size.w} height={size.h} aria-hidden="true">
            {placed.map(({ m, p, label }) => (
              <g key={m.key} data-key={m.key} transform={`translate(${p.x} ${p.y})`} className={`mk ${m.kind}${sel?.key === m.key ? ' sel' : ''}`}>
                <circle r="14" className="hit" />{markerShape(m.kind, m.level)}
                {label && <text x="11" y="4">{m.label}</text>}
              </g>))}
          </svg>}
          <div className="map-ctl">
            <button type="button" className="icon-btn" aria-label={t('Zoom in')} onClick={() => zoomBy(1)} disabled={!view || view.zoom >= MAX_ZOOM}>+</button>
            <button type="button" className="icon-btn" aria-label={t('Zoom out')} onClick={() => zoomBy(-1)} disabled={!view || view.zoom <= MIN_ZOOM}>−</button>
            <button type="button" className="icon-btn" aria-label={t('Fit everything')} onClick={fitAll} disabled={!markers.length}>⤢</button>
          </div>
          {bar && <div className="map-scale" aria-hidden="true"><span style={{ width: bar.px }} />{bar.label}</div>}
          {tileTpl && cfg.data?.map.attribution && <div className="map-attr">{cfg.data.map.attribution}</div>}
          {!markers.length && view && !olts.isPending && <div className="map-empty"><Empty>{t('Nothing here has a location yet. Add coordinates to sites, OLTs, enclosures or ONUs, or move the map.')}</Empty></div>}
        </div>
        {sel && <Selected m={sel} onClose={() => select(undefined)} />}
      </div>
      {list && <MarkerList markers={markers} onPick={(m) => { setView({ center: { lat: m.lat, lng: m.lng }, zoom: Math.max(view?.zoom ?? 15, 15) }); void nav({ to: '/map', search: { ...s, list: undefined, sel: m.key }, replace: true }); }} />}
    </>
  );
}

const PRIORITY: Record<Kind, number> = { olt: 0, site: 1, node: 2, onu: 3 };

/**
 * Markers inside the viewport, drawn ONUs first so OLTs and sites stay on top,
 * and which of them get a text label: the selected marker, then OLTs, sites,
 * enclosures and ONUs, skipping any label that would overlap one already placed.
 */
export function placeLabels(markers: readonly Marker[], view: View, w: number, h: number, selected?: string) {
  const inside = markers.map((m) => ({ m, p: toScreen(m, view, w, h) })).filter(({ p }) => p.x >= -20 && p.y >= -20 && p.x <= w + 20 && p.y <= h + 20);
  const order = [...inside].sort((a, b) => (a.m.key === selected ? -1 : b.m.key === selected ? 1 : PRIORITY[a.m.kind] - PRIORITY[b.m.kind]));
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const hit = (b: Box, o: Box) => b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1;
  // Every marker is an obstacle, so a label never covers another marker.
  const marks = inside.map(({ m, p }) => ({ key: m.key, x0: p.x - 8, y0: p.y - 8, x1: p.x + 8, y1: p.y + 8 }));
  const boxes: Box[] = [];
  const labelled = new Set<string>();
  for (const { m, p } of order) {
    if (m.kind === 'onu' && view.zoom < 17 && m.key !== selected) continue;
    const b = { x0: p.x + 9, y0: p.y - 9, x1: p.x + 13 + m.label.length * 7, y1: p.y + 8 };
    if (boxes.some((o) => hit(b, o)) || (m.key !== selected && marks.some((o) => o.key !== m.key && hit(b, o)))) continue;
    boxes.push(b);
    labelled.add(m.key);
  }
  return inside.sort((a, b) => PRIORITY[b.m.kind] - PRIORITY[a.m.kind]).map((x) => ({ ...x, label: labelled.has(x.m.key) }));
}

const KIND_LABEL: Record<Kind, string> = { site: tk('Site'), olt: tk('OLT'), node: tk('Enclosure'), onu: tk('ONU') };

function markerShape(kind: Kind, level: Level) {
  const fill = `var(--st-${level})`;
  switch (kind) {
    case 'site': return <path d="M-8 6V-2L0-9 8-2V6z" className="shape site" />;
    case 'olt': return <><rect x="-8" y="-6" width="16" height="12" rx="2" className="shape olt" /><rect x="-4" y="-2" width="8" height="4" fill={fill} /></>;
    case 'node': return <path d="M0-7 6.5-3.5V3.5L0 7-6.5 3.5V-3.5z" className="shape node" />;
    default: switch (level) {
      case 'good': return <circle r="6" fill={fill} className="shape onu" />;
      case 'warning': return <path d="M0-7 7 6H-7z" fill={fill} className="shape onu" />;
      case 'serious': return <path d="M0-7 7 0 0 7-7 0z" fill={fill} className="shape onu" />;
      case 'critical': return <rect x="-6" y="-6" width="12" height="12" rx="1" fill={fill} className="shape onu" />;
      default: return <circle r="5" fill="none" stroke={fill} strokeWidth="2.4" className="shape onu" />;
    }
  }
}

function MarkerIcon({ kind, level }: { kind: Kind; level: Level }) {
  return <svg width="18" height="18" viewBox="-10 -10 20 20" aria-hidden="true" className="mk-icon">{markerShape(kind, level)}</svg>;
}

function Selected({ m, onClose }: { m: Marker; onClose: () => void }) {
  return (
    <Card className="map-sel" title={<><MarkerIcon kind={m.kind} level={m.level} /> {m.label}</>} tools={<button type="button" className="icon-btn" aria-label={t('Close')} onClick={onClose}>×</button>}>
      <p style={{ marginTop: 0 }}><span className="muted">{t(KIND_LABEL[m.kind])}</span>{m.sub ? ` · ${m.sub}` : ''}</p>
      <p className="mono muted" style={{ fontSize: 12 }}>{m.lat.toFixed(5)}, {m.lng.toFixed(5)}</p>
      <div className="btn-row">
        {m.kind === 'onu' && <Link className="btn sm" to="/onus/$onuId" params={{ onuId: m.id }}>{t('Open ONU')}</Link>}
        {m.kind === 'olt' && <Link className="btn sm" to="/olts/$oltId" params={{ oltId: m.id }}>{t('Open OLT')}</Link>}
        {m.kind === 'olt' && <Link className="btn sm" to="/network" search={{ olt: m.id }}>{t('PON trees')}</Link>}
        <a className="btn sm ghost" href={`https://www.openstreetmap.org/directions?to=${m.lat}%2C${m.lng}`} target="_blank" rel="noreferrer noopener">{t('Directions')}</a>
      </div>
    </Card>
  );
}

function MarkerList({ markers, onPick }: { markers: Marker[]; onPick: (m: Marker) => void }) {
  if (!markers.length) return <Empty>{t('Nothing here has a location yet. Add coordinates to sites, OLTs, enclosures or ONUs, or move the map.')}</Empty>;
  return (
    <Card title={t('{n} on the map', { n: markers.length })} body={false}>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={t('Map markers')}>
        <table className="t">
          <thead><tr><th>{t('Type')}</th><th>{t('Name')}</th><th>{t('Details')}</th><th>{t('Location')}</th><th><span className="sr-only">{t('Actions')}</span></th></tr></thead>
          <tbody>{markers.map((m) => (
            <tr key={m.key}>
              <td>{m.kind === 'onu' ? <Badge level={m.level} label={t('ONU')} plain /> : t(KIND_LABEL[m.kind])}</td>
              <td>{m.label}</td><td className="muted">{m.sub}</td><td className="mono" style={{ fontSize: 12 }}>{m.lat.toFixed(5)}, {m.lng.toFixed(5)}</td>
              <td className="r"><Button size="sm" kind="ghost" onClick={() => onPick(m)} aria-label={t('Show on map: {name}', { name: m.label })}>{t('Show on map')}</Button></td>
            </tr>))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
