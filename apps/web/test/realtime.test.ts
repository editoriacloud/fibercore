import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keysFor } from '../src/lib/realtime-keys.ts';

test('events mark the matching queries stale, never device state directly (D41)', () => {
  assert.deepEqual(keysFor('onu.los').map((k) => k[0]), ['onus', 'onu', 'dashboard', 'search']);
  assert.ok(keysFor('alarm.created').some((k) => k[0] === 'alarm-summary'));
  assert.ok(keysFor('onu.discovered').some((k) => k[0] === 'unauthorized'));
  assert.ok(keysFor('onu.provisioned').some((k) => k[0] === 'unauthorized'));
  assert.deepEqual(keysFor('fibercore.ping'), []);
});

import { pick } from '../src/lib/search.ts';
test('URL search parameters: only known keys, only bounded strings', () => {
  assert.deepEqual(pick({ q: 'abc', x: 'evil', tab: 5, oper_state: '', z: { a: 1 }, n: Infinity }, ['q', 'oper_state', 'tab', 'z', 'n'] as const), { q: 'abc', tab: '5' }, 'numbers kept as text; objects and non-finite numbers dropped');
  assert.deepEqual(pick({ q: 'a'.repeat(300) }, ['q'] as const), {});
});
