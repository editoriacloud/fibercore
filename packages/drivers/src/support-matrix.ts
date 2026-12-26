/**
 * Certification from recordings (FC-P5-001 §11.4, FC-P10-015): the rule a
 * `certified` family must meet, and the support matrix, generated from the
 * driver manifests and the recordings in ../recordings so that neither can
 * drift from the code.
 *
 *   node packages/drivers/src/support-matrix.ts > docs/guides/support-matrix.md
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CapabilityKey, Driver, Recording } from '../../driver-sdk/src/index.ts';

export const RECORDINGS_DIR = fileURLToPath(new URL('../recordings/', import.meta.url));

export interface RecordingFile { readonly path: string; readonly recording: Recording }

/** Every recording under the folder, sorted by path. */
export function loadRecordings(dir = RECORDINGS_DIR): RecordingFile[] {
  const out: RecordingFile[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.json')) out.push({ path: p.slice(dir.length), recording: JSON.parse(readFileSync(p, 'utf8')) as Recording });
    }
  };
  walk(dir);
  return out;
}

const forFamily = (recs: readonly RecordingFile[], driver: Driver, family: string) =>
  recs.filter((r) => r.recording.source.driver.id === driver.manifest.id && r.recording.source.family === family);

/** Real devices behind a family's recordings: distinct by device fingerprint, else by firmware. */
export function devicesRecorded(recs: readonly RecordingFile[], driver: Driver, family: string): string[] {
  const keys = forFamily(recs, driver, family).filter((r) => r.recording.source.kind === 'device').map((r) => r.recording.source.device_id ?? `firmware ${r.recording.source.firmware}`);
  return [...new Set(keys)];
}

/** A `certified` family needs recordings from at least two real devices or firmware versions. */
export function certificationProblems(drivers: readonly Driver[], recs: readonly RecordingFile[]): string[] {
  const out: string[] = [];
  for (const d of drivers) for (const f of d.manifest.families) {
    if (f.certification !== 'certified') continue;
    const n = devicesRecorded(recs, d, f.key).length;
    if (n < 2) out.push(`${d.manifest.id} family ${f.key} is marked certified with recordings from ${n} real device(s); it needs 2`);
  }
  return out;
}

const SHOWN: readonly [CapabilityKey, string][] = [
  ['inventory.read', 'Inventory'], ['onu.discover', 'Discovery'], ['onu.status.read', 'ONU status'], ['onu.optical.read', 'Optical'],
  ['onu.traffic.read', 'Traffic'], ['olt.health.read', 'OLT health'], ['onu.provision', 'Provision'], ['config.backup', 'Backup'],
];
const VENDOR: Readonly<Record<string, string>> = { huawei: 'Huawei', zte: 'ZTE', generic: 'Generic' };
const mark = (s?: { support: string }) => (!s || s.support === 'none' ? '—' : s.support === 'full' ? 'yes' : s.support);

/** The support matrix as Markdown. */
export function supportMatrix(drivers: readonly Driver[], recs: readonly RecordingFile[]): string {
  const lines = [
    '# FiberCore OSS — Support matrix',
    '',
    'Generated from the driver manifests and the recordings in [`packages/drivers/recordings/`](../../packages/drivers/recordings/) by `npm run support-matrix`; a test fails when this file is out of date. How levels are earned: [FC-P10-015](../phase-10/15-field-recordings.md).',
    '',
    '| Level | Meaning |',
    '|---|---|',
    '| `certified` | Every read operation replays correctly from recordings of at least two real devices or firmware versions |',
    '| `community` | Contributed or standard-based; checked by its own tests |',
    '| `experimental` | Built from vendor documentation; not yet recorded from a real device. Use **Test** on the OLT page and report what it shows |',
    '',
    `| Driver | Family | Models | PON | Level | Real devices recorded | Firmware recorded | ${SHOWN.map(([, h]) => h).join(' | ')} |`,
    `|---|---|---|---|---|---|---|${SHOWN.map(() => '---').join('|')}|`,
  ];
  for (const d of drivers) for (const f of d.manifest.families) {
    const recorded = forFamily(recs, d, f.key).filter((r) => r.recording.source.kind === 'device');
    const firmware = [...new Set(recorded.map((r) => r.recording.source.firmware).filter(Boolean))].join(', ') || '—';
    lines.push(`| ${VENDOR[d.manifest.vendor] ?? d.manifest.vendor} (\`${d.manifest.id}\` ${d.manifest.version}) | ${f.display_name} | \`${f.model_patterns.join('`, `')}\` | ${f.technologies.join(', ') || '—'} | \`${f.certification}\` | ${devicesRecorded(recs, d, f.key).length} | ${firmware} | ${SHOWN.map(([k]) => mark(f.capabilities[k])).join(' | ')} |`);
  }
  const sims = recs.filter((r) => r.recording.source.kind === 'simulator');
  lines.push('', '## Recordings', '', '| File | Source | Driver | Model | Firmware | Operations |', '|---|---|---|---|---|---|');
  for (const r of recs) {
    const s = r.recording.source;
    const ok = r.recording.expected.filter((e) => e.ok).length;
    lines.push(`| [\`${r.path}\`](../../packages/drivers/recordings/${r.path}) | ${s.kind}${s.note ? ` (${s.note})` : ''} | \`${s.driver.id}\` ${s.driver.version} | ${s.model ?? '—'} | ${s.firmware ?? '—'} | ${ok}/${r.recording.expected.length} |`);
  }
  lines.push('', `Simulator recordings (${sims.length}) test the recording pipeline and the replay; they never count towards a level.`, '');
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { BUNDLED_DRIVERS } = await import('./index.ts');
  process.stdout.write(supportMatrix(BUNDLED_DRIVERS, loadRecordings()));
}
