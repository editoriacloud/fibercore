/** Formatting and the reserved status language (FC-P6-001 §5.3, §5.7). Pure functions: unit-tested. */

export type Level = 'good' | 'warning' | 'serious' | 'critical' | 'neutral';

const MINUS = '\u2212';

/** Locale-aware number with a true minus sign. */
export function num(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n).replace('-', MINUS);
}

export function dbm(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : `${num(n, 1)} dBm`;
}

export function pct(n: number | null | undefined, digits = 1): string {
  return n === null || n === undefined ? '—' : `${num(n, digits)} %`;
}

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${num(v, i ? 1 : 0)} ${u[i]}`;
}

/** "3 min ago", "in 2 h"; absolute local time for anything over a week. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const s = Math.round((t - now) / 1000);
  const a = Math.abs(s);
  if (a > 7 * 86400) return dateTime(iso);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
  if (a < 45) return rtf.format(0, 'second');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${num(s, 1)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${Math.round(s % 60)} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** ONU operational state → reserved level + label. Power off (dying gasp) is neutral on purpose (§5.3). */
export const ONU_STATE: Record<string, { level: Level; label: string }> = {
  online: { level: 'good', label: 'Online' },
  offline: { level: 'serious', label: 'Offline' },
  los: { level: 'critical', label: 'LOS' },
  dying_gasp: { level: 'neutral', label: 'Power off' },
  power_off: { level: 'neutral', label: 'Power off' },
  disabled: { level: 'neutral', label: 'Disabled' },
  unauthorized: { level: 'warning', label: 'Unauthorized' },
  unknown: { level: 'neutral', label: 'Unknown' },
};

export function onuState(s: string | null | undefined) {
  return ONU_STATE[s ?? 'unknown'] ?? { level: 'neutral' as Level, label: s ?? 'Unknown' };
}

export const SEVERITY: Record<string, { level: Level; label: string }> = {
  critical: { level: 'critical', label: 'Critical' },
  major: { level: 'serious', label: 'Major' },
  minor: { level: 'warning', label: 'Minor' },
  warning: { level: 'neutral', label: 'Warning' },
  info: { level: 'neutral', label: 'Info' },
  cleared: { level: 'good', label: 'Cleared' },
};

export const SIGNAL: Record<string, { level: Level; label: string }> = {
  ok: { level: 'good', label: 'Good' },
  warning: { level: 'warning', label: 'Weak' },
  critical: { level: 'critical', label: 'Critical' },
  overload: { level: 'serious', label: 'Overload' },
  unknown: { level: 'neutral', label: 'No reading' },
};

/** Fallback banding when the server did not classify (tenant thresholds win; these are the defaults). */
export function signalLevel(rx: number | null | undefined, given?: string | null): string {
  if (given) return given;
  if (rx === null || rx === undefined) return 'unknown';
  if (rx >= -8) return 'overload';
  if (rx <= -27) return 'critical';
  if (rx <= -25) return 'warning';
  return 'ok';
}

export const JOB_STATUS: Record<string, { level: Level; label: string }> = {
  queued: { level: 'neutral', label: 'Queued' },
  running: { level: 'warning', label: 'Running' },
  succeeded: { level: 'good', label: 'Succeeded' },
  succeeded_with_warnings: { level: 'warning', label: 'Succeeded with warnings' },
  failed: { level: 'critical', label: 'Failed' },
  rolled_back: { level: 'serious', label: 'Rolled back' },
  cancelled: { level: 'neutral', label: 'Cancelled' },
  dead: { level: 'critical', label: 'Failed' },
};

export function jobStatus(s: string) {
  return JOB_STATUS[s] ?? { level: 'neutral' as Level, label: s.replace(/_/g, ' ') };
}

export const JOB_DONE = new Set(['succeeded', 'succeeded_with_warnings', 'failed', 'rolled_back', 'cancelled', 'dead']);

/** "olt.sync" → "OLT sync" */
export function jobKind(k: string): string {
  const words = k.split(/[._]/).map((w) => (['olt', 'onu', 'pon', 'odn', 'db'].includes(w) ? w.toUpperCase() : w));
  const s = words.join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}
