// Unit tests for increment 3 (FC-P9-003): permission grouping, scope summaries,
// CIDR and webhook URL checks, event selection, audit filters. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditFilters, device, eventSelection, groupPermissions, groupSecret, localInput, parseCidrs, summariseScopes, webhookUrlProblem } from '../src/lib/admin.ts';

const P = ['onu:read', 'onu:reboot', 'olt:read', 'olt:write', 'alarm:read'].map((key) => ({ key }));

test('permissions group by family, sorted', () => {
  assert.deepEqual(groupPermissions(P).map(([f, xs]) => [f, xs.map((x) => x.key)]),
    [['alarm', ['alarm:read']], ['olt', ['olt:read', 'olt:write']], ['onu', ['onu:read', 'onu:reboot']]]);
});

test('scope summary folds whole families into family:*', () => {
  assert.deepEqual(summariseScopes(['onu:read', 'onu:reboot', 'olt:read'], P), ['olt:read', 'onu:*']);
  assert.deepEqual(summariseScopes(['alarm:*'], P), ['alarm:*']);
});

test('CIDR parsing separates good and bad entries', () => {
  assert.deepEqual(parseCidrs('203.0.113.0/24, 10.0.0.1 2001:db8::/32'), { ok: ['203.0.113.0/24', '10.0.0.1', '2001:db8::/32'], bad: [] });
  assert.deepEqual(parseCidrs('300.1.1.1, 10.0.0.0/33, nope').bad, ['300.1.1.1', '10.0.0.0/33', 'nope']);
});

test('webhook URL rules follow the server', () => {
  assert.equal(webhookUrlProblem('https://billing.example.net/hook', false), null);
  assert.match(webhookUrlProblem('http://billing.example.net/hook', false)!, /https/);
  assert.equal(webhookUrlProblem('http://10.0.0.5/hook', true), null);
  assert.match(webhookUrlProblem('https://u:p@x.example/', false)!, /credentials/);
  assert.match(webhookUrlProblem('https://localhost/x', false)!, /local/);
  assert.match(webhookUrlProblem('not a url', false)!, /valid/);
});

test('event selection honours family globs', () => {
  assert.equal(eventSelection(['onu.offline'], 'onu.offline'), 'on');
  assert.equal(eventSelection(['onu.*'], 'onu.offline'), 'via-glob');
  assert.equal(eventSelection(['*'], 'job.failed'), 'via-glob');
  assert.equal(eventSelection(['olt.*'], 'onu.offline'), 'off');
});

test('audit filters: whole local days, bad action patterns dropped', () => {
  const q = auditFilters({ action: 'onu.*', outcome: 'denied', from: '2026-12-01', to: '2026-12-01' });
  assert.equal(q.action, 'onu.*');
  assert.equal(q.outcome, 'denied');
  assert.equal(Date.parse(q.to!) - Date.parse(q.from!), 86400_000);
  assert.equal(auditFilters({ action: 'DROP TABLE' }).action, undefined);
  assert.deepEqual(auditFilters({ from: 'yesterday' }), {});
});

test('small formatters', () => {
  assert.equal(groupSecret('JBSWY3DPEHPK3PXP'), 'JBSW Y3DP EHPK 3PXP');
  assert.equal(localInput(new Date(2026, 0, 2, 3, 4)), '2026-01-02T03:04');
  assert.equal(device('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'), 'Chrome on Windows');
  assert.equal(device(null), 'Unknown device');
});
