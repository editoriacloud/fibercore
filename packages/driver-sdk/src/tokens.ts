/**
 * Injection-safe command building.
 *
 * Every value that reaches a device CLI goes through a validator that returns
 * a SafeToken. The `cmd` tagged template accepts only SafeTokens (or other
 * SafeCommands) as interpolations, so `cmd\`ont add ${userInput}\`` does not
 * compile, and if forced at runtime it throws.
 *
 * Validators are deliberately strict: a value that cannot be represented
 * safely is rejected, never escaped. That covers newlines, `;`, `|`, quotes
 * and control characters, which CLIs treat as command separators or which
 * change parsing.
 */

import type { SafeCommand } from './types.ts';
import { DriverError } from './types.ts';

const TOKEN = Symbol('fibercore.safe-token');
const COMMAND = Symbol('fibercore.safe-command');

export interface SafeToken {
  readonly [TOKEN]: true;
  readonly text: string;
}

function token(text: string): SafeToken {
  return Object.freeze({ [TOKEN]: true as const, text });
}

function reject(what: string, value: unknown, why: string): never {
  throw new DriverError('invalid_parameter', `${what} rejected: ${why}`, {
    retryable: false,
    // Truncate and JSON-encode so control characters stay visible in logs.
    detail: { parameter: what, value: JSON.stringify(String(value)).slice(0, 80) },
  });
}

export function isSafeToken(v: unknown): v is SafeToken {
  return typeof v === 'object' && v !== null && (v as Record<symbol, unknown>)[TOKEN] === true;
}

export function isSafeCommand(v: unknown): v is SafeCommand {
  return typeof v === 'object' && v !== null && (v as unknown as Record<symbol, unknown>)[COMMAND] === true;
}

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

/** Integer within an inclusive range. Accepts numbers or canonical decimal strings. */
export function int(value: number | string, min: number, max: number, what = 'integer'): SafeToken {
  const n = typeof value === 'string' && /^(0|[1-9][0-9]{0,9})$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) reject(what, value, 'not an integer');
  if (n < min || n > max) reject(what, value, `out of range ${min}..${max}`);
  return token(String(n));
}

export function vlan(value: number | string): SafeToken {
  return int(value, 1, 4094, 'vlan');
}

/**
 * GPON/EPON ONU serial: 4 printable vendor characters + 8 hex digits
 * (e.g. HWTC1A2B3C4D), the 16-hex-digit form (485754431A2B3C4D), or a MAC
 * for EPON. Returned normalised to upper case.
 */
export function serial(value: string): SafeToken {
  if (typeof value !== 'string') reject('serial', value, 'not a string');
  const v = value.trim().toUpperCase();
  if (/^[A-Z0-9]{4}[0-9A-F]{8}$/.test(v) || /^[0-9A-F]{16}$/.test(v)) return token(v);
  if (/^[0-9A-F]{2}([:-]?[0-9A-F]{2}){5}$/.test(v)) return token(v.replace(/[:-]/g, ''));
  return reject('serial', value, 'not a GPON serial or EPON MAC');
}

/** Identifier such as a profile or ONU-type name. No spaces, no quotes. */
export function ident(value: string, what = 'identifier', maxLen = 64): SafeToken {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) reject(what, value, `length must be 1..${maxLen}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.\-/]*$/.test(value)) reject(what, value, 'only letters, digits and _ . - / allowed');
  return token(value);
}

/**
 * Free text the device stores as a description. Only a conservative charset
 * passes (no quotes, no `?`, which opens context help on many CLIs, and no
 * control characters). Returned wrapped in double quotes.
 */
export function description(value: string, maxLen = 64): SafeToken {
  if (typeof value !== 'string') reject('description', value, 'not a string');
  if (value.length > maxLen) reject('description', value, `longer than ${maxLen}`);
  if (!/^[A-Za-z0-9 _.,:@#()+\-/]*$/.test(value)) reject('description', value, 'contains characters outside the allowed set');
  return token(`"${value}"`);
}

/** Device password / LOID: printable ASCII without spaces or quotes. */
export function secret(value: string, what = 'secret', maxLen = 24): SafeToken {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) reject(what, '[redacted]', `length must be 1..${maxLen}`);
  if (!/^[\x21\x23-\x26\x28-\x3E\x40-\x7E]+$/.test(value)) reject(what, '[redacted]', 'contains disallowed characters');
  return token(value);
}

/** One of a fixed set of keywords. */
export function oneOf<T extends string>(value: string, allowed: readonly T[], what = 'keyword'): SafeToken {
  if (!(allowed as readonly string[]).includes(value)) reject(what, value, `must be one of ${allowed.join(', ')}`);
  return token(value);
}

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

/**
 * Builds a command from literal text and SafeTokens. Literal parts written by
 * driver authors are also checked for line breaks, so one SafeCommand is
 * always exactly one command line.
 */
export function cmd(strings: TemplateStringsArray, ...values: readonly (SafeToken | SafeCommand)[]): SafeCommand {
  let text = strings[0] ?? '';
  values.forEach((v, i) => {
    if (isSafeToken(v)) text += v.text;
    else if (isSafeCommand(v)) text += v.text;
    else reject('cmd interpolation', v, 'only SafeToken values may be interpolated');
    text += strings[i + 1] ?? '';
  });
  if (/[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(text)) reject('cmd', text, 'command contains a line break or control character');
  return Object.freeze({ [COMMAND]: true, text }) as unknown as SafeCommand;
}

/**
 * Rebuilds a SafeCommand that was built with `cmd` in another process and
 * carried here as text (a remote collector runs commands the core built,
 * FC-P10-009). The one-line rule is checked again; nothing else can be.
 */
export function relayedCommand(text: string): SafeCommand {
  if (typeof text !== 'string' || text.length === 0 || text.length > 4096) reject('relayed command', text, 'length must be 1..4096');
  if (/[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(text)) reject('relayed command', text, 'command contains a line break or control character');
  return Object.freeze({ [COMMAND]: true, text }) as unknown as SafeCommand;
}

/** Redacts secret-bearing commands for logs and audit records. */
export function redact(command: SafeCommand, secrets: readonly SafeToken[]): string {
  let out = command.text;
  for (const s of secrets) if (s.text.length > 0) out = out.split(s.text).join('******');
  return out;
}
