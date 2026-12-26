/**
 * The identity of a remote collector (FC-P10-012), used by both ends. A
 * collector has two key pairs: X25519 to receive sealed device credentials
 * (FC-P10-009) and Ed25519 to sign its requests. It enrolls both once with
 * its token; the core pins them, and from then on every request must carry
 * the token and a signature by the pinned key. A stolen token alone is then
 * refused, and cannot register a key of its own.
 *
 * The signature covers the collector, the endpoint, a timestamp and a digest
 * of the exact body bytes, so it holds through any TLS-terminating proxy
 * (cPanel, nginx, an ingress) without the proxy's help.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyFingerprint, newCollectorKeys, parseCollectorKeys, signWith, type CollectorKeys } from '../../platform/crypto.ts';

export { newCollectorKeys, parseCollectorKeys, type CollectorKeys };

/** The request header that carries the signature: `t=<unix ms>, s=<base64url Ed25519 signature>`. */
export const SIGNATURE_HEADER = 'fc-signature';
/** How far the collector's clock may be from the core's. */
export const MAX_SKEW_MS = 300_000;
/** The endpoints under /api/v1/collector/ a collector calls; each is signed with its own name. */
export type CollectorOp = 'enroll' | 'heartbeat' | 'traps' | 'calls/next' | 'calls/results';

/** What is signed. The body is the exact bytes sent (empty for none). */
export const signingString = (collectorId: string, op: CollectorOp, t: number, body: string | Buffer) =>
  `fibercore-collector-v1\n${collectorId}\n${op}\n${t}\n${createHash('sha256').update(body).digest('hex')}`;

export function signRequest(keys: CollectorKeys, collectorId: string, op: CollectorOp, body: string, now: number): string {
  return `t=${now}, s=${signWith(keys.signPrivateKey, signingString(collectorId, op, now, body))}`;
}

export function parseSignature(header: unknown): { t: number; s: string } | null {
  const m = /^t=(\d{1,16}), ?s=([A-Za-z0-9_-]{86})$/.exec(String(header ?? '').trim());
  return m ? { t: Number(m[1]), s: m[2]! } : null;
}

export const fingerprintOf = (keys: CollectorKeys) => keyFingerprint(keys.signPublicKey);

/**
 * The collector's keys: the configured ones (FC_COLLECTOR_KEY[_FILE], e.g. a
 * Kubernetes Secret), else FC_DATA_DIR/collector-key.json, created (0600) on
 * first start. A file from FiberCore before FC-P10-012 has only the X25519
 * pair; the signing pair is added to it, keeping the X25519 key.
 */
export function loadCollectorKeys(dataDir: string, configured: string | null): CollectorKeys {
  if (configured) return parseCollectorKeys(configured);
  const file = join(dataDir, 'collector-key.json');
  let old: Partial<CollectorKeys> | null = null;
  try { old = JSON.parse(readFileSync(file, 'utf8')) as Partial<CollectorKeys>; } catch { /* first start */ }
  if (old?.signPublicKey) return parseCollectorKeys(JSON.stringify(old));
  const fresh = newCollectorKeys();
  const keys = old?.publicKey && old.privateKey ? { ...fresh, publicKey: old.publicKey, privateKey: old.privateKey } : fresh;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(keys), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  return keys;
}
