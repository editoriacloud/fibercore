import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmd, description, ident, int, isSafeCommand, oneOf, redact, relayedCommand, secret, serial, vlan } from '../src/tokens.ts';
import { DriverError } from '../src/types.ts';

const rejects = (fn: () => unknown, re?: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof DriverError && e.code === 'invalid_parameter' && (!re || re.test(e.message)));

test('int and vlan enforce ranges and canonical form', () => {
  assert.equal(int(5, 0, 7).text, '5');
  assert.equal(int('12', 0, 127).text, '12');
  assert.equal(vlan(4094).text, '4094');
  rejects(() => vlan(0));
  rejects(() => vlan(4095));
  rejects(() => int('07', 0, 10)); // non-canonical
  rejects(() => int('1 2', 0, 99));
  rejects(() => int('1\nreboot', 0, 99));
  rejects(() => int(1.5, 0, 9));
});

test('serial accepts GPON, hex and EPON MAC forms and normalises case', () => {
  assert.equal(serial('hwtc1a2b3c4d').text, 'HWTC1A2B3C4D');
  assert.equal(serial('485754431A2B3C4D').text, '485754431A2B3C4D');
  assert.equal(serial('00:11:22:aa:bb:cc').text, '001122AABBCC');
  rejects(() => serial('HWTC1A2B3C4D; reboot'));
  rejects(() => serial('HWTC1A2B3C4Z'));
});

test('description and ident refuse separators, quotes and control characters', () => {
  assert.equal(description('Jane Doe, Block 4 (2nd floor)').text, '"Jane Doe, Block 4 (2nd floor)"');
  for (const bad of ['a"b', 'x\ny', 'semi;colon', 'pipe|x', 'help?', 'tab\tx', 'é']) rejects(() => description(bad));
  rejects(() => description('x'.repeat(65)));
  assert.equal(ident('FTTH_100M').text, 'FTTH_100M');
  rejects(() => ident('two words'));
  rejects(() => ident(''));
});

test('secret is validated without echoing the value in errors', () => {
  assert.equal(secret('Ab3$xyz').text, 'Ab3$xyz');
  assert.throws(() => secret('has space'), (e: unknown) => e instanceof DriverError && !JSON.stringify(e.detail).includes('has space'));
});

test('cmd accepts only SafeTokens and rejects line breaks', () => {
  const c = cmd`ont add ${int(1, 0, 15)} ${int(3, 0, 127)} sn-auth ${serial('HWTC1A2B3C4D')}`;
  assert.ok(isSafeCommand(c));
  assert.equal(c.text, 'ont add 1 3 sn-auth HWTC1A2B3C4D');
  // A plain string forced through at runtime is rejected.
  rejects(() => cmd`ont add ${'1; reboot' as never}`, /only SafeToken/);
  rejects(() => cmd`display ont\ninfo`, /line break/);
  assert.equal(cmd`a ${cmd`b ${oneOf('c', ['c', 'd'])}`}`.text, 'a b c');
});

test('redact hides secrets in logged commands', () => {
  const pw = secret('S3cret!');
  const c = cmd`ont add 1 2 password-auth ${pw}`;
  assert.equal(redact(c, [pw]), 'ont add 1 2 password-auth ******');
});

test('relayedCommand: one line rebuilt from text, still checked', () => {
  const c = relayedCommand('display ont info 0 1 2 all');
  assert.ok(isSafeCommand(c));
  assert.equal(c.text, 'display ont info 0 1 2 all');
  for (const bad of ['quit\nreboot', 'a\rb', '\x03', '', 'x'.repeat(4097)]) assert.throws(() => relayedCommand(bad), /relayed command/);
});
