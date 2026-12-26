/**
 * Database backups for the small tier (FC-P7-001 §11.1): `pg_dump` in custom
 * format (already compressed), encrypted with AES-256-GCM under a random data
 * key that is sealed with the master key, written to FC_DATA_DIR/backups with
 * retention. A file is useless without the master key, so it can be copied
 * off the host freely. `restore` decrypts and pipes into pg_restore.
 *
 * File layout: one JSON header line, then IV (12 bytes) ‖ ciphertext ‖ tag (16 bytes).
 */
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, fstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';

const CONTEXT = 'fibercore:db-backup:v1';
const PREFIX = 'fibercore-db-';
const EXT = '.dump.enc';

export interface BackupHeader { fibercore_backup: 1; created_at: string; format: 'pg_dump-custom'; kid: string; key: Sealed; without_telemetry: boolean }

/** libpq environment from a URL, so the password never appears in a process listing. */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  const env: NodeJS.ProcessEnv = { ...process.env, PGHOST: decodeURIComponent(u.hostname.replace(/^\[|\]$/g, '')) || 'localhost', PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    // Tenant tables force row-level security; the system flag lets the owner's dump and restore see and write every row.
    PGOPTIONS: '-c fc.system=on' };
  for (const [k, v] of u.searchParams) {
    const m: Record<string, string> = { sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT', host: 'PGHOST', application_name: 'PGAPPNAME' };
    if (m[k]) env[m[k]!] = v;
  }
  return env;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, stdin?: Readable) {
  const p = spawn(cmd, args, { env, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  let err = '';
  p.stderr!.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
  const done = new Promise<void>((res, rej) => {
    p.on('error', (e) => rej((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`${cmd} was not found. Install the PostgreSQL client tools (same or newer major version as the server), or set FC_PG_BIN to their folder.`) : e));
    p.on('close', (code) => (code === 0 ? res() : rej(new Error(`${cmd} exited with ${code}: ${err.trim()}`))));
  });
  if (stdin) stdin.pipe(p.stdin!);
  return { p, done };
}
const bin = (name: string) => (process.env.FC_PG_BIN ? join(process.env.FC_PG_BIN, name) : name);

export async function backupDatabase(o: { url: string; master: Keyring; dir: string; keep: number; withoutTelemetry?: boolean; now?: Date }): Promise<{ file: string; bytes: number; removed: string[] }> {
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const at = o.now ?? new Date();
  const name = `${PREFIX}${at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}${EXT}`;
  const file = join(o.dir, name), tmp = `${file}.partial`;
  const dataKey = randomBytes(32), iv = randomBytes(12);
  const header: BackupHeader = { fibercore_backup: 1, created_at: at.toISOString(), format: 'pg_dump-custom', kid: o.master.kid, key: o.master.seal(dataKey.toString('base64'), CONTEXT), without_telemetry: o.withoutTelemetry === true };
  const args = ['--format=custom', '--no-owner', '--no-privileges', '--enable-row-security', ...(o.withoutTelemetry ? ['--exclude-table-data=tel.*'] : [])];
  const dump = run(bin('pg_dump'), args, pgEnv(o.url));
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
  const out = createWriteStream(tmp, { mode: 0o600 });
  out.write(JSON.stringify(header) + '\n');
  out.write(iv);
  try {
    await Promise.all([pipeline(dump.p.stdout!, cipher, async function* (src: AsyncIterable<Buffer>) { for await (const c of src) yield c; yield cipher.getAuthTag(); }, out), dump.done]);
  } catch (e) { out.destroy(); try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
  renameSync(tmp, file);
  const removed = listBackups(o.dir).slice(o.keep).map((f) => { unlinkSync(join(o.dir, f)); return f; });
  return { file, bytes: statSync(file).size, removed };
}

/** Newest first. */
export function listBackups(dir: string): string[] {
  try { return readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith(EXT)).sort().reverse(); } catch { return []; }
}

export function readHeader(file: string): { header: BackupHeader; offset: number; size: number } {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const nl = buf.subarray(0, n).indexOf(0x0a);
    if (nl < 0) throw new Error('Not a FiberCore backup (no header).');
    const header = JSON.parse(buf.subarray(0, nl).toString()) as BackupHeader;
    if (header.fibercore_backup !== 1) throw new Error('Not a FiberCore backup, or a newer format.');
    return { header, offset: nl + 1, size: fstatSync(fd).size };
  } finally { closeSync(fd); }
}

/** A stream of the decrypted pg_dump archive; it errors at the end if the file was altered. */
export function decryptStream(file: string, master: Keyring): Readable {
  const { header, offset, size } = readHeader(file);
  if (!master.keys.has(header.kid)) throw new Error(`This backup was encrypted with master key ${header.kid}; this process holds ${master.kids.join(', ')}. Put that key in FC_MASTER_KEY_PREVIOUS.`);
  const dataKey = Buffer.from(master.open(header.key, CONTEXT), 'base64');
  const fd = openSync(file, 'r');
  const iv = Buffer.alloc(12), tag = Buffer.alloc(16);
  readSync(fd, iv, 0, 12, offset);
  readSync(fd, tag, 0, 16, size - 16);
  closeSync(fd);
  const d = createDecipheriv('aes-256-gcm', dataKey, iv);
  d.setAuthTag(tag);
  const out = new PassThrough();
  const body = createReadStream(file, { start: offset + 12, end: size - 17 });
  pipeline(body, d as unknown as Transform, out).catch((e: Error) => out.destroy(new Error(`Backup authentication failed (${e.message}): the file is damaged or was altered.`)));
  return out;
}

export async function decryptToFile(file: string, master: Keyring, outFile: string) {
  await pipeline(decryptStream(file, master), createWriteStream(outFile, { mode: 0o600 }));
}

export async function restoreDatabase(file: string, master: Keyring, url: string) {
  const env = pgEnv(url);
  const r = run(bin('pg_restore'), ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--enable-row-security', '--single-transaction', '--exit-on-error', `--dbname=${env.PGDATABASE}`], env, decryptStream(file, master));
  await r.done;
}

/**
 * Master-key rotation (FC-P10-013): re-wrap the backup's data key under the
 * current key. Only the header line changes; the encrypted dump is copied as
 * is, and the file keeps its time so the backup schedule is unaffected.
 * Returns false when the file already uses the current key.
 */
export async function rewrapBackup(file: string, master: Keyring): Promise<boolean> {
  const { header, offset } = readHeader(file);
  const key = master.rewrap(header.key, CONTEXT);
  if (!key) return false;
  const tmp = `${file}.rewrap`, st = statSync(file);
  const out = createWriteStream(tmp, { mode: 0o600 });
  out.write(JSON.stringify({ ...header, kid: master.kid, key }) + '\n');
  try { await pipeline(createReadStream(file, { start: offset }), out); } catch (e) { try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
  utimesSync(tmp, st.atimeMs / 1000, st.mtimeMs / 1000);
  renameSync(tmp, file);
  return true;
}
