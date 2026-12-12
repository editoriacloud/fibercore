import { createHmac, timingSafeEqual } from 'node:crypto';

/** Verifies a FiberCore webhook. `rawBody` must be the exact bytes received. */
export function verifyFiberCoreSignature(rawBody, header, secrets, toleranceSec = 300, now = Date.now()) {
  const parts = Object.groupBy(header.split(',').map((p) => p.trim().split('=')), ([k]) => k);
  const t = Number(parts.t?.[0]?.[1]);
  const sigs = (parts.v1 ?? []).map(([, v]) => v);
  if (!Number.isFinite(t) || sigs.length === 0) return false;
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;          // replay protection
  for (const secret of secrets) {                                       // supports rotation
    const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
    for (const s of sigs) {
      const given = Buffer.from(s, 'hex');
      if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
    }
  }
  return false;
}

// self-test
const secret = 'whsec_test', body = Buffer.from('{"id":"1"}'), t = Math.floor(Date.now() / 1000);
const sig = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
const h = `t=${t},v1=${sig}`;
console.assert(verifyFiberCoreSignature(body, h, [secret]) === true, 'valid');
console.assert(verifyFiberCoreSignature(Buffer.from('{"id":"2"}'), h, [secret]) === false, 'tampered');
console.assert(verifyFiberCoreSignature(body, h, ['other', secret]) === true, 'rotation');
console.assert(verifyFiberCoreSignature(body, h, [secret], 300, Date.now() + 600_000) === false, 'replay');
console.log('webhook verify OK');
