/**
 * Envelope encryption for stored secrets (device credentials, webhook
 * secrets; NFR-SEC-002) and password hashing, using only node:crypto
 * (no native addons: NFR-PORT-004).
 *
 * Each value gets a fresh 256-bit data key; the data key is wrapped with the
 * master key (FC_MASTER_KEY). Key rotation re-wraps data keys only
 * (FR-SYS-007), so ciphertexts never need re-encrypting.
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, timingSafeEqual, createHash, generateKeyPairSync, createPublicKey, createPrivateKey, diffieHellman, hkdfSync, sign as edSign, verify as edVerify } from 'node:crypto';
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

/**
 * The master keys this process holds (FC-P10-013): `current` seals, and every
 * key in the ring (current plus FC_MASTER_KEY_PREVIOUS) opens. One type for
 * every sealed value, so a rotation needs no change at any call site.
 */
export class Keyring {
  readonly current: Buffer;
  readonly kid: string;
  readonly keys: ReadonlyMap<string, Buffer>;
  constructor(current: Buffer, previous: readonly Buffer[] = []) {
    this.current = current;
    this.kid = keyId(current);
    this.keys = new Map([...previous.map((k) => [keyId(k), k] as const), [this.kid, current] as const]);
  }
  /** Key ids, current first. */
  get kids(): string[] { return [this.kid, ...[...this.keys.keys()].filter((k) => k !== this.kid)]; }
  seal(plaintext: string, context: string): Sealed { return seal(this.current, plaintext, context); }
  open(s: Sealed, context: string): string { return open(this.keys, s, context); }
  /** The value re-wrapped under the current key, or null when it already is. Throws when no key in the ring opens it. */
  rewrap(s: Sealed, context: string): Sealed | null {
    if (s.kid === this.kid) return null;
    const old = this.keys.get(s.kid);
    if (!old) throw new Error(`no master key with id ${s.kid}`);
    return rewrap(old, this.current, s, context);
  }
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

// ---------------------------------------------------------------------------
// Sealing to a public key (FC-P10-009): device credentials for a job that runs
// through a remote collector are encrypted to that collector's X25519 key, so
// they are readable only there: not in the call queue, not by a proxy that
// ends TLS. A fresh ephemeral key per value; HKDF-SHA256; AES-256-GCM with the
// caller's context as associated data.
// ---------------------------------------------------------------------------

export interface SealedTo { v: 1; epk: string; iv: string; tag: string; ct: string }

/** A new X25519 key pair: the public key as base64 SPKI DER, the private key as base64 PKCS#8 DER. */
export function newBoxKeyPair(): { publicKey: string; privateKey: string } {
  const k = generateKeyPairSync('x25519');
  return { publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey: k.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') };
}

const boxKey = (shared: Buffer, epk: Buffer, context: string) => Buffer.from(hkdfSync('sha256', shared, epk, `fibercore sealed-to v1 ${context}`, 32));

/** Encrypt to the holder of the private key matching `publicKey` (base64 SPKI). */
export function sealTo(publicKey: string, plaintext: string, context: string): SealedTo {
  const pub = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  if (pub.asymmetricKeyType !== 'x25519') throw new Error('not an X25519 public key');
  const eph = generateKeyPairSync('x25519');
  const epk = eph.publicKey.export({ type: 'spki', format: 'der' });
  const key = boxKey(diffieHellman({ privateKey: eph.privateKey, publicKey: pub }), epk, context);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(context));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { v: 1, epk: epk.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

/** Decrypt a value sealed with sealTo; throws if the key or context is wrong or it was changed. */
export function openFrom(privateKey: string, s: SealedTo, context: string): string {
  const priv = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const epk = Buffer.from(s.epk, 'base64');
  const key = boxKey(diffieHellman({ privateKey: priv, publicKey: createPublicKey({ key: epk, format: 'der', type: 'spki' }) }), epk, context);
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(s.ct, 'base64')), d.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// Ed25519 signatures (FC-P10-012): a remote collector proves on every request
// that it holds the private key the core pinned when it enrolled.
// ---------------------------------------------------------------------------

/** A new Ed25519 key pair, in the same encodings as newBoxKeyPair. */
export function newSigningKeyPair(): { publicKey: string; privateKey: string } {
  const k = generateKeyPairSync('ed25519');
  return { publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey: k.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') };
}

/** Parse a base64 SPKI public key of the given type; null if it is anything else. */
export function publicKeyOf(publicKey: string, type: 'ed25519' | 'x25519') {
  try {
    const k = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    return k.asymmetricKeyType === type ? k : null;
  } catch { return null; }
}

/** Sign with an Ed25519 private key (base64 PKCS#8); the signature is base64url. */
export function signWith(privateKey: string, data: string): string {
  return edSign(null, Buffer.from(data), createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' })).toString('base64url');
}

/** Verify an Ed25519 signature made by signWith; false for a wrong key type, a bad encoding or a bad signature. */
export function verifyWith(publicKey: string, data: string, signature: string): boolean {
  const k = publicKeyOf(publicKey, 'ed25519');
  if (!k || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  return edVerify(null, Buffer.from(data), k, Buffer.from(signature, 'base64url'));
}

/** An SSH-style fingerprint of a public key: SHA256: and the unpadded base64 digest of its SPKI DER. */
export const keyFingerprint = (publicKey: string) => `SHA256:${createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('base64').replace(/=+$/, '')}`;

/** A remote collector's two key pairs (FC-P10-012): X25519 for sealed credentials, Ed25519 for signed requests. */
export interface CollectorKeys {
  /** X25519, base64 SPKI DER: device credentials are sealed to it. */
  publicKey: string;
  privateKey: string;
  /** Ed25519, base64 SPKI DER: requests are signed with it. */
  signPublicKey: string;
  signPrivateKey: string;
}

/** Validate a key file's content (JSON with the four keys); throws with a reason. */
export function parseCollectorKeys(text: string): CollectorKeys {
  let k: Partial<CollectorKeys>;
  try { k = JSON.parse(text) as Partial<CollectorKeys>; } catch { throw new Error('is not JSON'); }
  for (const f of ['publicKey', 'privateKey', 'signPublicKey', 'signPrivateKey'] as const) if (typeof k[f] !== 'string' || !k[f]) throw new Error(`has no ${f}`);
  if (!publicKeyOf(k.publicKey!, 'x25519')) throw new Error('publicKey is not an X25519 key');
  if (!publicKeyOf(k.signPublicKey!, 'ed25519')) throw new Error('signPublicKey is not an Ed25519 key');
  return k as CollectorKeys;
}

export const newCollectorKeys = (): CollectorKeys => {
  const box = newBoxKeyPair(), sig = newSigningKeyPair();
  return { publicKey: box.publicKey, privateKey: box.privateKey, signPublicKey: sig.publicKey, signPrivateKey: sig.privateKey };
};
