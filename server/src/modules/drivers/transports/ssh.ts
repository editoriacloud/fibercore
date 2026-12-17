/**
 * SSH CLI transport (ssh2). Interactive shell → BufferedChannel.
 * Host keys: trust on first use, then strict; a changed key refuses the
 * connection until an administrator clears the pin (FC-P5-001 §8, §13).
 * Legacy algorithms (group1/group14-sha1, CBC, ssh-rsa/dss) only when the OLT's
 * driver_settings.ssh_legacy_algorithms is true.
 */
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import ssh2 from 'ssh2';
import { DriverError } from '../sdk.ts';
import { BufferedChannel } from './channel.ts';

export interface SshOptions {
  host: string; port: number; username: string;
  password?: string; privateKey?: string; passphrase?: string;
  timeoutMs: number; legacy?: boolean;
  /** Pinned fingerprint (SHA256:…) or null on first use. */
  pinnedKey: string | null;
}
export interface SshConnection { channel: BufferedChannel; fingerprint: string; close(): void }

const LEGACY = {
  kex: { append: ['diffie-hellman-group14-sha1', 'diffie-hellman-group-exchange-sha1', 'diffie-hellman-group1-sha1'] },
  cipher: { append: ['aes128-cbc', 'aes256-cbc', '3des-cbc'] },
  serverHostKey: { append: ['ssh-rsa', 'ssh-dss'] },
  hmac: { append: ['hmac-sha1'] },
} as const;

export const fingerprintOf = (key: Buffer) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');

export function openSsh(o: SshOptions): Promise<SshConnection> {
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    let fingerprint = '';
    let mismatch = false;
    let settled = false;
    const fail = (e: DriverError) => { if (settled) return; settled = true; client.end(); reject(e); };
    client.on('ready', () => {
      client.shell({ term: 'vt100', cols: 512, rows: 0, width: 0, height: 0 }, (err, stream) => {
        if (err) return fail(new DriverError('device_unreachable', `SSH shell refused: ${err.message}`));
        const dec = new StringDecoder('utf8');
        const channel = new BufferedChannel((s) => stream.write(s));
        stream.on('data', (b: Buffer) => channel.push(dec.write(b)));
        stream.stderr.on('data', (b: Buffer) => channel.push(b.toString('utf8')));
        stream.on('close', () => { channel.end(); client.end(); });
        client.on('close', () => channel.end());
        client.on('error', (e: Error) => channel.end(e));
        settled = true;
        resolve({ channel, fingerprint, close: () => { try { stream.end(); } catch { /* closed */ } client.end(); } });
      });
    });
    client.on('error', (e: Error & { level?: string }) => {
      if (mismatch) return fail(new DriverError('auth_failed', `The SSH host key of ${o.host} changed (now ${fingerprint}). Clear the pinned key if the change is expected.`, { retryable: false, detail: { reason: 'host_key_mismatch', fingerprint } }));
      if (e.level === 'client-authentication') return fail(new DriverError('auth_failed', 'SSH login was refused: check the user name and password or key.', { retryable: false }));
      if (e.level === 'client-timeout' || /timed out/i.test(e.message)) return fail(new DriverError('timeout', `SSH to ${o.host}:${o.port} timed out.`));
      if (/handshake|algorithm/i.test(e.message)) return fail(new DriverError('device_unreachable', `SSH handshake with ${o.host} failed (${e.message}). Old OLTs may need legacy algorithms enabled in the driver settings.`, { retryable: false }));
      fail(new DriverError('device_unreachable', `SSH to ${o.host}:${o.port} failed: ${(e as NodeJS.ErrnoException).code ?? e.message}`));
    });
    // A CLI session is many small request/answer exchanges: send each at once rather than waiting to batch (Nagle).
    client.on('connect', () => client.setNoDelay(true));
    client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => o.password ?? '')));
    try {
      client.connect({
        host: o.host, port: o.port, username: o.username,
        ...(o.password ? { password: o.password } : {}),
        ...(o.privateKey ? { privateKey: o.privateKey, ...(o.passphrase ? { passphrase: o.passphrase } : {}) } : {}),
        tryKeyboard: !!o.password,
        readyTimeout: o.timeoutMs,
        keepaliveInterval: 15_000,
        ...(o.legacy ? { algorithms: LEGACY as never } : {}),
        hostVerifier: (key: Buffer) => {
          fingerprint = fingerprintOf(key);
          if (o.pinnedKey && o.pinnedKey !== fingerprint) { mismatch = true; return false; }
          return true;
        },
      });
    } catch (e) {
      fail(new DriverError('invalid_parameter', `SSH options rejected: ${(e as Error).message}`, { retryable: false }));
    }
  });
}
