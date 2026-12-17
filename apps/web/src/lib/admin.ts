/** Pure helpers for the administration screens (FC-P9-003). Unit-tested. */

/** Group permissions by family (the part before the colon), families and keys sorted. */
export function groupPermissions<T extends { key: string }>(all: readonly T[]): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const p of all) { const f = p.key.split(':')[0]!; m.set(f, [...(m.get(f) ?? []), p]); }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([f, xs]) => [f, [...xs].sort((a, b) => a.key.localeCompare(b.key))]);
}

/** Compress a scope list for display: whole families become `family:*` when every key of the family is present. */
export function summariseScopes(scopes: readonly string[], all: readonly { key: string }[]): string[] {
  const have = new Set(scopes);
  const out: string[] = [];
  for (const [fam, items] of groupPermissions(all)) {
    if (have.has(`${fam}:*`) || items.every((i) => have.has(i.key))) out.push(`${fam}:*`);
    else items.filter((i) => have.has(i.key)).forEach((i) => out.push(i.key));
  }
  return out;
}

/** Parse a comma- or whitespace-separated list of CIDR blocks; returns the bad entries too. Loose check: the server validates. */
export function parseCidrs(text: string): { ok: string[]; bad: string[] } {
  const items = text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const v4 = /^(\d{1,3})(\.\d{1,3}){3}(\/(\d|[12]\d|3[0-2]))?$/;
  const v6 = /^[0-9a-f:]+:[0-9a-f:]*(\/(\d|[1-9]\d|1[01]\d|12[0-8]))?$/i;
  const ok: string[] = [], bad: string[] = [];
  for (const s of items) {
    const good = v4.test(s) ? s.split('/')[0]!.split('.').every((o) => Number(o) <= 255) : v6.test(s);
    (good ? ok : bad).push(s);
  }
  return { ok, bad };
}

/** Webhook URL check matching the server's rules closely enough for instant feedback. */
export function webhookUrlProblem(url: string, allowHttp: boolean): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return 'Not a valid URL.'; }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return allowHttp ? 'Use http or https.' : 'Use https (plain http needs "Allow http").';
  if (u.username || u.password) return 'Do not put credentials in the URL; receivers check the signature instead.';
  if (u.hostname === 'localhost' || u.hostname.endsWith('.localhost')) return 'A local host name is not allowed.';
  return null;
}

/** Event-type pattern selection: a family glob (`onu.*`) covers its members; returns what to show as selected. */
export function eventSelection(selected: readonly string[], type: string): 'on' | 'via-glob' | 'off' {
  if (selected.includes(type)) return 'on';
  const fam = type.split('.')[0];
  return selected.includes(`${fam}.*`) || selected.includes('*') ? 'via-glob' : 'off';
}

export interface AuditSearch { action?: string; outcome?: string; actor_type?: string; from?: string; to?: string }

/** URL search (dates as YYYY-MM-DD, local time) → API query (instants); a day range includes the whole `to` day. */
export function auditFilters(s: AuditSearch): Record<string, string> {
  const q: Record<string, string> = {};
  if (s.action && /^[a-z0-9_.]+\*?$/.test(s.action)) q.action = s.action;
  if (s.outcome) q.outcome = s.outcome;
  if (s.actor_type) q.actor_type = s.actor_type;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (s.from && day.test(s.from)) q.from = new Date(`${s.from}T00:00:00`).toISOString();
  if (s.to && day.test(s.to)) q.to = new Date(new Date(`${s.to}T00:00:00`).getTime() + 86400_000).toISOString();
  return q;
}

/** Value for an <input type="datetime-local"> in the browser's time zone. */
export function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Group a base32 TOTP secret in fours so it can be typed into an authenticator app. */
export const groupSecret = (s: string) => s.replace(/(.{4})/g, '$1 ').trim();

/** "Chrome on Windows"-style label from a user agent; falls back to the raw string. */
export function device(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl\//.test(ua) ? 'curl' : null;
  const o = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null;
  return b ? `${b}${o ? ` on ${o}` : ''}` : ua.slice(0, 60);
}
