/**
 * Cursor pagination (P4 §5.2): keyset cursors, base64url JSON with an HMAC so
 * clients cannot forge or edit them. The key is derived from the master key.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { Keyring } from './crypto.ts';
import { Problem } from './errors.ts';

export class Cursors {
  private readonly key: Buffer;
  constructor(master: Keyring) { this.key = Buffer.from(hkdfSync('sha256', master.current, Buffer.alloc(0), 'fibercore cursor v1', 32)); }

  encode(v: Record<string, unknown>): string {
    const body = Buffer.from(JSON.stringify(v)).toString('base64url');
    return `${body}.${createHmac('sha256', this.key).update(body).digest('base64url').slice(0, 22)}`;
  }

  decode<T extends Record<string, unknown>>(c: string | undefined): T | null {
    if (!c) return null;
    const [body, mac] = c.split('.');
    const want = body ? createHmac('sha256', this.key).update(body).digest('base64url').slice(0, 22) : '';
    if (!body || !mac || mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) throw new Problem('invalid_cursor');
    try { return JSON.parse(Buffer.from(body, 'base64url').toString()) as T; } catch { throw new Problem('invalid_cursor'); }
  }
}

export const LIMIT_SCHEMA = { type: 'integer', minimum: 1, maximum: 500, default: 50 } as const;
export const page = <T>(rows: T[], limit: number, cursorOf: (last: T) => string) =>
  ({ data: rows.slice(0, limit), page: { has_more: rows.length > limit, next_cursor: rows.length > limit ? cursorOf(rows[limit - 1]!) : null } });
