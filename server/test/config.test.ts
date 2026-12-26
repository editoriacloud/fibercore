import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadConfig, ConfigError, parseDotenv, redacted } from '../src/platform/config.ts';

const KEY = randomBytes(32).toString('base64');
const BASE = { DATABASE_URL: 'postgres://fc:pw@db:5432/fc', FC_MASTER_KEY: KEY };
const noFiles = { fileExists: () => false, readFile: (): string => { throw new Error('ENOENT'); } };
const load = (env: Record<string, string>, extra: object = {}) => loadConfig({ env, appDir: '/srv/app', ...noFiles, ...extra });
const problems = (env: Record<string, string>, extra: object = {}): string[] => {
  try { load(env, extra); } catch (e) { if (e instanceof ConfigError) return [...e.problems]; throw e; }
  return [];
};

test('defaults: production, port 3000, all roles except collector, small tier', () => {
  const c = load(BASE);
  assert.equal(c.env, 'production');
  assert.deepEqual(c.listen, { port: 3000, path: null, host: '0.0.0.0' });
  assert.deepEqual([...c.roles].sort(), ['api', 'poller', 'scheduler', 'worker']);
  assert.equal(c.tier, 'small');
  assert.equal(c.databasePoolMax, 5);
  assert.equal(c.dataDir, '/srv/app/data');
  assert.equal(c.migrateOnStart, true);
});

test('every problem is reported at once', () => {
  const p = problems({ PORT: 'abc', FC_ROLE: 'api,bogus', LOG_LEVEL: 'loud' });
  assert.equal(p.length, 5, p.join('\n'));
  assert.ok(p.some((x) => x.includes('PORT')));
  assert.ok(p.some((x) => x.includes('"bogus"')));
  assert.ok(p.some((x) => x.includes('DATABASE_URL')));
  assert.ok(p.some((x) => x.includes('keygen')));
  assert.ok(p.some((x) => x.includes('LOG_LEVEL')));
});

test('PORT may be a unix socket path (Passenger, nginx)', () => {
  assert.deepEqual(load({ ...BASE, PORT: '/tmp/passenger.sock' }).listen, { port: null, path: '/tmp/passenger.sock', host: '' });
});

test('tier sets the pool size; explicit variable wins', () => {
  assert.equal(load({ ...BASE, FC_TIER: 'large' }).databasePoolMax, 40);
  assert.equal(load({ ...BASE, FC_TIER: 'large', DATABASE_POOL_MAX: '12' }).databasePoolMax, 12);
  // Jobs at once per worker (FC-P10-006): by tier, or set; device jobs wait on the network, so above the pool size is fine.
  assert.deepEqual(['small', 'standard', 'large'].map((t) => load({ ...BASE, FC_TIER: t }).workerConcurrency), [2, 8, 32]);
  assert.equal(load({ ...BASE, FC_TIER: 'large', FC_WORKER_CONCURRENCY: '64' }).workerConcurrency, 64);
  assert.throws(() => load({ ...BASE, FC_WORKER_CONCURRENCY: '0' }), /FC_WORKER_CONCURRENCY/);
  // Prepared statements (FC-P10-007): on with a direct connection, off behind a transaction pooler, or as set.
  assert.equal(load(BASE).databasePrepare, true);
  assert.equal(load({ ...BASE, DATABASE_SESSION_URL: 'postgres://u@db:5432/fc' }).databasePrepare, false);
  assert.equal(load({ ...BASE, DATABASE_SESSION_URL: 'postgres://u@db:5432/fc', DATABASE_PREPARE: 'true' }).databasePrepare, true);
  assert.equal(load({ ...BASE, DATABASE_PREPARE: 'false' }).databasePrepare, false);
  assert.equal(load(BASE).reportCacheSeconds, 5);
  assert.equal(load({ ...BASE, FC_REPORT_CACHE_SECONDS: '0' }).reportCacheSeconds, 0);
  assert.throws(() => load({ ...BASE, FC_REPORT_CACHE_SECONDS: '301' }), /FC_REPORT_CACHE_SECONDS/);
  // API processes (FC-P10-008): 1 by default, a number, or one per core.
  assert.equal(load(BASE).apiProcesses, 1);
  assert.equal(load({ ...BASE, FC_API_PROCESSES: '4' }).apiProcesses, 4);
  assert.ok(load({ ...BASE, FC_API_PROCESSES: 'auto' }).apiProcesses >= 1);
  assert.throws(() => load({ ...BASE, FC_API_PROCESSES: '0' }), /FC_API_PROCESSES/);
});

test('master key must be exactly 32 bytes of base64', () => {
  assert.ok(problems({ ...BASE, FC_MASTER_KEY: randomBytes(16).toString('base64') })[0]!.includes('32 bytes'));
  assert.ok(problems({ ...BASE, FC_MASTER_KEY: 'not base64 at all!!' })[0]!.includes('32 bytes'));
});

test('FC_MASTER_KEY_PREVIOUS adds keys that open but never seal', () => {
  const old1 = randomBytes(32).toString('base64'), old2 = randomBytes(32).toString('base64');
  const c = load({ ...BASE, FC_MASTER_KEY_PREVIOUS: `${old1}, ${old2}\n` });
  assert.equal(c.masterKey!.current.toString('base64'), BASE.FC_MASTER_KEY);
  assert.equal(c.masterKey!.kids.length, 3);
  assert.ok(problems({ ...BASE, FC_MASTER_KEY_PREVIOUS: `${old1},short` })[0]!.includes('FC_MASTER_KEY_PREVIOUS'));
  assert.equal(JSON.stringify(redacted(c)).includes(old1), false);
});

test('*_FILE secrets are read; relative paths resolve against the app dir', () => {
  const files: Record<string, string> = { '/run/secrets/db': 'postgres://x:y@h/d\n', '/srv/app/keys/master': KEY + '\n' };
  const c = load({ DATABASE_URL_FILE: '/run/secrets/db', FC_MASTER_KEY_FILE: 'keys/master' }, {
    fileExists: () => false,
    readFile: (p: string) => { if (p in files) return files[p]!; throw new Error('ENOENT'); },
  });
  assert.equal(c.databaseUrl, 'postgres://x:y@h/d');
  assert.equal(c.masterKey!.current.toString('base64'), KEY);
});

test('NAME and NAME_FILE together are rejected; unreadable file is named', () => {
  const p = problems({ ...BASE, DATABASE_URL_FILE: '/nope' });
  assert.ok(p.some((x) => x.includes('both set')));
  const q = problems({ FC_MASTER_KEY: KEY, DATABASE_URL_FILE: '/nope' });
  assert.ok(q.some((x) => x.includes('/nope') && x.includes('cannot be read')));
});

test('.env next to the app is used, but the real environment wins', () => {
  const c = load({ FC_MASTER_KEY: KEY, LOG_LEVEL: 'warn' }, {
    fileExists: (p: string) => p === '/srv/app/.env',
    readFile: () => `# comment\nDATABASE_URL="postgres://a:b@c/d"\nLOG_LEVEL=debug # inline\nexport FC_TIER=standard\n`,
  });
  assert.equal(c.databaseUrl, 'postgres://a:b@c/d');
  assert.equal(c.logLevel, 'warn');
  assert.equal(c.tier, 'standard');
});

test('parseDotenv keeps # inside quotes and ignores junk lines', () => {
  assert.deepEqual(parseDotenv(`A='x # y'\nnot a line\nB=1 # c\n`), { A: 'x # y', B: '1' });
});

test('collector runs alone and needs no database or master key', () => {
  const c = load({ FC_ROLE: 'collector', FC_COLLECTOR_CORE_URL: 'https://core', FC_COLLECTOR_TOKEN: 't' });
  assert.deepEqual([...c.roles], ['collector']);
  assert.equal(c.databaseUrl, null);
  assert.ok(problems({ ...BASE, FC_ROLE: 'collector,api', FC_COLLECTOR_CORE_URL: 'https://core', FC_COLLECTOR_TOKEN: 't' }).some((x) => x.includes('runs alone')));
  assert.ok(problems({ FC_ROLE: 'collector' }).some((x) => x.includes('FC_COLLECTOR_CORE_URL')));
  assert.ok(problems({ FC_ROLE: 'collector', FC_COLLECTOR_CORE_URL: 'https://core', FC_COLLECTOR_TOKEN: 't', FC_COLLECTOR_KEY: '{"publicKey":"x"}' }).some((x) => x.includes('FC_COLLECTOR_KEY has no privateKey') && x.includes('collector-keygen')));
});

test('production refuses plain-http public URL and test routes', () => {
  const p = problems({ ...BASE, FC_PUBLIC_URL: 'http://noc.example.net', FC_TEST_ROUTES: 'true' });
  assert.ok(p.some((x) => x.includes('https://')));
  assert.ok(p.some((x) => x.includes('FC_TEST_ROUTES')));
  assert.equal(problems({ ...BASE, NODE_ENV: 'development', FC_PUBLIC_URL: 'http://noc.example.net', FC_TEST_ROUTES: '1' }).length, 0);
  assert.equal(problems({ ...BASE, FC_PUBLIC_URL: 'http://localhost:3000' }).length, 0);
});

test('redacted() hides every secret', () => {
  const c = load({ ...BASE, REDIS_URL: 'redis://u:hunter2@r:6379', FC_METRICS_TOKEN: 'm' });
  const s = JSON.stringify(redacted(c));
  for (const secret of ['pw@', 'hunter2', KEY, '"m"']) assert.ok(!s.includes(secret), `leaked ${secret}`);
  assert.ok(s.includes('postgres://fc:***@db:5432/fc'));
});

test('DATABASE_SESSION_URL defaults to DATABASE_URL and is redacted', () => {
  assert.equal(load(BASE).databaseSessionUrl, BASE.DATABASE_URL);
  const c = load({ ...BASE, DATABASE_URL: 'postgres://fc:pw@pgbouncer:6432/fc', DATABASE_SESSION_URL: 'postgres://fc:pw@db:5432/fc' });
  assert.equal(c.databaseSessionUrl, 'postgres://fc:pw@db:5432/fc');
  assert.ok(!JSON.stringify(redacted(c)).includes('pw@'));
  assert.ok(problems({ ...BASE, DATABASE_SESSION_URL: 'mysql://x' }).some((x) => x.includes('DATABASE_SESSION_URL')));
});
