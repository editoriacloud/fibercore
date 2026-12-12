import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BRIEF_METHOD_MAP, CAPABILITY_KEYS } from '../src/types.ts';

test('every driver method named in the brief is mapped onto the SDK', () => {
  const brief = ['connect', 'disconnect', 'execute', 'discoverONU', 'provisionONU', 'deleteONU', 'enableONU', 'disableONU', 'rebootONU', 'factoryReset', 'readSignal', 'readTraffic', 'backup', 'restore', 'detectFirmware', 'capabilities'];
  assert.deepEqual(Object.keys(BRIEF_METHOD_MAP).sort(), [...brief].sort());
  // Each mapping that names a capability must name a real one.
  for (const target of Object.values(BRIEF_METHOD_MAP)) {
    const cap = /\(([a-z_.]+)\)/.exec(target)?.[1];
    if (cap) assert.ok((CAPABILITY_KEYS as readonly string[]).includes(cap), `${target} → unknown capability ${cap}`);
  }
});
