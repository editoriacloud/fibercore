/**
 * Module 8a: configuration (FC-P8-008). OLT configuration backups with change
 * detection and diffs, the scheduled backup, retention, and encrypted
 * database backups (`node server.js backup`, `restore`, `backup-decrypt`).
 */
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import type { FcModule } from '../../platform/modules.ts';
import type { Config } from '../../platform/config.ts';
import { Cursors } from '../../platform/pagination.ts';
import { registry } from '../drivers/index.ts';
import { backupOlt, pruneSnapshots, scheduleBackups } from './backup.ts';
import { backupDatabase, decryptToFile, listBackups, readHeader, restoreDatabase, rewrapBackup } from './dbbackup.ts';
import { masterKeys } from '../../platform/config.ts';
import { envRead, parseKms, unwrapKeyring } from '../../platform/kms/index.ts';
import { configRoutes } from './routes.ts';

export { recordSnapshot, normalize } from './backup.ts';
export { unifiedDiff } from './diff.ts';

const backupDir = (cfg: Config) => join(cfg.dataDir, 'backups');
const flag = (args: readonly string[], n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

export const configModule: FcModule = {
  name: 'config',
  sealed: { files: [{
    label: 'database backups (FC_DATA_DIR/backups)',
    list: (cfg) => { const dir = backupDir(cfg); return listBackups(dir).flatMap((name) => { try { return [{ name, kid: readHeader(join(dir, name)).header.kid }]; } catch { return []; } }); },
    rewrap: (cfg, keys, name) => rewrapBackup(join(backupDir(cfg), name), keys),
  }] },
  register(ctx) {
    const deps = { db: ctx.db, registry, master: ctx.cfg.masterKey!, log: ctx.log };
    ctx.routes(configRoutes(ctx.db, new Cursors(ctx.cfg.masterKey!), () => {}));
    ctx.job('olt.backup', (j) => backupOlt(deps, j));
    if (ctx.cfg.backups.configHours > 0) {
      ctx.periodic('config.schedule_backups', 10 * 60_000, async () => {
        const n = await scheduleBackups(ctx.db, ctx.cfg.backups.configHours);
        if (n) ctx.log.info({ olts: n }, 'scheduled configuration backups queued');
      });
    }
    ctx.periodic('config.prune', 6 * 60 * 60_000, async () => { const r = await pruneSnapshots(ctx.db); if (r.snapshots || r.blobs) ctx.log.info(r, 'configuration snapshots pruned'); });
    if (ctx.cfg.backups.dbHours > 0) {
      ctx.periodic('db.backup', 15 * 60_000, async () => {
        const last = listBackups(backupDir(ctx.cfg))[0];
        if (last && statSync(join(backupDir(ctx.cfg), last)).mtimeMs > Date.now() - ctx.cfg.backups.dbHours * 3600_000) return;
        const r = await backupDatabase({ url: ctx.cfg.databaseSessionUrl!, master: ctx.cfg.masterKey!, dir: backupDir(ctx.cfg), keep: ctx.cfg.backups.dbKeep });
        ctx.log.info({ file: r.file, bytes: r.bytes, removed: r.removed.length }, 'database backup written');
      });
    }
  },
  commands: {
    backup: {
      help: 'backup [--dir DIR] [--keep N] [--without-telemetry] | backup list: write an encrypted database dump (needs pg_dump) to FC_DATA_DIR/backups, keeping the newest N (FC_DB_BACKUP_KEEP).',
      async run(ctx, args) {
        const dir = flag(args, 'dir') ?? backupDir(ctx.cfg);
        if (args[0] === 'list') {
          for (const f of listBackups(dir)) { const h = readHeader(join(dir, f)); process.stdout.write(`${f}  ${(h.size / 1048576).toFixed(1)} MiB  key ${h.header.kid}${h.header.without_telemetry ? '  (no telemetry)' : ''}\n`); }
          return 0;
        }
        const keep = Number(flag(args, 'keep') ?? ctx.cfg.backups.dbKeep);
        const r = await backupDatabase({ url: ctx.cfg.databaseSessionUrl!, master: ctx.cfg.masterKey!, dir, keep: Number.isInteger(keep) && keep > 0 ? keep : ctx.cfg.backups.dbKeep, withoutTelemetry: args.includes('--without-telemetry') });
        process.stdout.write(`${r.file} (${(r.bytes / 1048576).toFixed(1)} MiB)${r.removed.length ? `; removed ${r.removed.length} old backup(s)` : ''}\n`);
        process.stderr.write('note: the backup is encrypted with FC_MASTER_KEY. Keep a copy of the key somewhere else: without it the backup cannot be read.\n');
        return 0;
      },
    },
    restore: {
      help: 'restore <file> --yes: replace the contents of the configured database with an encrypted backup (needs pg_restore). Stop all other FiberCore processes first.',
      async run(ctx, args) {
        const file = args.find((a) => !a.startsWith('--'));
        if (!file) { process.stderr.write('usage: restore <file> --yes\n'); return 64; }
        if (!args.includes('--yes')) { process.stderr.write('This replaces every table in the configured database. Stop the other FiberCore processes, then run again with --yes.\n'); return 64; }
        await restoreDatabase(file, ctx.cfg.masterKey!, ctx.cfg.databaseSessionUrl!);
        process.stdout.write('restored. Start FiberCore: migrations bring an older backup up to this version.\n');
        return 0;
      },
    },
    'backup-decrypt': {
      noDatabase: true,
      help: 'backup-decrypt <file> <out.dump>: write the plain pg_dump archive (for pg_restore on another server).',
      async run(_ctx, args) {
        if (args.length < 2) { process.stderr.write('usage: backup-decrypt <file> <out.dump>\n'); return 64; }
        // Runs without the full configuration (e.g. on another machine): only the master keys, and FC_KMS if they are wrapped.
        const problems: string[] = [];
        const read = envRead(process.env, problems, (f) => readFileSync(f, 'utf8'));
        const kms = parseKms(read, problems);
        const m = masterKeys(read.secret('FC_MASTER_KEY'), read.secret('FC_MASTER_KEY_PREVIOUS'), kms);
        problems.push(...m.problems);
        if (!m.spec) { process.stderr.write(`${problems.join('\n')}\nSet FC_MASTER_KEY (or FC_MASTER_KEY_FILE) to the key the backup was made with, or list it in FC_MASTER_KEY_PREVIOUS.\n`); return 78; }
        const keys = m.keys ?? await unwrapKeyring({ ...m.spec, kms });
        await decryptToFile(args[0]!, keys, args[1]!);
        process.stdout.write(`${args[1]}\n`);
        return 0;
      },
    },
  },
};
