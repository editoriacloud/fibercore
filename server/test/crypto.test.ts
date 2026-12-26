import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, open, rewrap, keyId, Keyring, hashPassword, verifyPassword, newBoxKeyPair, sealTo, openFrom, newSigningKeyPair, signWith, verifyWith, keyFingerprint, parseCollectorKeys } from '../src/platform/crypto.ts';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCollectorKeys, newCollectorKeys, parseSignature, signRequest, signingString } from '../src/modules/collector/identity.ts';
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

test('keyring: the current key seals, every held key opens, rewrap moves only old values', () => {
  const ring = new Keyring(k2, [k1]);
  assert.equal(ring.kid, keyId(k2));
  assert.deepEqual(ring.kids, [keyId(k2), keyId(k1)]);
  assert.equal(ring.seal('x', 'c').kid, keyId(k2));
  const old = seal(k1, 'old', 'c');
  assert.equal(ring.open(old, 'c'), 'old');
  const moved = ring.rewrap(old, 'c')!;
  assert.equal(moved.kid, keyId(k2));
  assert.equal(new Keyring(k2).open(moved, 'c'), 'old');
  assert.equal(ring.rewrap(moved, 'c'), null, 'already current');
  assert.throws(() => new Keyring(k2).rewrap(old, 'c'), /no master key with id/);
  assert.throws(() => ring.rewrap(old, 'other context'), 'the context still binds the value');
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

test('Ed25519: a signature verifies only with its key and its exact data; fingerprints are stable', () => {
  const a = newSigningKeyPair(), b = newSigningKeyPair();
  const s = signWith(a.privateKey, 'hello');
  assert.equal(verifyWith(a.publicKey, 'hello', s), true);
  assert.equal(verifyWith(a.publicKey, 'hellO', s), false);
  assert.equal(verifyWith(b.publicKey, 'hello', s), false);
  assert.equal(verifyWith(newBoxKeyPair().publicKey, 'hello', s), false, 'an X25519 key is not a signing key');
  assert.equal(verifyWith(a.publicKey, 'hello', 'not-a-signature'), false);
  assert.equal(verifyWith('garbage', 'hello', s), false);
  assert.match(keyFingerprint(a.publicKey), /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.equal(keyFingerprint(a.publicKey), keyFingerprint(a.publicKey));
  assert.notEqual(keyFingerprint(a.publicKey), keyFingerprint(b.publicKey));
});

test('collector identity: signed requests bind the collector, endpoint, time and body', () => {
  const k = newCollectorKeys();
  const h = signRequest(k, 'c1', 'heartbeat', '{"a":1}', 1_700_000_000_000);
  const p = parseSignature(h)!;
  assert.equal(p.t, 1_700_000_000_000);
  assert.equal(verifyWith(k.signPublicKey, signingString('c1', 'heartbeat', p.t, Buffer.from('{"a":1}')), p.s), true);
  for (const [id, op, t, body] of [['c2', 'heartbeat', p.t, '{"a":1}'], ['c1', 'traps', p.t, '{"a":1}'], ['c1', 'heartbeat', p.t + 1, '{"a":1}'], ['c1', 'heartbeat', p.t, '{"a":2}']] as const)
    assert.equal(verifyWith(k.signPublicKey, signingString(id, op, t, body), p.s), false, `${id} ${op} ${t} ${body}`);
  assert.equal(parseSignature('t=1, s=short'), null);
  assert.equal(parseSignature(undefined), null);
  assert.throws(() => parseCollectorKeys('{"publicKey":"x"}'), /has no privateKey/);
  assert.throws(() => parseCollectorKeys(JSON.stringify({ ...k, signPublicKey: k.publicKey })), /not an Ed25519 key/);
  assert.deepEqual(parseCollectorKeys(JSON.stringify(k)), k);
});

test('collector identity: the key file is created private, kept, and a pre-signing file gains a signing key but keeps its sealing key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fc-keys-'));
  try {
    const first = loadCollectorKeys(join(dir, 'a'), null);
    assert.equal(statSync(join(dir, 'a', 'collector-key.json')).mode & 0o777, 0o600);
    assert.deepEqual(loadCollectorKeys(join(dir, 'a'), null), first);
    // A file written by FiberCore before FC-P10-012: the X25519 pair only.
    const old = newBoxKeyPair();
    loadCollectorKeys(join(dir, 'b'), null);
    writeFileSync(join(dir, 'b', 'collector-key.json'), JSON.stringify(old));
    const up = loadCollectorKeys(join(dir, 'b'), null);
    assert.equal(up.publicKey, old.publicKey);
    assert.ok(up.signPublicKey);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'b', 'collector-key.json'), 'utf8')), up);
    // Configured keys (FC_COLLECTOR_KEY[_FILE]) are used as given; nothing is written.
    const given = newCollectorKeys();
    assert.deepEqual(loadCollectorKeys(join(dir, 'c'), JSON.stringify(given)), given);
    assert.throws(() => statSync(join(dir, 'c')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
