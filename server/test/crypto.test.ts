import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, open, rewrap, keyId, hashPassword, verifyPassword } from '../src/platform/crypto.ts';

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const ring = (...ks: Buffer[]) => new Map(ks.map((k) => [keyId(k), k]));

test('seal/open round trip; ciphertext differs every time', () => {
  const a = seal(k1, 'olt-secret', 'olt:1:password');
  const b = seal(k1, 'olt-secret', 'olt:1:password');
  assert.notEqual(a.ct, b.ct);
  assert.notEqual(a.wk, b.wk);
  assert.equal(open(ring(k1), a, 'olt:1:password'), 'olt-secret');
  assert.ok(!JSON.stringify(a).includes('olt-secret'));
});

test('context is bound: a secret moved to another row does not open', () => {
  const s = seal(k1, 'x', 'olt:1:password');
  assert.throws(() => open(ring(k1), s, 'olt:2:password'));
});

test('tampering is detected', () => {
  const s = seal(k1, 'hello', 'c');
  const ct = Buffer.from(s.ct, 'base64'); ct[0]! ^= 1;
  assert.throws(() => open(ring(k1), { ...s, ct: ct.toString('base64') }, 'c'));
  assert.throws(() => open(ring(k1), { ...s, tag: Buffer.alloc(16).toString('base64') }, 'c'));
});

test('unknown key id gives a clear error', () => {
  assert.throws(() => open(ring(k2), seal(k1, 'x', 'c'), 'c'), /key/i);
});

test('rewrap moves to a new master key without touching the data ciphertext', () => {
  const s = seal(k1, 'rotate me', 'c');
  const r = rewrap(k1, k2, s, 'c');
  assert.equal(r.ct, s.ct);
  assert.equal(r.kid, keyId(k2));
  assert.equal(open(ring(k2), r, 'c'), 'rotate me');
  assert.throws(() => open(ring(k1), r, 'c'));
});

test('scrypt password hash verifies and rejects', async () => {
  const h = await hashPassword('correct horse battery');
  assert.match(h, /^scrypt\$17\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery', h), true);
  assert.equal(await verifyPassword('correct horse batterz', h), false);
  assert.notEqual(await hashPassword('correct horse battery'), h);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});
