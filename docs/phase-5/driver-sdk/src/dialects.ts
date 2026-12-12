/**
 * Reference CLI dialects for the MVP vendors.
 *
 * ILLUSTRATIVE: patterns follow publicly documented CLI behaviour of Huawei
 * MA56xx/MA58xx and ZTE C3xx/C6xx OLTs. Each must be confirmed against
 * recorded fixtures from real devices (FC-P5-001 §10) before a family is
 * marked `certified`.
 */

import type { CliDialect } from './cli-session.ts';
import type { SafeCommand } from './types.ts';
import { cmd, int } from './tokens.ts';

const HOST = String.raw`[A-Za-z0-9][\w.\-]*`;

/** Logical mode helpers shared by planners and dialects. */
export const huaweiMode = {
  user: 'user',
  privileged: 'privileged',
  config: 'config',
  gpon: (frame: number, slot: number) => `interface gpon ${frame}/${slot}`,
} as const;

function huaweiLevel(mode: string): number {
  if (mode === 'user') return 0;
  if (mode === 'privileged') return 1;
  if (mode === 'config') return 2;
  if (mode.startsWith('interface ')) return 3;
  return -1;
}

export const huaweiDialect: CliDialect = {
  name: 'huawei-smartax',
  prompts: [
    // Most specific first.
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}\(config-if-gpon-(\d+)/(\d+)\)#`), mode: (m) => `interface gpon ${m[1]}/${m[2]}` },
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}\(config\)#`), mode: 'config' },
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}#`), mode: 'privileged' },
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}>`), mode: 'user' },
  ],
  pagers: [{ pattern: /---- More \( Press 'Q' to break \) ----/, answer: ' ' }],
  // Huawei asks for optional trailing parameters with "{ <cr>|... }:"; Enter accepts the defaults.
  auto_answers: [{ pattern: /\{ ?<cr>\|[^}\n]*\}:/, answer: '\n' }],
  confirmations: [{ pattern: /\(y\/n\)\[[yn]\]:/, yes: 'y', no: 'n' }],
  errors: [/^\s*% /m, /^\s*Failure:/m, /^\s*Error:/m],
  transition(from: string, to: string): readonly SafeCommand[] {
    const out: SafeCommand[] = [];
    let level = huaweiLevel(from);
    const target = huaweiLevel(to);
    if (level < 0) {
      // Unknown position: climb out to privileged first.
      out.push(cmd`quit`);
      level = 1;
    }
    // Leave an interface we do not want, or anything above the target.
    if (level === 3 && from !== to) {
      out.push(cmd`quit`);
      level = 2;
    }
    while (level > target) {
      out.push(cmd`quit`);
      level--;
    }
    if (level === 0 && target >= 1) {
      out.push(cmd`enable`);
      level = 1;
    }
    if (level === 1 && target >= 2) {
      out.push(cmd`config`);
      level = 2;
    }
    if (level === 2 && target === 3) {
      const m = /^interface gpon (\d+)\/(\d+)$/.exec(to);
      if (!m) throw new Error(`unknown Huawei mode ${to}`);
      out.push(cmd`interface gpon ${int(m[1]!, 0, 7, 'frame')}/${int(m[2]!, 0, 31, 'slot')}`);
    }
    return out;
  },
};

export const zteMode = {
  privileged: 'privileged',
  config: 'config',
  /** C300/C320 naming: gpon-olt_1/1/1. C600 uses gpon_olt-1/1/1. */
  ponInterface: (name: string) => `interface ${name}`,
  onuManagement: (name: string) => `pon-onu-mng ${name}`,
} as const;

function zteClass(mode: string): string {
  if (mode.startsWith('interface ')) return 'config-if';
  if (mode.startsWith('pon-onu-mng ')) return 'onu-mng';
  return mode;
}

export const zteDialect: CliDialect = {
  name: 'zte-zxa10',
  prompts: [
    // ZTE prompts do not name the interface, so classify() maps logical modes.
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}\(config-if[^)]*\)#`), mode: 'config-if' },
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}\(gpon-onu-mng[^)]*\)#`), mode: 'onu-mng' },
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}\(config\)#`), mode: 'config' },
    { pattern: new RegExp(String.raw`(?:^|\n)${HOST}#`), mode: 'privileged' },
  ],
  pagers: [{ pattern: /--More--/, answer: ' ' }],
  auto_answers: [],
  confirmations: [{ pattern: /\[yes\/no\]:?/, yes: 'yes', no: 'no' }],
  errors: [/^\s*%Error/m, /^\s*% Invalid input/m, /^\s*%Code \d+:/m],
  classify: zteClass,
  transition(from: string, to: string): readonly SafeCommand[] {
    if (from === to) return [];
    const out: SafeCommand[] = [];
    const fromCls = zteClass(from);
    const toCls = zteClass(to);
    let at: 'privileged' | 'config';
    if (fromCls === 'config-if' || fromCls === 'onu-mng') {
      if (toCls === 'privileged') {
        out.push(cmd`end`);
        at = 'privileged';
      } else {
        out.push(cmd`exit`);
        at = 'config';
      }
    } else if (fromCls === 'config') {
      at = 'config';
    } else if (fromCls === 'privileged') {
      at = 'privileged';
    } else {
      out.push(cmd`end`); // unknown position: return to privileged
      at = 'privileged';
    }
    if (to === 'privileged') {
      if (at === 'config') out.push(cmd`end`);
      return out;
    }
    if (at === 'privileged') out.push(cmd`configure terminal`);
    if (to === 'config') return out;
    const m = /^(interface|pon-onu-mng) (\S+)$/.exec(to);
    if (!m) throw new Error(`unknown ZTE mode ${to}`);
    out.push(m[1] === 'interface' ? cmd`interface ${zteName(m[2]!)}` : cmd`pon-onu-mng ${zteName(m[2]!)}`);
    return out;
  },
};

/** Validates a ZTE interface name such as gpon-olt_1/1/1 or gpon_onu-1/1/1:5. */
export function zteName(name: string) {
  const m = /^(gpon[-_](?:olt|onu)[-_])(\d+)\/(\d+)\/(\d+)(?::(\d+))?$/.exec(name);
  if (!m) throw new Error(`invalid ZTE interface name ${name}`);
  const base = cmd`${int(m[2]!, 0, 31, 'rack')}/${int(m[3]!, 0, 31, 'shelf/slot')}/${int(m[4]!, 0, 63, 'port')}`;
  const prefix = m[1] === 'gpon-olt_' || m[1] === 'gpon_olt-' || m[1] === 'gpon-onu_' || m[1] === 'gpon_onu-' ? m[1] : null;
  if (!prefix) throw new Error(`invalid ZTE interface prefix ${m[1]}`);
  // Prefix comes from a closed set, so it is a literal in effect.
  const literal = { 'gpon-olt_': cmd`gpon-olt_`, 'gpon_olt-': cmd`gpon_olt-`, 'gpon-onu_': cmd`gpon-onu_`, 'gpon_onu-': cmd`gpon_onu-` }[prefix];
  return m[5] !== undefined ? cmd`${literal}${base}:${int(m[5], 1, 256, 'onu')}` : cmd`${literal}${base}`;
}
