/**
 * Envelope encryption for stored secrets (device credentials, webhook
 * secrets; NFR-SEC-002) and password hashing, using only node:crypto
 * (no native addons: NFR-PORT-004).
 *
 * Each value gets a fresh 256-bit data key; the data key is wrapped with the
 * master key (FC_MASTER_KEY). Key rotation re-wraps data keys only
 * (FR-SYS-007), so ciphertexts never need re-encrypting.
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string | Buffer, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export interface Sealed { v: 1; kid: string; iv: string; tag: string; wk: string; wiv: string; wtag: string; ct: string }

/** Key id = first 8 hex chars of SHA-256(master key): identifies which key wrapped a value. */
export const keyId = (master: Buffer) => createHash('sha256').update(master).digest('hex').slice(0, 8);

function gcm(key: Buffer, data: Buffer, aad: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(data), c.final()]);
  return { iv, ct, tag: c.getAuthTag() };
}
function ungcm(key: Buffer, iv: Buffer, ct: Buffer, tag: Buffer, aad: string) {
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

/** `context` (e.g. "inv.credential_set:<id>") is bound as AAD so a ciphertext can't be moved to another row. */
export function seal(master: Buffer, plaintext: string, context: string): Sealed {
  const dk = randomBytes(32);
  const body = gcm(dk, Buffer.from(plaintext, 'utf8'), context);
  const wrap = gcm(master, dk, `wrap:${context}`);
  const b = (x: Buffer) => x.toString('base64');
  return { v: 1, kid: keyId(master), iv: b(body.iv), tag: b(body.tag), ct: b(body.ct), wk: b(wrap.ct), wiv: b(wrap.iv), wtag: b(wrap.tag) };
}

export function open(keys: ReadonlyMap<string, Buffer>, s: Sealed, context: string): string {
  const master = keys.get(s.kid);
  if (!master) throw new Error(`no master key with id ${s.kid}`);
  const b = (x: string) => Buffer.from(x, 'base64');
  const dk = ungcm(master, b(s.wiv), b(s.wk), b(s.wtag), `wrap:${context}`);
  return ungcm(dk, b(s.iv), b(s.ct), b(s.tag), context).toString('utf8');
}

/** Re-wrap the data key under a new master key (rotation); the body is untouched. */
export function rewrap(oldMaster: Buffer, newMaster: Buffer, s: Sealed, context: string): Sealed {
  const b = (x: string) => Buffer.from(x, 'base64');
  const dk = ungcm(oldMaster, b(s.wiv), b(s.wk), b(s.wtag), `wrap:${context}`);
  const wrap = gcm(newMaster, dk, `wrap:${context}`);
  return { ...s, kid: keyId(newMaster), wk: wrap.ct.toString('base64'), wiv: wrap.iv.toString('base64'), wtag: wrap.tag.toString('base64') };
}

// scrypt N=2^17, r=8, p=1 (OWASP password storage guidance); ~128 MiB, so the cost is real.
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$17$8$1$${salt.toString('base64')}$${h.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const h = await scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, { N: 2 ** Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return timingSafeEqual(h, expected);
}
