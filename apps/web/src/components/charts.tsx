/**
 * Small SVG/HTML charts following FC-P6-001 §7: form follows the job, status
 * colours only for status, thin marks with 4 px rounded data ends, recessive
 * grid, dashed named reference lines, a per-mark tooltip, keyboard readout,
 * and a table view for every chart.
 */
import { useId, useState, type ReactNode } from 'react';
import { num, type Level } from '../lib/format.ts';
import { Shape } from './ui.tsx';

function TableToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return <button type="button" className="btn sm ghost table-toggle" aria-pressed={shown} onClick={onToggle}>{shown ? 'Hide table' : 'Show table'}</button>;
}

/** Part of a whole, by status: segmented bar with a legend (identity never by colour alone) and a table. */
export function SegBar({ label, parts }: { label: string; parts: { label: string; value: number; level: Level }[] }) {
  const [table, setTable] = useState(false);
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div className="chart">
      <div className="legend" aria-hidden="true">{shown.map((p) => <span key={p.label}><Shape level={p.level} /> {p.label} <strong className="num">{num(p.value)}</strong></span>)}</div>
      <div className="segbar" role="img" aria-label={`${label}: ${shown.map((p) => `${p.label} ${p.value}`).join(', ')}`}>
        {shown.map((p) => <div key={p.label} title={`${p.label}: ${num(p.value)} (${num((100 * p.value) / total, 1)} %)`} style={{ flexGrow: p.value, flexBasis: 0, minWidth: 4, background: `var(--st-${p.level})` }} />)}
      </div>
      <TableToggle shown={table} onToggle={() => setTable((v) => !v)} />
      {table && <div className="table-view" tabIndex={0} role="region" aria-label={`${label} table`}><table className="t"><thead><tr><th>Status</th><th className="r">ONUs</th><th className="r">Share</th></tr></thead>
        <tbody>{parts.map((p) => <tr key={p.label}><td>{p.label}</td><td className="r num">{num(p.value)}</td><td className="r num">{num((100 * p.value) / total, 1)} %</td></tr>)}</tbody></table></div>}
    </div>
  );
}

/** Ranking: horizontal bars, series slot 1, value labels in text ink. */
export function HBars({ label, rows, max, unit }: { label: string; rows: { label: string; value: number; note?: string }[]; max?: number; unit?: string }) {
  const [table, setTable] = useState(false);
  const m = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="chart">
      <div className="hbar" role="img" aria-label={`${label}: ${rows.map((r) => `${r.label} ${r.value}${unit ?? ''}`).join(', ')}`}>
        {rows.map((r) => (
          <div key={r.label} style={{ display: 'contents' }}>
            <span className="hbar-l" title={r.label}>{r.label}</span>
            <span className="track"><span className="fill" style={{ width: `${Math.max(0.5, (100 * r.value) / m)}%` }} /><span className="v">{num(r.value, unit === '%' ? 1 : 0)}{unit ? ` ${unit}` : ''}{r.note ? <span className="muted"> · {r.note}</span> : null}</span></span>
          </div>
        ))}
      </div>
      <TableToggle shown={table} onToggle={() => setTable((v) => !v)} />
      {table && <div className="table-view" tabIndex={0} role="region" aria-label={`${label} table`}><table className="t"><tbody>{rows.map((r) => <tr key={r.label}><td>{r.label}</td><td className="r num">{num(r.value, 1)}{unit ? ` ${unit}` : ''}</td><td className="muted">{r.note}</td></tr>)}</tbody></table></div>}
    </div>
  );
}

/** Distribution: 1 dB columns with dashed, named threshold lines; arrow keys move the readout. */
export function Histogram({ label, bins, thresholds }: { label: string; bins: { x: number; n: number }[]; thresholds?: { x: number; label: string }[] }) {
  const [table, setTable] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const id = useId();
  const lo = Math.min(-35, ...bins.map((b) => b.x)); const hi = Math.max(-5, ...bins.map((b) => b.x));
  const W = 600; const H = 180; const P = { l: 36, r: 8, t: 22, b: 24 };
  const cols = hi - lo + 1;
  const cw = (W - P.l - P.r) / cols;
  const maxN = Math.max(1, ...bins.map((b) => b.n));
  const y = (n: number) => H - P.b - ((H - P.t - P.b) * n) / maxN;
  const xOf = (x: number) => P.l + (x - lo) * cw;
  const byX = new Map(bins.map((b) => [b.x, b.n]));
  const ticks = [0, 0.5, 1].map((f) => Math.round(maxN * f));
  const cur = focus !== null ? bins[focus] : null;
  return (
    <div className="chart">
      <div className="legend"><span><i style={{ background: 'var(--series-1)' }} />ONUs per 1 dB</span>{thresholds?.map((t) => <span key={t.x}><i style={{ borderTop: '2px dashed var(--text-2)', height: 0 }} />{t.label} dBm</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}-t`} tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); setFocus((f) => Math.min(bins.length - 1, (f ?? -1) + 1)); }
          if (e.key === 'ArrowLeft') { e.preventDefault(); setFocus((f) => Math.max(0, (f ?? bins.length) - 1)); }
          if (e.key === 'Escape') setFocus(null);
        }} onBlur={() => setFocus(null)}>
        <title id={`${id}-t`}>{`${label}. ${bins.reduce((a, b) => a + b.n, 0)} ONUs from ${lo} to ${hi} dBm. Use the arrow keys to read each bin.`}</title>
        {ticks.map((t) => <g key={t}><line className="gridl" x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} /><text x={P.l - 6} y={y(t) + 4} textAnchor="end">{num(t)}</text></g>)}
        {Array.from({ length: cols }, (_, i) => lo + i).map((x) => {
          const n = byX.get(x) ?? 0;
          const h = H - P.b - y(n);
          const w = Math.max(2, Math.min(24, cw - 2));
          const active = cur?.x === x;
          return (
            <g key={x}>
              {n > 0 && <path d={roundTop(xOf(x) + (cw - w) / 2, y(n), w, h, Math.min(4, h, w / 2))} fill="var(--series-1)" opacity={cur && !active ? 0.45 : 1}><title>{`${x} to ${x + 1} dBm: ${n} ONUs`}</title></path>}
              {x % 5 === 0 && <text x={xOf(x) + cw / 2} y={H - 6} textAnchor="middle">{num(x)}</text>}
            </g>
          );
        })}
        {thresholds?.slice().sort((a, b) => a.x - b.x).map((t, i, all) => {
          // Neighbouring thresholds: the left label sits left of its line, the right one right of its line, so they never overlap.
          const left = all.length > 1 && i === 0;
          return <g key={t.x}><line className="refl" x1={xOf(t.x)} x2={xOf(t.x)} y1={P.t - 6} y2={H - P.b} /><text x={xOf(t.x) + (left ? -4 : 4)} y={P.t - 8} textAnchor={left ? 'end' : 'start'}>{t.label}</text></g>;
        })}
        <line className="axisl" x1={P.l} x2={W - P.r} y1={H - P.b} y2={H - P.b} />
      </svg>
      <div className="readout" aria-live="polite">{cur ? `${num(cur.x)} to ${num(cur.x + 1)} dBm: ${num(cur.n)} ONUs` : ''}</div>
      <TableToggle shown={table} onToggle={() => setTable((v) => !v)} />
      {table && <div className="table-view" tabIndex={0} role="region" aria-label={`${label} table`}><table className="t"><thead><tr><th>Receive power</th><th className="r">ONUs</th></tr></thead>
        <tbody>{bins.map((b) => <tr key={b.x}><td className="num">{num(b.x)} to {num(b.x + 1)} dBm</td><td className="r num">{num(b.n)}</td></tr>)}</tbody></table></div>}
    </div>
  );
}

function roundTop(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export function Legend({ children }: { children: ReactNode }) { return <div className="legend">{children}</div>; }

/** Change over time: one 2 px line (slot 1) with a 10 % wash, named dashed thresholds, crosshair readout by pointer or arrow keys. */
export function LineChart({ label, points, unit, thresholds, digits = 1 }: { label: string; points: [number, number | null][]; unit: string; thresholds?: { y: number; label: string }[]; digits?: number }) {
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const pts = points.filter((p): p is [number, number] => p[1] !== null);
  if (!pts.length) return <div className="empty">No readings in this period.</div>;
  const W = 600; const H = 200; const P = { l: 44, r: 12, t: 16, b: 24 };
  const xs = pts.map((p) => p[0]); const ys = [...pts.map((p) => p[1]), ...(thresholds ?? []).map((t) => t.y)];
  const x0 = Math.min(...xs); const x1 = Math.max(...xs, x0 + 1);
  let y0 = Math.min(...ys); let y1 = Math.max(...ys);
  const pad = Math.max(1, (y1 - y0) * 0.1); y0 = Math.floor(y0 - pad); y1 = Math.ceil(y1 + pad);
  const X = (t: number) => P.l + ((W - P.l - P.r) * (t - x0)) / (x1 - x0);
  const Y = (v: number) => H - P.b - ((H - P.t - P.b) * (v - y0)) / (y1 - y0);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  const area = `${d}L${X(pts.at(-1)![0]).toFixed(1)},${H - P.b}L${X(pts[0]![0]).toFixed(1)},${H - P.b}Z`;
  const yt = [y0, (y0 + y1) / 2, y1];
  const fmtT = (t: number) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(t));
  const h = hover !== null ? pts[hover] : null;
  return (
    <div className="chart">
      <div className="legend"><span><i style={{ background: 'var(--series-1)' }} />{label}</span>{thresholds?.map((t) => <span key={t.label}><i style={{ borderTop: '2px dashed var(--text-2)', height: 0 }} />{t.label}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}-t`} tabIndex={0}
        onMouseMove={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const t = x0 + ((((e.clientX - r.left) / r.width) * W - P.l) / (W - P.l - P.r)) * (x1 - x0); let best = 0; pts.forEach((p, i) => { if (Math.abs(p[0] - t) < Math.abs(pts[best]![0] - t)) best = i; }); setHover(best); }}
        onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); setHover((v) => Math.min(pts.length - 1, (v ?? -1) + 1)); } if (e.key === 'ArrowLeft') { e.preventDefault(); setHover((v) => Math.max(0, (v ?? pts.length) - 1)); } }}>
        <title id={`${id}-t`}>{`${label}, ${pts.length} readings from ${fmtT(x0)} to ${fmtT(x1)}, between ${num(Math.min(...pts.map((p) => p[1])), digits)} and ${num(Math.max(...pts.map((p) => p[1])), digits)} ${unit}. Arrow keys read each point.`}</title>
        {yt.map((v) => <g key={v}><line className="gridl" x1={P.l} x2={W - P.r} y1={Y(v)} y2={Y(v)} /><text x={P.l - 6} y={Y(v) + 4} textAnchor="end">{num(v, 0)}</text></g>)}
        <text x={P.l} y={H - 6}>{fmtT(x0)}</text><text x={W - P.r} y={H - 6} textAnchor="end">{fmtT(x1)}</text>
        <path d={area} fill="var(--series-1)" opacity="0.1" />
        <path d={d} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" />
        {thresholds?.map((t) => <g key={t.label}><line className="refl" x1={P.l} x2={W - P.r} y1={Y(t.y)} y2={Y(t.y)} /><text x={W - P.r - 4} y={Y(t.y) - 4} textAnchor="end">{t.label}</text></g>)}
        {h && <g><line className="xh" x1={X(h[0])} x2={X(h[0])} y1={P.t} y2={H - P.b} /><circle cx={X(h[0])} cy={Y(h[1])} r="4" fill="var(--series-1)" stroke="var(--surface)" strokeWidth="2" /></g>}
      </svg>
      <div className="readout" aria-live="polite">{h ? `${fmtT(h[0])}: ${num(h[1], digits)} ${unit}` : ''}</div>
      <TableToggle shown={table} onToggle={() => setTable((v) => !v)} />
      {table && <div className="table-view" tabIndex={0} role="region" aria-label={`${label} table`}><table className="t"><thead><tr><th>Time</th><th className="r">{unit}</th></tr></thead>
        <tbody>{pts.map((p) => <tr key={p[0]}><td>{fmtT(p[0])}</td><td className="r num">{num(p[1], digits)}</td></tr>)}</tbody></table></div>}
    </div>
  );
}
