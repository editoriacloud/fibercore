/**
 * Telnet CLI transport: a small IAC negotiator (we accept the device's ECHO
 * and SUPPRESS-GO-AHEAD, refuse everything else) and a generic login dialog.
 * Plain text on the wire: off unless the OLT lists telnet (NFR-SEC-012).
 */
import { connect, type Socket } from 'node:net';
import { DriverError } from '../sdk.ts';
import { BufferedChannel } from './channel.ts';

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const ECHO = 1, SGA = 3;

export interface TelnetOptions { host: string; port: number; username: string; password: string; timeoutMs: number }

/** Strips IAC sequences from b, answering negotiations on sock. Returns plain bytes. */
export function telnetFilter(sock: Pick<Socket, 'write'>) {
  let state: 'data' | 'iac' | 'opt' | 'sb' | 'sbiac' = 'data';
  let verb = 0;
  return (b: Buffer): Buffer => {
    const out: number[] = [];
    for (const c of b) {
      switch (state) {
        case 'data': if (c === IAC) state = 'iac'; else out.push(c); break;
        case 'iac':
          if (c === IAC) { out.push(IAC); state = 'data'; }
          else if (c === SB) state = 'sb';
          else if (c === DO || c === DONT || c === WILL || c === WONT) { verb = c; state = 'opt'; }
          else state = 'data';
          break;
        case 'opt':
          if (verb === DO) sock.write(Buffer.from([IAC, WONT, c]));
          else if (verb === WILL) sock.write(Buffer.from([IAC, c === ECHO || c === SGA ? DO : DONT, c]));
          state = 'data';
          break;
        case 'sb': if (c === IAC) state = 'sbiac'; break;
        case 'sbiac': state = c === SE ? 'data' : 'sb'; break;
      }
    }
    return Buffer.from(out);
  };
}

const USER = /(user ?name|login|user)\s*:\s*$/i;
const PASS = /pass ?word\s*:\s*$/i;
const BAD = /(fail|invalid|incorrect|denied|wrong)/i;
const PROMPT = /[>#\]]\s*$/;

export function openTelnet(o: TelnetOptions): Promise<{ channel: BufferedChannel; close(): void }> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: o.host, port: o.port, noDelay: true }); // small request/answer exchanges: no write batching (Nagle)
    const filter = telnetFilter(sock);
    const channel = new BufferedChannel((s) => sock.write(s.replace(/\n/g, '\r\n').replace(/\r\r\n/g, '\r\n')));
    let phase: 'user' | 'pass' | 'wait' | 'ready' = 'user';
    let text = '';
    let afterPass = '';
    const timer = setTimeout(() => fail(new DriverError('timeout', `Telnet login to ${o.host}:${o.port} timed out.`)), o.timeoutMs);
    let settled = false;
    function fail(e: DriverError) { if (settled) return; settled = true; clearTimeout(timer); sock.destroy(); reject(e); }
    sock.on('error', (e: NodeJS.ErrnoException) => { if (!settled) fail(new DriverError('device_unreachable', `Telnet to ${o.host}:${o.port} failed: ${e.code ?? e.message}`)); else channel.end(e); });
    sock.on('close', () => { if (!settled) fail(new DriverError('device_unreachable', 'The device closed the Telnet connection during login.')); channel.end(); });
    sock.on('data', (raw: Buffer) => {
      const s = filter(raw).toString('utf8');
      if (phase === 'ready') { channel.push(s); return; }
      text = (text + s).slice(-2048);
      if (phase === 'user' && USER.test(text)) { sock.write(o.username + '\r\n'); phase = 'pass'; text = ''; return; }
      if (phase === 'pass' && PASS.test(text)) { sock.write(o.password + '\r\n'); phase = 'wait'; text = ''; return; }
      if (phase === 'wait') {
        afterPass += s;
        if (USER.test(text) || (BAD.test(text) && !PROMPT.test(text.replace(/\s+$/, '')))) return fail(new DriverError('auth_failed', 'Telnet login was refused: check the user name and password.', { retryable: false }));
        if (PROMPT.test(text)) {
          phase = 'ready'; settled = true; clearTimeout(timer);
          channel.push(afterPass);
          resolve({ channel, close: () => sock.end() });
        }
      }
    });
  });
}
