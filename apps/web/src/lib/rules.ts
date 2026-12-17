/** Auto-authorization rule matching, as the server applies it, for the rule editor's dry test. Pure: unit-tested. */
import type { UnauthorizedOnu } from './types.ts';

export interface RuleMatch { olt_ids?: string[]; pon_port_ids?: string[]; sn_prefixes?: string[]; models?: string[] }

/** Same glob as the server's model matcher: * and ?, case-insensitive. */
export const globToRegExp = (g: string) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');

export function matches(r: { match: RuleMatch }, u: UnauthorizedOnu): boolean {
  const m = r.match;
  if (m.olt_ids?.length && !m.olt_ids.includes(u.olt_id)) return false;
  if (m.pon_port_ids?.length && !m.pon_port_ids.includes(u.pon_port_id)) return false;
  if (m.sn_prefixes?.length && !m.sn_prefixes.some((p) => (u.serial_number ?? '').toUpperCase().startsWith(p.toUpperCase()))) return false;
  if (m.models?.length && !(u.equipment_id != null && m.models.some((x) => globToRegExp(x).test(u.equipment_id!.trim())))) return false;
  return true;
}

export function describe(r: { match: RuleMatch }): string {
  const p: string[] = [];
  if (r.match.sn_prefixes?.length) p.push(`serial starts ${r.match.sn_prefixes.join(' or ')}`);
  if (r.match.models?.length) p.push(`model ${r.match.models.join(' or ')}`);
  if (r.match.olt_ids?.length) p.push(`${r.match.olt_ids.length} OLT(s)`);
  if (r.match.pon_port_ids?.length) p.push(`${r.match.pon_port_ids.length} PON port(s)`);
  return p.join('; ') || 'every discovered ONU';
}

