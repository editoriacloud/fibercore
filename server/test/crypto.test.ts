import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, open, rewrap, keyId, hashPassword, verifyPassword, newBoxKeyPair, sealTo, openFrom } from '../src/platform/crypto.ts';
import { decodeError, decodeVarbind, encodeError, encodeVarbind } from '../src/modules/collector/wire.ts';
import { DriverError } from '../src/modules/drivers/sdk.ts';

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

test('sealTo/openFrom: only the key holder, with the same context, opens it', () => {
  const a = newBoxKeyPair(), b = newBoxKeyPair();
  const s1 = sealTo(a.publicKey, '{"password":"x"}', 'c1:s1');
  const s2 = sealTo(a.publicKey, '{"password":"x"}', 'c1:s1');
  assert.notEqual(s1.epk, s2.epk, 'a fresh ephemeral key every time');
  assert.doesNotMatch(JSON.stringify(s1), /password/);
  assert.equal(openFrom(a.privateKey, s1, 'c1:s1'), '{"password":"x"}');
  assert.throws(() => openFrom(a.privateKey, s1, 'c1:s2'));
  assert.throws(() => openFrom(b.privateKey, s1, 'c1:s1'));
  assert.throws(() => openFrom(a.privateKey, { ...s1, ct: Buffer.from('tampered').toString('base64') }, 'c1:s1'));
  assert.throws(() => sealTo(Buffer.from('not a key').toString('base64'), 'x', 'c'));
});

test('collector wire format: varbinds and driver errors survive JSON', () => {
  const vbs = [
    { oid: '1.3.6.1.2.1.1.1.0', type: 'octets' as const, value: new Uint8Array([0, 255, 10, 65]) },
    { oid: '1.3.6.1.2.1.31.1.1.1.6.1', type: 'counter64' as const, value: 18446744073709551615n },
    { oid: '1.3.6.1.2.1.2.2.1.8.1', type: 'int' as const, value: 1 },
    { oid: '1.3.6.1.2.1.1.2.0', type: 'oid' as const, value: '1.3.6.1.4.1.2011' },
  ];
  const back = JSON.parse(JSON.stringify(vbs.map(encodeVarbind))).map(decodeVarbind);
  assert.deepEqual(back, vbs);
  const e = decodeError(JSON.parse(JSON.stringify(encodeError(new DriverError('timeout', 'slow', { detail: { output: 'partial', n: 5n } })))));
  assert.ok(e instanceof DriverError);
  assert.equal(e.code, 'timeout'); assert.equal(e.retryable, true);
  assert.deepEqual(e.detail, { output: 'partial', n: '5' });
  assert.equal(encodeError(new Error('boom')).code, 'device_unreachable');
});
