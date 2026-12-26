/** Master-key rotation (FC-P10-013): keyring, rotate every declared sealed value, backups, status. */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../src/platform/config.ts';
import { Keyring, type Sealed } from '../src/platform/crypto.ts';
import type { Database } from '../src/platform/db.ts';
import { enqueue } from '../src/platform/jobs.ts';
import { keyStatus, rotateSealed } from '../src/platform/keyrotation.ts';
import { MODULES } from '../src/modules/index.ts';
import { createIamModule } from '../src/modules/iam/index.ts';
import { mfaContext } from '../src/modules/iam/auth.ts';
import { providerContext } from '../src/modules/iam/sso.ts';
import { signingKeyContext } from '../src/modules/iam/tokens.ts';
import { auditModule } from '../src/modules/audit/index.ts';
import { inventoryModule } from '../src/modules/inventory/index.ts';
import { openCredential } from '../src/modules/inventory/credentials.ts';
import { webhooksModule } from '../src/modules/webhooks/index.ts';
import { liveSecrets } from '../src/modules/webhooks/delivery.ts';
import { TEST_CONTEXT } from '../src/modules/drivers/service.ts';
import { backupDatabase, decryptToFile, listBackups, readHeader } from '../src/modules/config/dbbackup.ts';
import { needsDb, openDb, resetDatabase } from './helpers/db.ts';
import { buildTestApp, client, KEYS, MASTER, setupAdmin } from './helpers/app.ts';

const VALUES = { columns: MODULES.flatMap((m) => m.sealed?.columns ?? []), files: MODULES.flatMap((m) => m.sealed?.files ?? []) };

describe('master-key rotation', needsDb, () => {
  let db: Database;
  let app: FastifyInstance;
  const { call } = client(() => app);
  let admin = '', tenant = '', user = '', cred = '', endpoint = '', job = '', factor = '', provider = '', dir = '';
  const cfg = () => ({ dataDir: dir }) as Config;
  const NEXT = randomBytes(32);

  before(async () => {
    await resetDatabase();
    db = openDb();
    app = await buildTestApp(db, [createIamModule({ reuseGraceS: 0, loginPerMinute: 1000 }), auditModule, inventoryModule, webhooksModule]);
    ({ token: admin, tenantId: tenant, userId: user } = await setupAdmin(db, call));
    dir = mkdtempSync(join(tmpdir(), 'fc-rotate-'));
  });
  after(async () => { await app?.close(); await db?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  test('every declared value moves to the new key, then opens without the old one', async () => {
    // Values made the normal way (API, services), plus the ones the API cannot reach in a test.
    cred = (await call('POST', '/credential-sets', admin, { name: 'ssh', kind: 'ssh', params: { username: 'u' }, secret: { password: 'olt-pass-1' } })).json().id;
    const ep = await call('POST', '/webhooks', admin, { name: 'h', url: 'https://hooks.example.net/h', event_types: ['onu.*'] });
    assert.equal(ep.statusCode, 201, ep.body);
    endpoint = ep.json().id;
    const whsec = ep.json().secret as string;
    await db.tenant(tenant, async (tx) => {
      job = (await enqueue(tx, { tenantId: tenant, kind: 'olt.test_connection', input: { sealed: KEYS.seal('{"cli":{"password":"p"}}', TEST_CONTEXT) }, requestedBy: { type: 'user', id: user } })).id;
      factor = (await sql<{ id: string }>`INSERT INTO iam.mfa_factor (tenant_id, user_id, kind, secret_enc) VALUES (${tenant}, ${user}, 'totp', '\\x00') RETURNING id`.execute(tx)).rows[0]!.id;
      await sql`UPDATE iam.mfa_factor SET secret_enc = ${Buffer.from(JSON.stringify(KEYS.seal('totp-seed', mfaContext(factor))))} WHERE id = ${factor}`.execute(tx);
      provider = (await sql<{ id: string }>`INSERT INTO iam.identity_provider (tenant_id, key, name, issuer, client_id) VALUES (${tenant}, 'corp', 'Corp', 'https://idp.example.net', 'fibercore') RETURNING id`.execute(tx)).rows[0]!.id;
      await sql`UPDATE iam.identity_provider SET client_secret_enc = ${Buffer.from(JSON.stringify(KEYS.seal('client-secret', providerContext(provider))))} WHERE id = ${provider}`.execute(tx);
    });
    await backupDatabase({ url: process.env.FC_TEST_DATABASE_URL!, master: KEYS, dir: join(dir, 'backups'), keep: 3, withoutTelemetry: true });
    const backup = listBackups(join(dir, 'backups'))[0]!;
    const mtime = statSync(join(dir, 'backups', backup)).mtimeMs;

    const ring = new Keyring(NEXT, [MASTER]);
    const before = await keyStatus(db, cfg(), ring, VALUES);
    assert.equal(before.current, ring.kid);
    assert.deepEqual(before.held, [ring.kid, KEYS.kid]);
    assert.ok(before.remaining >= 7, `values under the old key: ${before.remaining}`);
    assert.equal(before.unopenable, 0);
    // A column that looks sealed but that no module declares must hold nothing (a rotation could not reach it).
    assert.deepEqual(before.undeclared.filter((u) => Object.keys(u.kids).length), []);

    const results = await rotateSealed(db, cfg(), ring, VALUES, { batch: 2 });
    assert.equal(results.reduce((n, r) => n + r.failed, 0), 0, JSON.stringify(results));
    assert.equal(results.reduce((n, r) => n + r.rewrapped, 0), before.remaining);
    const done = await keyStatus(db, cfg(), ring, VALUES);
    assert.equal(done.remaining, 0);
    // Idempotent: a second run has nothing to do.
    assert.equal((await rotateSealed(db, cfg(), ring, VALUES)).reduce((n, r) => n + r.rewrapped, 0), 0);

    // The old key is gone from here on.
    const only = new Keyring(NEXT);
    await db.tenant(tenant, async (tx) => {
      assert.equal((await openCredential(tx, only, cred)).secret.password, 'olt-pass-1');
      assert.equal((await sql<{ k: string }>`SELECT kek_id AS k FROM inv.credential_set WHERE id = ${cred}`.execute(tx)).rows[0]!.k, only.kid);
      assert.deepEqual(await liveSecrets(tx, only, endpoint), [whsec]);
      const input = (await sql<{ input: { sealed: Sealed } }>`SELECT input FROM ops.job WHERE id = ${job}`.execute(tx)).rows[0]!.input;
      assert.equal(only.open(input.sealed, TEST_CONTEXT), '{"cli":{"password":"p"}}');
      const enc = async (q: Promise<{ rows: { e: Buffer }[] }>) => JSON.parse((await q).rows[0]!.e.toString()) as Sealed;
      assert.equal(only.open(await enc(sql<{ e: Buffer }>`SELECT secret_enc AS e FROM iam.mfa_factor WHERE id = ${factor}`.execute(tx)), mfaContext(factor)), 'totp-seed');
      assert.equal(only.open(await enc(sql<{ e: Buffer }>`SELECT client_secret_enc AS e FROM iam.identity_provider WHERE id = ${provider}`.execute(tx)), providerContext(provider)), 'client-secret');
    });
    await db.system(async (tx) => {
      for (const k of (await sql<{ kid: string; s: Sealed }>`SELECT kid, private_key_sealed AS s FROM iam.signing_key`.execute(tx)).rows) assert.ok(only.open(k.s, signingKeyContext(k.kid)).length > 40);
    });
    // The backup header moved too; the dump itself is untouched and still authenticates; its time is kept.
    const file = join(dir, 'backups', backup);
    assert.equal(readHeader(file).header.kid, only.kid);
    assert.ok(Math.abs(statSync(file).mtimeMs - mtime) < 1, 'file time kept');
    await decryptToFile(file, only, join(dir, 'plain.dump'));
    assert.ok(statSync(join(dir, 'plain.dump')).size > 1000);
    await assert.rejects(decryptToFile(file, KEYS, join(dir, 'x.dump')), /encrypted with master key .*FC_MASTER_KEY_PREVIOUS/);
  });

  test('a value no held key opens is reported and left alone', async () => {
    const stranger = new Keyring(randomBytes(32));
    await db.tenant(tenant, (tx) => sql`UPDATE iam.mfa_factor SET secret_enc = ${Buffer.from(JSON.stringify(stranger.seal('x', mfaContext(factor))))} WHERE id = ${factor}`.execute(tx));
    const ring = new Keyring(NEXT);
    const s = await keyStatus(db, cfg(), ring, VALUES);
    assert.equal(s.remaining, 1);
    assert.equal(s.unopenable, 1);
    const r = await rotateSealed(db, cfg(), ring, VALUES);
    const mfa = r.find((x) => x.where === 'iam.mfa_factor.secret_enc')!;
    assert.equal(mfa.failed, 1);
    assert.match(mfa.errors[0]!, /no master key with id/);
    const still = await db.tenant(tenant, async (tx) => JSON.parse((await sql<{ e: Buffer }>`SELECT secret_enc AS e FROM iam.mfa_factor WHERE id = ${factor}`.execute(tx)).rows[0]!.e.toString()) as Sealed);
    assert.equal(still.kid, stranger.kid, 'never overwritten');
  });
});
