/** Field recordings (FC-P10-015): read-only recording, replay, the anonymiser and the result comparison. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Anonymiser, anonymiseRecorded, cmd, compareResults, deviceId, DriverError, fromJsonVarbind, hexSerial, recordingTransports, replayTransports, toJsonVarbind,
  ident, type CliChannel, type SnmpChannel,
} from '../src/index.ts';

const fakeCli = (answers: Record<string, string | DriverError>): CliChannel => ({
  async run(c) { const a = answers[c.text]; if (a === undefined) throw new DriverError('command_rejected', `unknown ${c.text}`); if (a instanceof DriverError) throw a; return a; },
});

test('recording passes display and show commands only, keeps answers and errors in order, and never sends SNMP SET', async () => {
  const live = fakeCli({ 'show version': 'V2.1.0', 'show gpon onu state gpon-olt_1/1/9': new DriverError('command_rejected', 'rejected', { detail: { output: '%Code 32310-GPONSRV : No related information to show.' } }) });
  const snmp: SnmpChannel = { async get() { return [{ oid: '1.3.6.1.2.1.1.5.0', type: 'octets', value: new TextEncoder().encode('OLT-HQ') }]; }, async *walk() { yield { oid: '1.3.6.1.2.1.31.1.1.1.6.1', type: 'counter64', value: 12345678901234n }; }, async set() { throw new Error('must not be reached'); } };
  const r = recordingTransports({ cli: live, snmp });
  assert.equal(await r.transports.cli!.run(cmd`show version`, { mode: 'privileged' }), 'V2.1.0');
  await assert.rejects(r.transports.cli!.run(cmd`show gpon onu state ${ident('gpon-olt_1/1/9')}`), /rejected/);
  await assert.rejects(r.transports.cli!.run(cmd`ont delete 0 1`), (e: Error) => e instanceof DriverError && e.code === 'unsupported' && /only display and show/.test(e.message));
  await assert.rejects(r.transports.cli!.run(cmd`config`), /refused: config/);
  await assert.rejects(r.transports.snmp!.set([{ oid: '1.3', type: 'int', value: 1 }]), /never sends SNMP SET/);
  await r.transports.snmp!.get(['1.3.6.1.2.1.1.5.0']);
  for await (const _ of r.transports.snmp!.walk('1.3.6.1.2.1.31.1.1.1.6')) { /* drain */ }
  assert.deepEqual(r.cli.map((c) => c.command), ['show version', 'show gpon onu state gpon-olt_1/1/9'], 'refused commands are not recorded');
  assert.equal(r.cli[0]!.mode, 'privileged');
  assert.match(String(r.cli[1]!.error!.detail!.output), /No related information/);
  assert.deepEqual(r.snmp.map((s) => s.op), ['get', 'walk']);
  assert.deepEqual(fromJsonVarbind(toJsonVarbind({ oid: '1', type: 'counter64', value: 12345678901234n })).value, 12345678901234n);

  // Replay: the same answers and errors (with their detail, which drivers read); unknown questions are listed.
  const rp = replayTransports({ cli: r.cli, snmp: r.snmp });
  assert.equal(await rp.transports.cli!.run(cmd`show version`, { mode: 'privileged' }), 'V2.1.0');
  await assert.rejects(rp.transports.cli!.run(cmd`show gpon onu state ${ident('gpon-olt_1/1/9')}`), (e: Error) => e instanceof DriverError && e.code === 'command_rejected' && /No related/.test(String(e.detail?.output)));
  await assert.rejects(rp.transports.cli!.run(cmd`show version`), /Not in the recording/, 'the mode is part of the question');
  assert.equal(Buffer.from((await rp.transports.snmp!.get(['1.3.6.1.2.1.1.5.0']))[0]!.value as Uint8Array).toString(), 'OLT-HQ');
  const walked = []; for await (const v of rp.transports.snmp!.walk('1.3.6.1.2.1.31.1.1.1.6')) walked.push(v.value);
  assert.deepEqual(walked, [12345678901234n]);
  assert.deepEqual(rp.missing, ['show version']);
});

test('a repeated question gets the next recorded answer, then the last one again', async () => {
  const rp = replayTransports({ cli: [{ command: 'show card', output: 'one' }, { command: 'show card', output: 'two' }], snmp: [] });
  const ask = () => rp.transports.cli!.run(cmd`show card`);
  assert.deepEqual([await ask(), await ask(), await ask()], ['one', 'two', 'two']);
});

test('anonymiser: every form of a serial, the same stand-in everywhere, and the shape kept', () => {
  const a = new Anonymiser();
  a.learn([{ target: { serial: 'HWTC1A2B3C4D' }, description: 'Jane Doe flat 4' }]);
  const out = a.text('SN : 485754431A2B3C4D (HWTC-1A2B3C4D)\n  0/1/0  0  HWTC1A2B3C4D  active  Jane Doe flat 4\n  ZTEGC0FFEE01 unparsed');
  const to = a.value('serial', 'HWTC1A2B3C4D');
  assert.match(to, /^HWTC[0-9A-F]{8}$/);
  assert.notEqual(to, 'HWTC1A2B3C4D');
  assert.ok(out.includes(`SN : ${hexSerial(to)} (HWTC-${to.slice(4)})`), out);
  assert.ok(out.includes(`  0/1/0  0  ${to}  active  `));
  assert.equal(out.includes('Jane'), false);
  assert.equal(out.split('\n')[1]!.length, '  0/1/0  0  HWTC1A2B3C4D  active  Jane Doe flat 4'.length, 'columns still line up');
  assert.match(out.split('\n')[1]!, / [A-Z][a-z]{3} [A-Z][a-z]{2} [a-z]{4} \d$/, 'same letters, spaces and digits');
  assert.equal(out.includes('C0FFEE01'), false, 'serials the driver did not parse are found by their shape');
  assert.equal(a.text(out), out, 'a second pass changes nothing');
  assert.equal(new Anonymiser().text('HWTC1A2B3C4D') === a.text('HWTC1A2B3C4D'), false, 'a new random key per recording');
});

test('anonymiser: addresses keep their digit counts, masks and OIDs stay, MACs become locally administered', () => {
  const a = new Anonymiser();
  const out = a.text('ip 10.20.30.40 255.255.255.0 gw 10.20.30.1; oid 1.3.6.1.4.1.2011.6.128; 0.0.0.0 127.0.0.1\nmac 00e0-fc12-3456 AA:BB:CC:DD:EE:FF 00e0.fc12.3456');
  const ip = /ip (\S+) 255\.255\.255\.0 gw (\S+);/.exec(out)!;
  assert.notEqual(ip[1], '10.20.30.40');
  assert.deepEqual(ip[1]!.split('.').map((o) => o.length), [2, 2, 2, 2]);
  assert.notEqual(ip[1], ip[2]);
  assert.ok(out.includes('oid 1.3.6.1.4.1.2011.6.128; 0.0.0.0 127.0.0.1'));
  const mac = /mac (\S+) (\S+) (\S+)/.exec(out)!;
  assert.match(mac[1]!, /^02[0-9a-f]{2}-[0-9a-f]{4}-[0-9a-f]{4}$/);
  assert.match(mac[2]!, /^02:[0-9A-F]{2}(:[0-9A-F]{2}){4}$/);
  assert.equal(a.text('10.20.30.40'), ip[1], 'consistent');
});

test('anonymiser: secrets in configuration and in fields are masked whatever their length; names in configuration replaced', () => {
  const a = new Anonymiser();
  const anon = anonymiseRecorded(a, [
    { command: 'show running-config', output: 'hostname OLT-NAIROBI-01\nsnmp-server community s3cr3t view AllView ro\nusername admin password 7 0822455D0A16\ninterface gpon-onu_1/1/1:1\n  name Kamau-Household\n  description Account 4471-22\n  sn-bind enable sn\n!' },
    { command: 'display ont autofind all', output: '   Password            : ab1\n   Loid                : 0x00000000\n   Ont SN              : 48575443AABBCCDD (HWTC-AABBCCDD)' },
    { command: 'show gpon onu baseinfo', output: 'gpon-onu_1/1/1:1  ZTE-F660  sn  SN:ZTEGC0FFEE01  ready  Kamau-Household' },
  ], [], { sys_name: 'OLT-NAIROBI-01', cli_banner: 'OLT-NAIROBI-01#' });
  const all = JSON.stringify(anon);
  for (const s of ['s3cr3t', '0822455D0A16', 'NAIROBI', 'Kamau', '4471-22', 'AABBCCDD', 'C0FFEE01']) assert.equal(all.includes(s), false, s);
  assert.match(anon.cli[0]!.output!, /community \*{6} view AllView ro/);
  assert.match(anon.cli[0]!.output!, /password 7 \*{12}/);
  assert.match(anon.cli[1]!.output!, /Password {12}: \*\*\*$/m, 'a 3-character password is masked too');
  assert.match(anon.cli[1]!.output!, /Loid {16}: 0x00000000/, 'unset values stay, so parsers see them as unset');
  assert.ok(!anon.facts.cli_banner!.includes('NAIROBI'));
  assert.equal(/^ +name (\S+)/m.exec(anon.cli[0]!.output!)![1], anon.cli[2]!.output!.split(/\s+/).at(-1), 'the same ONU name everywhere');
  assert.ok(a.originals().every((o) => !all.includes(o)), 'nothing learned is left');
});

test('compareResults names the first difference; deviceId names nothing', () => {
  const e = [{ op: 'inventory.readOnus', ok: true, result: [{ target: { onu_id: 1 }, admin_up: true }] }, { op: 'discovery.discover', ok: true, result: [] }];
  assert.deepEqual(compareResults(e, e), []);
  const d = compareResults(e, [{ op: 'inventory.readOnus', ok: true, result: [{ target: { onu_id: 1 }, admin_up: false }] }, { op: 'telemetry.readOltHealth', ok: false, error: { code: 'parse_error', message: 'x' } }]);
  assert.deepEqual(d, ['inventory.readOnus: result differs at [0].admin_up: expected true, got false', 'discovery.discover: no longer run', 'telemetry.readOltHealth: new operation']);
  const id = deviceId([{ op: 'identity', ok: true, result: { identity: { serial: '2102353172P0K9000123' } } }]);
  assert.match(id!, /^[0-9a-f]{16}$/);
  assert.equal(deviceId([{ op: 'identity', ok: true, result: { identity: {} } }]), null);
});
