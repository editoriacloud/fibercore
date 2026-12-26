// Unit tests for the pure parts of the UI (no DOM): formatting, status language,
// realtime invalidation map and URL search sanitising. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, dbm, duration, jobKind, num, onuModel, onuState, signalLevel, SIGNAL, SEVERITY, initials } from '../src/lib/format.ts';
import { qs } from '../src/lib/api.ts';

test('numbers use a true minus sign and units', () => {
  assert.equal(dbm(-18.46).replace(/\s/g, ' '), '\u2068\u221218.5 dBm\u2069');
  assert.equal(dbm(null), '—');
  assert.equal(num(undefined), '—');
  assert.match(num(-3), /^\u22123$/);
});

test('ONU states map to the reserved levels; power off is neutral (§5.3)', () => {
  assert.deepEqual(onuState('online'), { level: 'good', label: 'Online' });
  assert.equal(onuState('los').level, 'critical');
  assert.equal(onuState('offline').level, 'serious');
  assert.equal(onuState('dying_gasp').level, 'neutral');
  assert.equal(onuState('something_new').label, 'something_new');
  assert.equal(SEVERITY.major!.level, 'serious');
});

test('signal banding falls back to the default thresholds when the server gave none', () => {
  assert.equal(signalLevel(-18), 'ok');
  assert.equal(signalLevel(-25.5), 'warning');
  assert.equal(signalLevel(-27), 'critical');
  assert.equal(signalLevel(-7), 'overload');
  assert.equal(signalLevel(null), 'unknown');
  assert.equal(signalLevel(-30, 'ok'), 'ok', 'the server classification (tenant thresholds) wins');
  assert.equal(SIGNAL.warning!.label, 'Weak');
});

test('relative times and durations', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');
  assert.match(ago('2026-12-17T09:57:00Z', now), /3/);
  assert.equal(ago(null), '—');
  assert.equal(duration(450), '450 ms');
  assert.match(duration(2400), /^2.4 s$/);
  assert.equal(duration(125_000), '2 min 5 s');
});

test('job kinds read as words; initials', () => {
  assert.equal(jobKind('olt.sync'), 'OLT sync');
  assert.equal(jobKind('onu.provision'), 'ONU provision');
  assert.equal(initials('Ada Lovelace King'), 'AL');
  assert.equal(initials(''), '?');
});

test('query strings drop empty values', () => {
  assert.equal(qs({ a: 'x', b: undefined, c: '', d: 0, e: null, f: false }), '?a=x&d=0&f=false');
  assert.equal(qs({}), '');
});

test('onuModel: the catalogue model (an object in the API), else the reported equipment id', () => {
  assert.equal(onuModel({ model: { model: 'HG8310M' }, equipment_id: 'EG8145V5' }), 'HG8310M');
  assert.equal(onuModel({ model: null, equipment_id: 'EG8145V5' }), 'EG8145V5');
  assert.equal(onuModel({ model: null, equipment_id: null }), null);
});
