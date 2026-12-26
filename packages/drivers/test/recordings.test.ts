/** Recordings (FC-P10-015): every one replays into today's driver exactly as recorded; levels follow the rule; the matrix is current. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compareResults, replay, RECORDING_FORMAT } from '../../driver-sdk/src/index.ts';
import { BUNDLED_DRIVERS } from '../src/index.ts';
import { certificationProblems, devicesRecorded, loadRecordings, supportMatrix, type RecordingFile } from '../src/support-matrix.ts';

const recordings = loadRecordings();
const driver = (id: string) => BUNDLED_DRIVERS.find((d) => d.manifest.id === id);

test('there are recordings for every vendor driver, in the current format', () => {
  for (const id of ['@fibercore/driver-huawei', '@fibercore/driver-zte']) assert.ok(recordings.some((r) => r.recording.source.driver.id === id), id);
  for (const r of recordings) assert.equal(r.recording.format, RECORDING_FORMAT, r.path);
});

for (const r of recordings) {
  test(`replays as recorded: ${r.path}`, async () => {
    const d = driver(r.recording.source.driver.id);
    assert.ok(d, `driver ${r.recording.source.driver.id} is bundled`);
    assert.equal(d.detect(r.recording.facts)?.family_key, r.recording.source.family, 'detection still picks the recorded family');
    const onus = r.recording.expected.filter((e) => e.op.startsWith('lifecycle.readOnuConfig')).length;
    const { results, missing } = await replay(d, r.recording, { onus, backup: r.recording.expected.some((e) => e.op === 'config.backup') });
    assert.deepEqual(missing, [], 'the driver asks only for what was recorded');
    assert.deepEqual(compareResults(r.recording.expected, results), []);
    assert.ok(r.recording.expected.every((e) => e.ok), 'every operation worked when recorded');
  });
}

test('certification: certified needs recordings from two real devices; simulator recordings never count', () => {
  assert.deepEqual(certificationProblems(BUNDLED_DRIVERS, recordings), []);
  const zte = driver('@fibercore/driver-zte')!;
  const sim = recordings.find((r) => r.recording.source.driver.id === zte.manifest.id)!;
  const device = (id: string | null, firmware: string): RecordingFile => ({ path: 'x', recording: { ...sim.recording, source: { ...sim.recording.source, kind: 'device', device_id: id, firmware } } });
  const promoted = { ...zte, manifest: { ...zte.manifest, families: zte.manifest.families.map((f) => (f.key === 'c300' ? { ...f, certification: 'certified' as const } : f)) } };
  assert.match(certificationProblems([promoted], recordings)[0]!, /family c300 is marked certified with recordings from 0 real device\(s\)/);
  assert.equal(certificationProblems([promoted], [device('aaaa', 'V2.1.0'), device('aaaa', 'V2.1.0')]).length, 1, 'the same device twice is one device');
  assert.deepEqual(certificationProblems([promoted], [device('aaaa', 'V2.1.0'), device('bbbb', 'V2.1.0')]), []);
  assert.deepEqual(certificationProblems([promoted], [device(null, 'V2.1.0'), device(null, 'V2.1.1')]), [], 'without a fingerprint, firmware versions tell devices apart');
  assert.equal(devicesRecorded([device('aaaa', 'x')], zte, 'c600').length, 0, 'per family');
});

test('docs/guides/support-matrix.md is generated from the code (npm run support-matrix)', () => {
  const file = fileURLToPath(new URL('../../../docs/guides/support-matrix.md', import.meta.url));
  assert.equal(readFileSync(file, 'utf8'), supportMatrix(BUNDLED_DRIVERS, recordings));
});
