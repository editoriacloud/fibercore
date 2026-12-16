/**
 * Password policy (FR-IAM-011) and bounded hashing. scrypt costs ~128 MiB per
 * hash (D49), so concurrent hashes are limited per process: on a 1 GB cPanel
 * plan unbounded parallel logins would exhaust memory. Excess requests wait
 * in a short queue; a full queue answers 429.
 */
import { hashPassword, verifyPassword } from '../../platform/crypto.ts';
import { Problem } from '../../platform/errors.ts';

const COMMON = new Set(['password', 'password1', 'password123', '123456789012', 'qwertyuiop12', 'letmein12345', 'welcome12345', 'administrator', 'fibercore123', 'changeme1234']);

export function passwordProblems(pw: string, context: { email?: string; name?: string } = {}): string[] {
  const p: string[] = [];
  if (pw.length < 12) p.push('must be at least 12 characters');
  if (pw.length > 1024) p.push('must be at most 1024 characters');
  const lower = pw.toLowerCase();
  if (COMMON.has(lower)) p.push('is too common');
  if (/^(.)\1+$/.test(pw)) p.push('must not be one repeated character');
  if (context.email && lower.includes(context.email.toLowerCase().split('@')[0]!) && context.email.split('@')[0]!.length >= 4) p.push('must not contain your email name');
  return p;
}

export function assertPasswordOk(pw: string, context: { email?: string } = {}, field = '/password') {
  const p = passwordProblems(pw, context);
  if (p.length) throw new Problem('validation_failed', `The password ${p.join(', ')}.`, { errors: p.map((m) => ({ path: field, code: 'password_policy', message: m })) });
}

export class Hasher {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  private readonly max: number;
  private readonly maxQueue: number;
  // A real hash of a random value: unknown accounts cost the same time as known ones.
  private dummy: Promise<string> | null = null;
  constructor(max = 2, maxQueue = 50) { this.max = max; this.maxQueue = maxQueue; }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      if (this.queue.length >= this.maxQueue) throw new Problem('rate_limited', 'Too many sign-in attempts are being processed. Try again in a moment.', { retry_after: 2 });
      await new Promise<void>((r) => this.queue.push(r));
    }
    this.active++;
    try { return await fn(); } finally { this.active--; this.queue.shift()?.(); }
  }

  hash(pw: string) { return this.slot(() => hashPassword(pw)); }
  verify(pw: string, stored: string | null): Promise<boolean> {
    if (!stored) { this.dummy ??= hashPassword(String(Math.random())); return this.dummy.then((d) => this.slot(() => verifyPassword(pw, d))).then(() => false); }
    return this.slot(() => verifyPassword(pw, stored));
  }
}
