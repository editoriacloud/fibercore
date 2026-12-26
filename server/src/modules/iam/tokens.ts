/**
 * EdDSA (Ed25519) access tokens (D28) with node:crypto only (D43, D49).
 * Signing keys live in iam.signing_key, private halves sealed with the master
 * key; every process loads them, so any process can verify any token. Keys
 * rotate every 90 days; old keys keep verifying until their tokens expired.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';

/** AAD context of the sealed value (crypto.seal); also used by master-key rotation. */
export const signingKeyContext = (id: string) => `iam.signing_key:${id}`;

export interface AccessClaims {
  iss: string; aud: string; sub: string; tid: string; typ: 'user'; sid: string;
  amr: string[]; iat: number; exp: number; jti: string; rst?: 'mfa_enrolment' | 'password_change';
}

export class TokenError extends Error {
  readonly expired: boolean;
  constructor(msg: string, expired = false) { super(msg); this.name = 'TokenError'; this.expired = expired; }
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const LEEWAY_S = 30;

interface Key { kid: string; pub: KeyObject; priv: KeyObject | null; signUntil: number; expiresAt: number; jwk: Record<string, string> }

export interface TokenOptions { readonly issuer: string; readonly ttlSeconds?: number; readonly rotateDays?: number }

export class SigningKeys {
  private keys = new Map<string, Key>();
  private loadedAt = 0;
  private lastMissReload = 0;
  private readonly db: Database;
  private readonly master: Keyring;
  readonly issuer: string;
  readonly ttl: number;
  private readonly rotateMs: number;

  constructor(db: Database, master: Keyring, o: TokenOptions) {
    this.db = db; this.master = master; this.issuer = o.issuer; this.ttl = o.ttlSeconds ?? 900; this.rotateMs = (o.rotateDays ?? 90) * 86_400_000;
  }

  /** Load keys; create one if none can sign. Safe in many processes at once. */
  async ensure(): Promise<void> {
    await this.load();
    if (!this.signingKey()) {
      await this.create();
      await this.load();
    }
  }

  private async load() {
    const rows = await this.db.system(async (tx) => (await sql<{ kid: string; public_jwk: Record<string, string>; private_key_sealed: Sealed; sign_until: Date; expires_at: Date }>`
      SELECT kid, public_jwk, private_key_sealed, sign_until, expires_at FROM iam.signing_key WHERE expires_at > now()`.execute(tx)).rows);
    const next = new Map<string, Key>();
    for (const r of rows) {
      const pub = createPublicKey({ key: r.public_jwk, format: 'jwk' });
      let priv: KeyObject | null = null;
      try { priv = createPrivateKey({ key: Buffer.from(this.master.open(r.private_key_sealed, signingKeyContext(r.kid)), 'base64'), format: 'der', type: 'pkcs8' }); } catch { priv = null; /* sealed with a master key no longer held: verify-only */ }
      next.set(r.kid, { kid: r.kid, pub, priv, signUntil: r.sign_until.getTime(), expiresAt: r.expires_at.getTime(), jwk: r.public_jwk });
    }
    this.keys = next;
    this.loadedAt = Date.now();
  }

  private async create() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const kid = b64u(randomBytes(9));
    const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, string>), kid, alg: 'EdDSA', use: 'sig' };
    const sealed = this.master.seal((privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'), signingKeyContext(kid));
    const signUntil = new Date(Date.now() + this.rotateMs);
    const expiresAt = new Date(signUntil.getTime() + this.ttl * 1000 + 86_400_000);
    await this.db.system((tx) => sql`INSERT INTO iam.signing_key (kid, public_jwk, private_key_sealed, sign_until, expires_at)
      VALUES (${kid}, ${JSON.stringify(jwk)}::jsonb, ${JSON.stringify(sealed)}::jsonb, ${signUntil}, ${expiresAt})`.execute(tx));
  }

  /** Newest key that may still sign and whose private half we can open. */
  private signingKey(): Key | null {
    const now = Date.now();
    let best: Key | null = null;
    for (const k of this.keys.values()) if (k.priv && k.signUntil > now && (!best || k.signUntil > best.signUntil)) best = k;
    return best;
  }

  /** Reload periodically (keys made by other processes, rotation). */
  async maintain(): Promise<void> {
    if (Date.now() - this.loadedAt > 300_000 || !this.signingKey()) await this.ensure();
  }

  sign(c: Omit<AccessClaims, 'iss' | 'aud' | 'iat' | 'exp' | 'jti'>): { token: string; expiresIn: number } {
    const k = this.signingKey();
    if (!k) throw new Error('no signing key available');
    const now = Math.floor(Date.now() / 1000);
    const claims: AccessClaims = { iss: this.issuer, aud: 'fibercore', iat: now, exp: now + this.ttl, jti: b64u(randomBytes(12)), ...c };
    const head = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: k.kid }));
    const body = b64u(JSON.stringify(claims));
    const sig = edSign(null, Buffer.from(`${head}.${body}`), k.priv!);
    return { token: `${head}.${body}.${b64u(sig)}`, expiresIn: this.ttl };
  }

  async verify(token: string): Promise<AccessClaims> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new TokenError('malformed token');
    let head: { alg?: string; kid?: string }; let claims: AccessClaims;
    try { head = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString()); claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()); } catch { throw new TokenError('malformed token'); }
    if (head.alg !== 'EdDSA' || typeof head.kid !== 'string') throw new TokenError('unsupported token algorithm'); // no "none", no HS256 confusion
    let k = this.keys.get(head.kid);
    if (!k && Date.now() - this.lastMissReload > 10_000) { this.lastMissReload = Date.now(); await this.load(); k = this.keys.get(head.kid); }
    if (!k) throw new TokenError('unknown signing key');
    if (!edVerify(null, Buffer.from(`${parts[0]}.${parts[1]}`), k.pub, Buffer.from(parts[2]!, 'base64url'))) throw new TokenError('bad signature');
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== this.issuer || claims.aud !== 'fibercore' || claims.typ !== 'user') throw new TokenError('token not issued for this service');
    if (typeof claims.exp !== 'number' || claims.exp + LEEWAY_S < now) throw new TokenError('token expired', true);
    if (typeof claims.iat !== 'number' || claims.iat - LEEWAY_S > now) throw new TokenError('token issued in the future');
    if (typeof claims.sub !== 'string' || typeof claims.tid !== 'string' || typeof claims.sid !== 'string') throw new TokenError('malformed token');
    return claims;
  }

  /** Public keys for /.well-known/jwks.json. */
  jwks() { return { keys: [...this.keys.values()].map((k) => k.jwk) }; }
}
