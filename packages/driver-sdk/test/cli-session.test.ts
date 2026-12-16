import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CliEngine, cleanTerminalText, stripEcho } from '../src/cli-session.ts';
import { huaweiDialect, huaweiMode, zteDialect, zteMode } from '../src/dialects.ts';
import { ScriptedDevice } from '../src/simulator.ts';
import type { SimResponse } from '../src/simulator.ts';
import { cmd, int } from '../src/tokens.ts';
import { DriverError } from '../src/types.ts';

const HUAWEI_PAGER = "---- More ( Press 'Q' to break ) ----";

function huaweiPrompt(mode: string): string {
  const host = 'MA5800-X7';
  if (mode === 'user') return `${host}>`;
  if (mode === 'privileged') return `${host}#`;
  if (mode === 'config') return `${host}(config)#`;
  const m = /^interface gpon (\d+)\/(\d+)$/.exec(mode);
  if (m) return `${host}(config-if-gpon-${m[1]}/${m[2]})#`;
  throw new Error(mode);
}

/** Minimal Huawei shell: mode changes plus a few canned commands. */
function huaweiDevice(extra: (line: string, mode: string) => SimResponse | undefined = () => undefined, ansi = false) {
  return new ScriptedDevice({
    mode: 'user',
    banner: 'Welcome to SmartAX simulator',
    ansi,
    pager: { text: HUAWEI_PAGER, every: 5 },
    prompt: huaweiPrompt,
    handle(line, mode) {
      const x = extra(line, mode);
      if (x) return x;
      if (line === 'enable' && mode === 'user') return { mode: 'privileged' };
      if (line === 'config' && mode === 'privileged') return { mode: 'config' };
      const ifm = /^interface gpon (\d+)\/(\d+)$/.exec(line);
      if (ifm && mode === 'config') return { mode: `interface gpon ${ifm[1]}/${ifm[2]}` };
      if (line === 'quit') {
        if (mode.startsWith('interface')) return { mode: 'config' };
        if (mode === 'config') return { mode: 'privileged' };
        return { mode: 'user' };
      }
      return { output: `                    % Unknown command, the error locates at '^'` };
    },
  });
}

test('cleanTerminalText strips ANSI, applies backspaces and CR redraws', () => {
  assert.equal(cleanTerminalText('\x1b[1;32mOLT#\x1b[0m'), 'OLT#');
  assert.equal(cleanTerminalText('abc\b\bX'), 'aX');
  assert.equal(cleanTerminalText('line1\r\nprogress 10%\rprogress 100%\n'), 'line1\nprogress 100%\n');
});

test('stripEcho removes the echoed command and blank edges', () => {
  assert.equal(stripEcho('OLT#display x\n\nresult\n\n', 'display x'), 'result');
});

test('reaches a prompt after login and tracks modes through transitions', async () => {
  const dev = huaweiDevice();
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  assert.equal(cli.currentMode, 'user');
  await cli.run(cmd`display version`, { mode: huaweiMode.gpon(0, 1) }).catch(() => undefined);
  assert.deepEqual(dev.received.slice(0, 3), ['enable', 'config', 'interface gpon 0/1']);
  assert.equal(cli.currentMode, 'interface gpon 0/1');
  // Switching interfaces leaves the current one first.
  await cli.run(cmd`display version`, { mode: huaweiMode.gpon(0, 2) }).catch(() => undefined);
  assert.deepEqual(dev.received.slice(4, 6), ['quit', 'interface gpon 0/2']);
});

test('pages through long output, answers parameter prompts, handles ANSI prompts', async () => {
  const rows = Array.from({ length: 23 }, (_, i) => `  0/1/0   ${i}  HWTC000000${String(i).padStart(2, '0')}  active`);
  const dev = huaweiDevice((line) => {
    if (line === 'display ont autofind all') return { ask: '{ <cr>||<K> }:', output: rows.join('\n') };
    return undefined;
  }, true);
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const out = await cli.run(cmd`display ont autofind all`);
  const lines = out.split('\n');
  assert.equal(lines.length, 23, out);
  assert.equal(lines[0], rows[0]);
  assert.equal(lines[22], rows[22]);
  assert.ok(!out.includes('More'), 'pager text removed');
});

test('device errors raise command_rejected with the output attached', async () => {
  const dev = huaweiDevice();
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  await assert.rejects(cli.run(cmd`bogus command`), (e: unknown) => e instanceof DriverError && e.code === 'command_rejected' && /Unknown command/.test(String(e.detail?.output)));
});

test('confirmations are refused unless the caller consents', async () => {
  const reset = (line: string): SimResponse | undefined =>
    line.startsWith('ont reset')
      ? { confirm: { prompt: '  Are you sure to reset the ONT(s)? (y/n)[n]:', yes: { output: '  Success: 1 ONT(s) reset' }, no: { output: '' } } }
      : undefined;
  const dev = huaweiDevice(reset);
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const mode = huaweiMode.gpon(0, 1);
  await assert.rejects(cli.run(cmd`ont reset ${int(0, 0, 15)} ${int(3, 0, 127)}`, { mode }), /asked for confirmation/);
  const out = await cli.run(cmd`ont reset ${int(0, 0, 15)} ${int(3, 0, 127)}`, { mode, confirm: 'yes' });
  assert.match(out, /Success/);
});

test('timeout sends Ctrl-C and the session stays usable', async () => {
  const dev = huaweiDevice((line) => (line === 'display slow' ? { hang: true } : line === 'display fast' ? { output: 'fast ok' } : undefined));
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  await assert.rejects(cli.run(cmd`display slow`, { timeout_ms: 100 }), (e: unknown) => e instanceof DriverError && e.code === 'timeout');
  // Let the ^C prompt drain, then a new command works.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await cli.run(cmd`display fast`), 'fast ok');
});

test('commands are serialised even when called concurrently', async () => {
  const dev = huaweiDevice((line) => (line.startsWith('echo') ? { output: line.toUpperCase() } : undefined));
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const outs = await Promise.all([1, 2, 3, 4].map((n) => cli.run(cmd`echo ${int(n, 0, 9)}`)));
  assert.deepEqual(outs, ['ECHO 1', 'ECHO 2', 'ECHO 3', 'ECHO 4']);
});

test('output cap aborts runaway output', async () => {
  const dev = huaweiDevice((line) => (line === 'display big' ? { output: 'x'.repeat(5000) } : undefined));
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000, max_output_bytes: 1000 });
  await cli.ready();
  await assert.rejects(cli.run(cmd`display big`), (e: unknown) => e instanceof DriverError && e.code === 'resource_exhausted');
});

test('closed channel fails pending and later commands as device_unreachable', async () => {
  const dev = huaweiDevice((line) => (line === 'display slow' ? { hang: true } : undefined));
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const p = cli.run(cmd`display slow`);
  setTimeout(() => dev.close(new Error('connection reset')), 20);
  await assert.rejects(p, (e: unknown) => e instanceof DriverError && e.code === 'device_unreachable');
  await assert.rejects(cli.run(cmd`display x`), (e: unknown) => e instanceof DriverError && e.code === 'device_unreachable');
});

test('ZTE dialect: generic (config-if)# prompt keeps the logical interface mode', async () => {
  const dev = new ScriptedDevice({
    mode: 'privileged',
    pager: { text: '--More--', every: 4 },
    prompt: (m) => (m === 'privileged' ? 'ZXAN#' : m === 'config' ? 'ZXAN(config)#' : 'ZXAN(config-if)#'),
    handle(line, mode) {
      if (line === 'configure terminal') return { mode: 'config' };
      if (line.startsWith('interface ') && mode === 'config') return { mode: 'config-if' };
      if (line === 'exit') return { mode: mode === 'config-if' ? 'config' : 'privileged' };
      if (line === 'end') return { mode: 'privileged' };
      if (line === 'show gpon onu uncfg') return { output: ['OnuIndex  Sn  State', '-------', 'gpon-onu_1/1/1:1  ZTEGC0000001  unknown', 'gpon-onu_1/1/1:2  ZTEGC0000002  unknown', 'gpon-onu_1/1/2:1  ZTEGC0000003  unknown'].join('\n') };
      if (line.startsWith('onu ')) return { output: '' };
      return { output: '%Error 20203: Invalid input' };
    },
  });
  const cli = new CliEngine(dev, zteDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const out = await cli.run(cmd`show gpon onu uncfg`);
  assert.equal(out.split('\n').length, 5);
  const ifA = zteMode.ponInterface('gpon-olt_1/1/1');
  await cli.run(cmd`onu ${int(1, 1, 128)} type ZTE-F660 sn ZTEGC0000001`, { mode: ifA });
  assert.equal(cli.currentMode, ifA);
  await cli.run(cmd`onu ${int(2, 1, 128)} type ZTE-F660 sn ZTEGC0000002`, { mode: ifA });
  await cli.run(cmd`onu ${int(1, 1, 128)} type ZTE-F660 sn ZTEGC0000003`, { mode: zteMode.ponInterface('gpon-olt_1/1/2') });
  assert.deepEqual(dev.received, [
    'show gpon onu uncfg',
    'configure terminal',
    'interface gpon-olt_1/1/1',
    'onu 1 type ZTE-F660 sn ZTEGC0000001',
    'onu 2 type ZTE-F660 sn ZTEGC0000002',
    'exit',
    'interface gpon-olt_1/1/2',
    'onu 1 type ZTE-F660 sn ZTEGC0000003',
  ]);
  await assert.rejects(cli.run(cmd`bad`), /rejected/);
});

test('a prompt-like line inside output does not end the command early', async () => {
  const body = ['header', 'MA5800-X7#', 'MA5800-X7(config)#', 'footer'].join('\n');
  for (const chunk_size of [1, 3, 7, 64]) {
    const dev = new ScriptedDevice({ mode: 'privileged', chunk_size, prompt: huaweiPrompt, handle: () => ({ output: body }) });
    const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
    await cli.ready();
    assert.equal(await cli.run(cmd`display current-configuration`), body, `chunk_size ${chunk_size}`);
  }
});
