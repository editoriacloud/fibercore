// Unit tests for increment 4 (FC-P9-004): map projection and fitting, column
// choice and saved views, the PON tree helpers, path verdicts, translations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bboxParam, distance, fit, fromScreen, pan, project, scaleBar, tiles, tileUrl, toScreen, unproject, viewBounds, zoomAround } from '../src/lib/geo.ts';
import { colsParam, gridColumns, move, normalise, parseCols, searchFor, viewMatches } from '../src/lib/views.ts';
import { documentedOnus, pathVerdict, splitters, type OpticalPath, type TreeNode } from '../src/lib/odn.ts';
import { fill, isRtl, LOCALES, placeholders, resolveLocale, setLocale, t } from '../src/lib/i18n.ts';
// @ts-expect-error plain JS helper shared with translators
import { extractKeys } from '../src/i18n/keys.mjs';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('Web Mercator: known tile corners, round trips, screen maths', () => {
  near(project({ lng: 0, lat: 0 }, 0).x, 128); near(project({ lng: 0, lat: 0 }, 0).y, 128);
  near(project({ lng: -180, lat: 85.05112878 }, 1).x, 0); near(project({ lng: -180, lat: 85.05112878 }, 1).y, 0, 1e-3);
  const p = { lng: 36.8219, lat: -1.2921 };
  const q = project(p, 15), back = unproject(q.x, q.y, 15);
  near(back.lng, p.lng); near(back.lat, p.lat);
  const v = { center: p, zoom: 15 };
  assert.deepEqual(toScreen(p, v, 800, 600), { x: 400, y: 300 });
  const r = fromScreen(123, 45, v, 800, 600), s = toScreen(r, v, 800, 600);
  near(s.x, 123, 1e-6); near(s.y, 45, 1e-6);
  const b = viewBounds(v, 800, 600);
  assert.ok(b.west < p.lng && p.lng < b.east && b.south < p.lat && p.lat < b.north);
  assert.match(bboxParam(b), /^36\.8\d+,-1\.3\d+,36\.8\d+,-1\.2\d+$/);
});

test('zooming keeps the point under the cursor; panning moves the centre', () => {
  const v = { center: { lng: 36.8, lat: -1.3 }, zoom: 12 };
  const under = fromScreen(600, 100, v, 800, 600);
  const z = zoomAround(v, 1, 600, 100, 800, 600);
  assert.equal(z.zoom, 13);
  const after = fromScreen(600, 100, z, 800, 600);
  near(after.lng, under.lng, 1e-9); near(after.lat, under.lat, 1e-9);
  assert.equal(zoomAround({ ...v, zoom: 19 }, 1, 0, 0, 800, 600).zoom, 19, 'clamped');
  const moved = pan(v, 100, 0);
  assert.ok(moved.center.lng < v.center.lng, 'dragging right shows what is to the west');
});

test('fit picks the largest zoom that shows every point; one point gets street level', () => {
  assert.equal(fit([], 800, 600), null);
  assert.equal(fit([{ lng: 36.8, lat: -1.3 }], 800, 600)!.zoom, 16);
  const pts = [{ lng: 36.80, lat: -1.30 }, { lng: 36.85, lat: -1.25 }];
  const f = fit(pts, 800, 600)!;
  for (const pt of pts) { const s = toScreen(pt, f, 800, 600); assert.ok(s.x >= 48 && s.x <= 752 && s.y >= 48 && s.y <= 552); }
  const tighter = { ...f, zoom: f.zoom + 1 };
  assert.ok(pts.some((pt) => { const s = toScreen(pt, tighter, 800, 600); return s.x < 48 || s.x > 752 || s.y < 48 || s.y > 552; }));
});

test('tiles cover the viewport and wrap around the date line; URL template', () => {
  const ts = tiles({ center: { lng: 0, lat: 0 }, zoom: 2 }, 512, 512);
  assert.ok(ts.length >= 4);
  assert.ok(ts.every((x) => x.z === 2 && x.x >= 0 && x.x < 4 && x.y >= 0 && x.y < 4));
  assert.ok(tiles({ center: { lng: 179.9, lat: 0 }, zoom: 3 }, 600, 300).some((x) => x.x === 0), 'east of 180° shows tile column 0');
  assert.equal(tileUrl('https://{s}.tile.example/{z}/{x}/{y}.png', { z: 3, x: 4, y: 2 }), 'https://a.tile.example/3/4/2.png');
});

test('scale bar is a round length; distance is haversine', () => {
  const bar = scaleBar({ center: { lng: 0, lat: 0 }, zoom: 15 });
  assert.match(bar.label, /^(1|2|5)(0*) (m|km)$/);
  assert.ok(bar.px > 40 && bar.px <= 100);
  near(distance({ lng: 0, lat: 0 }, { lng: 1, lat: 0 }) / 1000, 111.195, 0.01);
});

const COLS = [{ key: 'status', label: 'S', width: '100px' }, { key: 'customer', label: 'C', width: '1fr', always: true }, { key: 'rx', label: 'R', width: '90px' }, { key: 'tags', label: 'T', width: '2fr' }];
const DEF = ['status', 'customer', 'rx'];

test('columns: parse, keep the always-shown column, URL value, grid, reorder', () => {
  assert.deepEqual(parseCols(undefined, COLS, DEF), DEF);
  assert.deepEqual(parseCols('rx,bogus,rx,tags', COLS, DEF), ['customer', 'rx', 'tags']);
  assert.deepEqual(parseCols('bogus', COLS, DEF), ['customer'], 'the always-shown column survives');
  assert.equal(colsParam(DEF, DEF), undefined);
  assert.equal(colsParam(['customer', 'tags'], DEF), 'customer,tags');
  assert.equal(gridColumns(['customer', 'rx'], COLS, ['36px']), '36px 1fr 90px');
  assert.deepEqual(move(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(move(['a', 'b'], 0, -1), ['a', 'b']);
});

test('saved views match the URL exactly and produce it back', () => {
  const v = { query: { signal_level: 'warning,critical', olt_id: 'o1' }, columns: ['customer', 'rx'] };
  const s = searchFor(v, DEF);
  assert.deepEqual(s, { signal_level: 'warning,critical', olt_id: 'o1', cols: 'customer,rx' });
  assert.ok(viewMatches(s, v, DEF));
  assert.ok(!viewMatches({ ...s, q: 'abc' }, v, DEF), 'an extra filter is a different view');
  assert.ok(!viewMatches({ ...s, cols: undefined }, v, DEF), 'different columns');
  assert.ok(viewMatches({ oper_state: 'online' }, { query: { oper_state: 'online' }, columns: null }, DEF));
  assert.equal(normalise({ b: 2, a: '1', c: '' }), '[["a","1"],["b","2"]]');
});

const onu = (id: string, port: number | null, state = 'online'): TreeNode => ({ id: `t-${id}`, kind: 'onu', parent_id: null, parent_port_no: port, depth: 2, splitter: null, children: [],
  onu: { id, serial_number: id, external_ref: null, oper_state: state, pon_port_id: 'pp', onu_rx_dbm: -20, olt_rx_dbm: null } });
const spl = (id: string, ratio: number, children: TreeNode[], port: number | null = null): TreeNode => ({ id: `t-${id}`, kind: 'splitter', parent_id: null, parent_port_no: port, depth: 1, onu: null, children,
  splitter: { id, code: id.toUpperCase(), ratio_out: ratio, node_id: null, insertion_loss_db: null } });

test('PON tree helpers: splitters with free ports and paths, documented ONUs', () => {
  const root: TreeNode = { id: 'root', kind: 'pon_port', parent_id: null, parent_port_no: null, depth: 0, splitter: null, onu: null,
    children: [spl('s1', 4, [onu('a', 1), spl('s2', 2, [onu('b', 2)], 3)])] };
  const list = splitters(root);
  assert.deepEqual(list.map((x) => [x.node.splitter!.code, x.free, x.path]), [['S1', [2, 4], ''], ['S2', [1], ' › S1']]);
  assert.deepEqual([...documentedOnus(root)].sort(), ['a', 'b']);
  assert.deepEqual(splitters(null), []);
});

test('fibre path verdicts', () => {
  const base: OpticalPath = { documented: true, hops: [], estimated_loss_db: 16, budget: { class: 'B+', budget_db: 28, margin_db: 12 }, expected_onu_rx_dbm: -13, measured: { onu_rx_dbm: -14, olt_rx_dbm: null }, excess_loss_db: 1 };
  assert.equal(pathVerdict(base).level, 'good');
  assert.equal(pathVerdict({ ...base, excess_loss_db: 4.2 }).level, 'warning');
  assert.match(pathVerdict({ ...base, excess_loss_db: 4.2 }).text, /4\.2 dB/);
  assert.equal(pathVerdict({ ...base, budget: { class: 'B+', budget_db: 28, margin_db: -1 } }).level, 'critical');
  assert.equal(pathVerdict({ ...base, excess_loss_db: null }).level, 'neutral');
  assert.equal(pathVerdict({ documented: false, hops: [], estimated_loss_db: null, measured: null }).level, 'neutral');
});

test('language choice: saved, then browser, then English; RTL', () => {
  assert.equal(resolveLocale('sw', ['fr-FR']), 'sw');
  assert.equal(resolveLocale(null, ['de-DE', 'fr-CA']), 'fr');
  assert.equal(resolveLocale(undefined, ['de']), 'en');
  assert.equal(resolveLocale('xx', ['ar-EG']), 'ar');
  assert.ok(isRtl('ar')); assert.ok(!isRtl('fr'));
  assert.equal(fill('{n} of {m}', { n: 2 }), '2 of {m}', 'unknown placeholders stay visible');
});

test('every catalog translates every message, with the same placeholders, and nothing stale', async () => {
  const keys: string[] = extractKeys(fileURLToPath(new URL('../src', import.meta.url)));
  assert.ok(keys.length > 200, `${keys.length} messages`);
  for (const l of LOCALES.filter((x) => x.code !== 'en')) {
    const cat = (await import(`../src/i18n/${l.code}.ts`)).default as Record<string, string>;
    const missing = keys.filter((k) => !(k in cat)), stale = Object.keys(cat).filter((k) => !keys.includes(k));
    assert.deepEqual(missing, [], `${l.code}: untranslated`);
    assert.deepEqual(stale, [], `${l.code}: no longer used`);
    for (const k of keys) assert.deepEqual(placeholders(cat[k]!), placeholders(k), `${l.code}: placeholders of "${k}"`);
  }
  await setLocale('fr');
  assert.equal(t('{n} ONUs', { n: 3 }), '3 ONU');
  assert.equal(t('A message nobody translated'), 'A message nobody translated', 'falls back to English');
  await setLocale('en');
  assert.equal(t('Map'), 'Map');
});

test('the service worker never caches the API', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /\^\\\/\(api\|socket\\\.io\|health\|metrics\)/);
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.start_url, '/field');
  assert.ok(manifest.icons.some((i: { sizes: string; purpose?: string }) => i.sizes === '512x512' && i.purpose === 'maskable'));
});
