/**
 * Serves the in-memory Huawei OLT over SSH (and optionally Telnet), so the
 * runtime is exercised on real sockets: by the tests, the e2e check and
 * `node server.js simulate-olt` for trying FiberCore without hardware.
 */
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type Server as NetServer } from 'node:net';
import ssh2 from 'ssh2';
import { defaultHuaweiState, huaweiSimulator, type HuaweiSimState } from './sdk.ts';

export interface SimServerOptions { host?: string; sshPort?: number; telnetPort?: number | null; username?: string; password?: string; state?: HuaweiSimState }
export interface SimServer { sshPort: number; telnetPort: number | null; state: HuaweiSimState; close(): Promise<void>; hostKey: string }

export async function startSimulator(o: SimServerOptions = {}): Promise<SimServer> {
  const user = o.username ?? 'admin';
  const pass = o.password ?? 'admin';
  const state = o.state ?? defaultHuaweiState();
  const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const ssh = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.username === user && ctx.method === 'password' && ctx.password === pass) ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (ok) => ok?.());
        session.on('shell', (ok) => {
          const stream = ok();
          const dev = huaweiSimulator(state);
          dev.onData((c) => { if (stream.writable) stream.write(c.replace(/(?<!\r)\n/g, '\r\n')); });
          stream.on('data', (b: Buffer) => dev.write(b.toString('utf8').replace(/\r\n?/g, '\n')));
          dev.write('\n'); // greet with banner and prompt, as a real OLT does on login
        });
      });
    });
    client.on('error', () => { /* client went away */ });
  });
  await new Promise<void>((r) => ssh.listen(o.sshPort ?? 0, o.host ?? '127.0.0.1', () => r()));
  const sshPort = (ssh.address() as { port: number }).port;

  let telnet: NetServer | null = null;
  let telnetPort: number | null = null;
  if (o.telnetPort !== null && o.telnetPort !== undefined) {
    telnet = createServer((sock) => {
      sock.on('error', () => {});
      sock.write(Buffer.from([255, 251, 1, 255, 251, 3])); // IAC WILL ECHO, IAC WILL SGA
      let phase: 'user' | 'pass' | 'shell' = 'user';
      let line = '';
      let name = '';
      sock.write('\r\n>>User name:');
      const dev = huaweiSimulator(state);
      sock.on('data', (raw: Buffer) => {
        const bytes: number[] = [];
        for (let i = 0; i < raw.length; i++) { if (raw[i] === 255) { i += 2; continue; } bytes.push(raw[i]!); } // drop the client's 3-byte IAC answers
        const b = Buffer.from(bytes);
        if (phase === 'shell') { dev.write(b.toString('utf8').replace(/\r\n?/g, '\n')); return; }
        line += b.toString('utf8');
        const nl = line.indexOf('\n');
        if (nl < 0) return;
        const v = line.slice(0, nl).replace(/\r/g, '').trim();
        line = '';
        if (phase === 'user') { name = v; phase = 'pass'; sock.write('\r\n>>User password:'); return; }
        if (name !== user || v !== pass) { sock.write('\r\n  Username or password invalid.\r\n\r\n>>User name:'); phase = 'user'; return; }
        phase = 'shell';
        dev.onData((c) => sock.writable && sock.write(c.replace(/(?<!\r)\n/g, '\r\n')));
        dev.write('\n');
      });
    });
    await new Promise<void>((r) => telnet!.listen(o.telnetPort ?? 0, o.host ?? '127.0.0.1', () => r()));
    telnetPort = (telnet.address() as { port: number }).port;
  }
  return {
    sshPort, telnetPort, state, hostKey,
    close: async () => {
      await new Promise<void>((r) => ssh.close(() => r()));
      if (telnet) await new Promise<void>((r) => telnet!.close(() => r()));
    },
  };
}
