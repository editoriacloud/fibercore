/**
 * Web Mercator maths for the map (FC-P9-004 §3): the same projection and
 * 256-pixel XYZ tiles as OpenStreetMap-style tile servers, so any such
 * server configured with FC_MAP_TILE_URL lines up with the markers.
 */
export interface LngLat { lng: number; lat: number }
export interface View { center: LngLat; zoom: number }
export interface Bounds { west: number; south: number; east: number; north: number }

export const TILE = 256;
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 19;
const MAX_LAT = 85.05112878;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** World pixel coordinates at a zoom level. */
export function project(p: LngLat, zoom: number): { x: number; y: number } {
  const size = TILE * 2 ** zoom;
  const lat = clamp(p.lat, -MAX_LAT, MAX_LAT) * Math.PI / 180;
  return { x: (p.lng + 180) / 360 * size, y: (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * size };
}

export function unproject(x: number, y: number, zoom: number): LngLat {
  const size = TILE * 2 ** zoom;
  const n = Math.PI - 2 * Math.PI * y / size;
  return { lng: x / size * 360 - 180, lat: 180 / Math.PI * Math.atan(Math.sinh(n)) };
}

/** Screen position of a point in a viewport of width w and height h centred on the view. */
export function toScreen(p: LngLat, v: View, w: number, h: number): { x: number; y: number } {
  const c = project(v.center, v.zoom), q = project(p, v.zoom);
  return { x: q.x - c.x + w / 2, y: q.y - c.y + h / 2 };
}

export function fromScreen(x: number, y: number, v: View, w: number, h: number): LngLat {
  const c = project(v.center, v.zoom);
  return unproject(c.x + x - w / 2, c.y + y - h / 2, v.zoom);
}

/** The bounding box shown by a viewport, clamped to valid coordinates. */
export function viewBounds(v: View, w: number, h: number): Bounds {
  const nw = fromScreen(0, 0, v, w, h), se = fromScreen(w, h, v, w, h);
  return { west: clamp(nw.lng, -180, 180), north: clamp(nw.lat, -90, 90), east: clamp(se.lng, -180, 180), south: clamp(se.lat, -90, 90) };
}

/** minLng,minLat,maxLng,maxLat for the API's bbox filters. */
export const bboxParam = (b: Bounds) => [b.west, b.south, b.east, b.north].map((n) => n.toFixed(5)).join(',');

/** Zoom by `dz` keeping the point under (x, y) where it is. */
export function zoomAround(v: View, dz: number, x: number, y: number, w: number, h: number): View {
  const zoom = clamp(v.zoom + dz, MIN_ZOOM, MAX_ZOOM);
  if (zoom === v.zoom) return v;
  const at = fromScreen(x, y, v, w, h);
  const p = project(at, zoom);
  return { zoom, center: unproject(p.x - (x - w / 2), p.y - (y - h / 2), zoom) };
}

/** Pan by screen pixels. */
export function pan(v: View, dx: number, dy: number): View {
  const c = project(v.center, v.zoom);
  const p = unproject(c.x - dx, c.y - dy, v.zoom);
  return { zoom: v.zoom, center: { lng: ((p.lng + 540) % 360) - 180, lat: clamp(p.lat, -MAX_LAT, MAX_LAT) } };
}

/** The largest whole zoom at which all points fit, with padding; a single point gets zoom 16. */
export function fit(points: readonly LngLat[], w: number, h: number, pad = 48): View | null {
  if (!points.length) return null;
  const b = boundsOf(points);
  const center = { lng: (b.west + b.east) / 2, lat: (b.south + b.north) / 2 };
  if (b.west === b.east && b.south === b.north) return { center, zoom: 16 };
  for (let z = 18; z >= MIN_ZOOM; z--) {
    const a = project({ lng: b.west, lat: b.north }, z), c = project({ lng: b.east, lat: b.south }, z);
    if (c.x - a.x <= w - 2 * pad && c.y - a.y <= h - 2 * pad) return { center: unproject((a.x + c.x) / 2, (a.y + c.y) / 2, z), zoom: z };
  }
  return { center, zoom: MIN_ZOOM };
}

export function boundsOf(points: readonly LngLat[]): Bounds {
  return points.reduce((b, p) => ({ west: Math.min(b.west, p.lng), east: Math.max(b.east, p.lng), south: Math.min(b.south, p.lat), north: Math.max(b.north, p.lat) }),
    { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity });
}

/** The tiles covering the viewport: z/x/y and their screen position. */
export function tiles(v: View, w: number, h: number): { z: number; x: number; y: number; left: number; top: number }[] {
  const z = Math.round(v.zoom);
  const scale = 2 ** (v.zoom - z);
  const c = project(v.center, z);
  const x0 = c.x - w / 2 / scale, y0 = c.y - h / 2 / scale;
  const n = 2 ** z, out: { z: number; x: number; y: number; left: number; top: number }[] = [];
  for (let ty = Math.max(0, Math.floor(y0 / TILE)); ty <= Math.min(n - 1, Math.floor((y0 + h / scale) / TILE)); ty++) {
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x0 + w / scale) / TILE); tx++) {
      out.push({ z, x: ((tx % n) + n) % n, y: ty, left: (tx * TILE - x0) * scale, top: (ty * TILE - y0) * scale });
    }
  }
  return out;
}

export const tileUrl = (template: string, t: { z: number; x: number; y: number }) =>
  template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y)).replace('{s}', 'abc'[(t.x + t.y) % 3]!);

/** Metres per screen pixel at the view's latitude. */
export const metresPerPixel = (v: View) => 40075016.686 * Math.cos(v.center.lat * Math.PI / 180) / (TILE * 2 ** v.zoom);

/** A round scale-bar length (1, 2 or 5 × 10ⁿ metres) of at most maxPx pixels. */
export function scaleBar(v: View, maxPx = 100): { px: number; label: string } {
  const mpp = metresPerPixel(v);
  const max = mpp * maxPx;
  const p = 10 ** Math.floor(Math.log10(max));
  const m = [5, 2, 1].map((k) => k * p).find((x) => x <= max) ?? p;
  return { px: m / mpp, label: m >= 1000 ? `${m / 1000} km` : `${m} m` };
}

/** Distance in metres (haversine). */
export function distance(a: LngLat, b: LngLat): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(s));
}
