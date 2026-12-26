/**
 * `driver-record` and `driver-replay` (FC-P10-015): record a real OLT's
 * answers to every read operation of its driver, with customer data
 * replaced, and replay a recording into the current driver.
 *
 * Both need neither configuration nor a database, so they run on any host
 * that reaches the OLT: a laptop, a remote collector's host, a jump box.
 * Recording is read-only by construction: the channel it gives the driver
 * refuses anything but `display`/`show` commands and every SNMP SET.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { OpenedCredential } from '../inventory/credentials.ts';
import { DriverRegistry } from './registry.ts';
import { openLocalLink, type LinkSpec } from './runtime.ts';
import {
  Anonymiser, anonymiseRecorded, BUNDLED_DRIVERS, compareResults, deviceId, DriverError, exercise, recordingTransports, replay,
  RECORDING_FORMAT, withoutBackupContent, type Driver, type OpResult, type Recording,
} from './sdk.ts';

declare const __FC_VERSION__: string;
const VERSION = typeof __FC_VERSION__ === 'string' ? __FC_VERSION__ : '0.0.0-dev';

export const RECORD_HELP = 'Record what a real OLT answers to every read operation of its driver, with customer data replaced, to a file you can review and share for certification (read-only: only display/show commands and SNMP reads are sent). '
  + 'driver-record --host H [--ssh-port 22 | --telnet [--telnet-port 23]] --user U [--snmp-port 161] [--driver ID] [--host-key SHA256:...] [--onus 3] [--no-backup] [--timeout-ms 15000] [--ssh-legacy] [--simulator] [--note TEXT] [--out FILE]. '
  + 'The password comes from FC_RECORD_PASSWORD or --password-file, an SSH key from --key-file, an SNMP v2c community from FC_RECORD_SNMP_COMMUNITY or --snmp-community-file. Exit 0: every operation worked; 1: the file is written but some operations failed (send it anyway); 2: no session.';
export const REPLAY_HELP = 'Replay a recording into the installed driver and compare with what it read when recorded: driver-replay FILE [--update]. --update stores the new results as expected (after a parser fix). Exit 0 when nothing differs.';

type Out = { write(s: string): unknown };
const arg = (args: readonly string[], n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const readSecret = (envName: string, file: string | undefined) => (file ? readFileSync(file, 'utf8').trim() : process.env[envName]?.trim()) || undefined;
const safeName = (s: string | null | undefined) => (s ?? 'unknown').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'unknown';

/** One line per operation, then the totals. */
export function report(results: readonly OpResult[], out: Out) {
  const width = Math.max(...results.map((r) => r.op.length));
  for (const r of results) {
    const n = Array.isArray(r.result) ? ` (${r.result.length})` : '';
    out.write(`  ${r.ok ? 'ok  ' : 'FAIL'}  ${r.op.padEnd(width)}${r.ok ? n : `  ${r.error?.code}: ${r.error?.message}`}\n`);
  }
  const failed = results.filter((r) => !r.ok).length;
  out.write(`${results.length - failed}/${results.length} operations worked\n`);
  return failed;
}

export async function recordCommand(args: readonly string[], out: Out = process.stdout, err: Out = process.stderr): Promise<number> {
  const host = arg(args, 'host');
  const user = arg(args, 'user');
  if (!host || !user) { err.write(`${RECORD_HELP}\n`); return 64; }
  const telnet = args.includes('--telnet');
  const password = readSecret('FC_RECORD_PASSWORD', arg(args, 'password-file'));
  const privateKey = arg(args, 'key-file') ? readFileSync(arg(args, 'key-file')!, 'utf8') : undefined;
  const community = readSecret('FC_RECORD_SNMP_COMMUNITY', arg(args, 'snmp-community-file'));
  if (!password && !privateKey) { err.write('Give the password in FC_RECORD_PASSWORD or --password-file (or an SSH key with --key-file). It is never accepted on the command line, where other users could see it.\n'); return 64; }
  const timeoutMs = Number(arg(args, 'timeout-ms') ?? 15_000);
  const cli: OpenedCredential = { id: 'record', kind: telnet ? 'telnet' : 'ssh', params: { username: user }, secret: { ...(password ? { password } : {}), ...(privateKey ? { private_key: privateKey } : {}) } } as OpenedCredential;
  const spec: LinkSpec = {
    host, transports: [telnet ? 'telnet' : 'ssh', ...(community ? ['snmp'] : [])],
    sshPort: Number(arg(args, 'ssh-port') ?? 22), telnetPort: Number(arg(args, 'telnet-port') ?? 23), snmpPort: Number(arg(args, 'snmp-port') ?? 161),
    cli, snmp: community ? ({ id: 'record-snmp', kind: 'snmp_v2c', params: {}, secret: { read_community: community } } as OpenedCredential) : null,
    settings: { timeout_ms: timeoutMs, ...(args.includes('--ssh-legacy') ? { ssh_legacy_algorithms: true } : {}) },
    pinnedHostKey: arg(args, 'host-key') ?? null,
  };
  const registry = new DriverRegistry(BUNDLED_DRIVERS);
  const ac = new AbortController();
  const link = await openLocalLink(spec, ac.signal);
  try {
    const failed = [link.failure, link.checks.cli, link.checks.snmp].find((c) => c && !c.ok);
    if (failed && !(link.cli || link.snmp)) { err.write(`Could not open a session: ${failed.error?.code}: ${failed.error?.message}\n`); return 2; }
    if (link.hostKey) err.write(`host key ${link.hostKey}${spec.pinnedHostKey ? ' (pinned)' : ' (not pinned: compare it with the OLT, or pass --host-key next time)'}\n`);
    let driver: Driver | undefined;
    if (arg(args, 'driver')) driver = registry.get(arg(args, 'driver')!);
    else driver = registry.detect(link.facts)?.driver;
    if (!driver) { err.write(`No installed driver recognises this device${arg(args, 'driver') ? ` (no driver ${arg(args, 'driver')})` : ''}. Its banner and SNMP identity were: ${JSON.stringify(link.facts).slice(0, 400)}\n`); return 2; }
    const family = driver.detect(link.facts)?.family_key ?? null;
    let cliChannel;
    if (link.cli && driver.cli_dialect) {
      try { cliChannel = await link.cli.engine(driver, timeoutMs); } catch (e) { err.write(`Signed in, but the ${driver.manifest.id} driver's CLI did not answer as expected: ${(e as Error).message}\n`); return 2; }
    }
    const rec = recordingTransports({ ...(cliChannel ? { cli: cliChannel } : {}), ...(link.snmp ? { snmp: link.snmp } : {}) });
    const log = { debug() {}, info() {}, warn() {} };
    let raw: OpResult[];
    try {
      const session = await driver.open({ olt_id: 'record', transports: rec.transports, settings: spec.settings, log, signal: ac.signal });
      try { raw = await exercise(session, { onus: Number(arg(args, 'onus') ?? 3), backup: !args.includes('--no-backup') }); } finally { await session.close().catch(() => undefined); }
    } catch (e) {
      raw = [{ op: 'open', ok: false, error: { code: e instanceof DriverError ? e.code : 'internal', message: (e as Error).message } }];
    }

    // Replace customer data; then prove nothing is left and the driver still reads the same.
    const a = new Anonymiser();
    a.learn(raw, link.facts);
    const settings = { ...(spec.settings.ssh_legacy_algorithms ? { ssh_legacy_algorithms: true } : {}) };
    const anon = anonymiseRecorded(a, rec.cli, rec.snmp, link.facts);
    const identity = (raw.find((r) => r.op === 'identity')?.result as { identity?: { model?: string; firmware?: string } } | undefined)?.identity;
    const again = await replay(driver, { cli: anon.cli, snmp: anon.snmp, settings }, { onus: Number(arg(args, 'onus') ?? 3), backup: !args.includes('--no-backup') });
    const recording: Recording = {
      format: RECORDING_FORMAT, recorded_at: new Date().toISOString(), tool: `fibercore ${VERSION}`,
      source: {
        kind: args.includes('--simulator') ? 'simulator' : 'device', driver: { id: driver.manifest.id, version: driver.manifest.version }, family,
        model: identity?.model ? a.text(identity.model) : null, firmware: identity?.firmware ? a.text(identity.firmware) : null, device_id: deviceId(raw),
        transport: cliChannel ? (telnet ? 'telnet' : 'ssh') : 'snmp', ...(arg(args, 'note') ? { note: arg(args, 'note')! } : {}),
      },
      settings, facts: anon.facts, cli: anon.cli, snmp: anon.snmp, anonymised: a.counts, expected: again.results,
    };
    const text = JSON.stringify(recording, null, 2) + '\n';
    const leftover = a.originals().filter((o) => text.includes(o));
    if (leftover.length) { err.write(`Refusing to write: ${leftover.length} value(s) the anonymiser should have replaced are still in the recording. Please report this as a bug (without the values).\n`); return 2; }
    const changed = compareResults(withoutBackupContent(a.deep(raw)), withoutBackupContent(again.results));
    const file = arg(args, 'out') ?? `recording-${safeName(driver.manifest.id)}-${safeName(recording.source.model)}-${safeName(recording.source.firmware)}.json`;
    writeFileSync(file, text, { mode: 0o600 });
    out.write(`${driver.manifest.id} ${driver.manifest.version}, family ${family ?? 'unknown'}: ${recording.source.model ?? '?'} firmware ${recording.source.firmware ?? '?'}\n`);
    const failed2 = report(raw, out);
    out.write(`${rec.cli.length} commands and ${rec.snmp.length} SNMP reads recorded; replaced ${Object.entries(a.counts).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ') || 'nothing'}\n`);
    for (const c of changed) out.write(`  warning: replacing customer data changed what the driver reads: ${c}\n`);
    for (const m of again.missing) out.write(`  warning: the replay asked for something not recorded: ${m}\n`);
    out.write(`written to ${file}. Read it before you share it: names the anonymiser could not recognise as customer data are kept.\n`);
    return failed2 ? 1 : 0;
  } finally {
    await link.close();
  }
}

export async function replayCommand(args: readonly string[], out: Out = process.stdout, err: Out = process.stderr): Promise<number> {
  const file = args.find((x) => !x.startsWith('--'));
  if (!file) { err.write(`${REPLAY_HELP}\n`); return 64; }
  let r: Recording;
  try { r = JSON.parse(readFileSync(file, 'utf8')) as Recording; } catch (e) { err.write(`${file}: ${(e as Error).message}\n`); return 64; }
  if (r.format !== RECORDING_FORMAT) { err.write(`${file}: recording format ${r.format}, this release reads ${RECORDING_FORMAT}\n`); return 64; }
  const driver = new DriverRegistry(BUNDLED_DRIVERS).get(r.source.driver.id);
  if (!driver) { err.write(`${file}: driver ${r.source.driver.id} is not installed\n`); return 64; }
  const backup = r.expected.some((x) => x.op === 'config.backup');
  const onus = r.expected.filter((x) => x.op.startsWith('lifecycle.readOnuConfig')).length;
  const { results, missing } = await replay(driver, r, { onus, backup });
  out.write(`${file}: ${r.source.kind} recording of ${r.source.model ?? '?'} firmware ${r.source.firmware ?? '?'}, made with ${r.source.driver.id} ${r.source.driver.version}; replayed into ${driver.manifest.version}\n`);
  const failed = report(results, out);
  const diff = compareResults(r.expected, results);
  for (const d of diff) out.write(`  differs: ${d}\n`);
  for (const m of missing) out.write(`  not recorded: ${m}\n`);
  if (args.includes('--update')) {
    writeFileSync(file, JSON.stringify({ ...r, expected: results }, null, 2) + '\n');
    out.write(`expected results updated in ${file}\n`);
    return failed || missing.length ? 1 : 0;
  }
  out.write(diff.length ? `${diff.length} difference(s) from the recorded results\n` : 'same results as recorded\n');
  return diff.length || missing.length ? 1 : 0;
}
