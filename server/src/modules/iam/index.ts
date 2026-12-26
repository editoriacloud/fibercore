/**
 * Module 2: identity and access (FC-P8-002). Wires the guard, the auth,
 * administration and setup routes, the JWKS document, realtime
 * authentication, signing-key rotation and the built-in role catalogue.
 */
import { realtimeFilter } from './realtime-scope.ts';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../platform/db.ts';
import type { FcModule, ModuleContext } from '../../platform/modules.ts';
import { Cursors } from '../../platform/pagination.ts';
import { AuthService, mfaContext } from './auth.ts';
import { Authenticator } from './authenticator.ts';
import type { IamDeps } from './deps.ts';
import { installGuard } from './guard.ts';
import { Hasher } from './passwords.ts';
import { BUILTIN_ROLES } from './permissions.ts';
import { adminRoutes } from './routes-admin.ts';
import { authRoutes, jwksRoute } from './routes-auth.ts';
import { meRoutes } from './routes-me.ts';
import { deriveSetupToken, needsSetup, setupRoutes } from './setup.ts';
import { SigningKeys, signingKeyContext } from './tokens.ts';
import { providerContext, SsoService } from './sso.ts';
import { ssoRoutes } from './routes-sso.ts';
import { recordAudit } from '../audit/service.ts';

export interface IamOptions { reuseGraceS?: number; loginPerMinute?: number; accessTtlSeconds?: number }

/** Built-in roles are defined in code and synced on start, so upgrades can add permissions. */
export async function syncBuiltinRoles(db: Database) {
  await db.system(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(1178825317, 6)`.execute(tx);
    for (const r of BUILTIN_ROLES) {
      await sql`INSERT INTO iam.role (tenant_id, key, name, description, permissions, is_builtin)
        VALUES (NULL, ${r.key}, ${r.name}, ${r.description}, ${[...r.permissions]}::text[], true)
        ON CONFLICT (tenant_id, key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, permissions = EXCLUDED.permissions
        WHERE iam.role.permissions IS DISTINCT FROM EXCLUDED.permissions OR iam.role.name IS DISTINCT FROM EXCLUDED.name OR iam.role.description IS DISTINCT FROM EXCLUDED.description`.execute(tx);
    }
  });
}

const installationId = async (db: Database) => db.system(async (tx) => (await sql<{ id: string }>`SELECT id FROM ops.installation`.execute(tx)).rows[0]!.id);

export function createIamModule(o: IamOptions = {}): FcModule {
  let deps: IamDeps | null = null;
  let log: ModuleContext['log'] | null = null;
  const build = (ctx: ModuleContext): IamDeps => {
    const master = ctx.cfg.masterKey;
    if (!master) throw new Error('IAM needs FC_MASTER_KEY');
    const issuer = ctx.cfg.publicUrl ?? 'fibercore';
    const keys = new SigningKeys(ctx.db, master, { issuer, ttlSeconds: o.accessTtlSeconds ?? 900 });
    const hasher = new Hasher();
    let token: string | null = null;
    const auth = new AuthService(ctx.db, keys, hasher, master, { reuseGraceS: o.reuseGraceS ?? 10 });
    const authn = new Authenticator(ctx.db, keys);
    return {
      db: ctx.db, keys, hasher, master, auth, authn,
      sso: new SsoService({ db: ctx.db, auth, master, publicUrl: ctx.cfg.publicUrl ?? null, onRolesChanged: (id) => authn.invalidateUser(id) }),
      cursors: new Cursors(master),
      secureCookies: (ctx.cfg.publicUrl ?? '').startsWith('https://'),
      issuerName: issuer,
      limits: { loginPerMinute: o.loginPerMinute ?? Number(process.env.FC_LOGIN_RATE_PER_MINUTE ?? 10) },
      setupToken: async () => (token ??= deriveSetupToken(master.current, await installationId(ctx.db))),
    };
  };

  return {
    name: 'iam',
    sealed: { columns: [
      { table: 'iam.mfa_factor', id: 'id', column: 'secret_enc', storage: 'bytea', context: mfaContext },
      { table: 'iam.identity_provider', id: 'id', column: 'client_secret_enc', storage: 'bytea', context: providerContext },
      { table: 'iam.signing_key', id: 'kid', column: 'private_key_sealed', storage: 'jsonb', context: signingKeyContext },
    ] },
    async register(ctx) {
      log = ctx.log;
      const d = (deps = build(ctx));
      await syncBuiltinRoles(ctx.db);
      await d.keys.ensure();
      const t = setInterval(() => void d.keys.maintain().catch((e) => ctx.log.warn({ err: (e as Error).message }, 'signing key maintenance failed')), 3_600_000);
      t.unref();
      ctx.http((app) => installGuard(app, d.authn));
      ctx.routes(authRoutes(d));
      ctx.routes(adminRoutes(d));
      ctx.routes(meRoutes(d, ctx.cfg));
      ctx.routes(setupRoutes(d));
      ctx.routes(ssoRoutes(d));
      // Sign-ins that were started and never finished, and stale second-factor steps.
      ctx.periodic('iam.purge', 60 * 60_000, async () => {
        await ctx.db.system(async (tx) => {
          await sql`DELETE FROM iam.sso_login WHERE expires_at < now()`.execute(tx);
          await sql`DELETE FROM iam.mfa_challenge WHERE expires_at < now() - interval '1 day'`.execute(tx);
        });
      });
      ctx.routes(jwksRoute(d), { root: true });
      ctx.realtimeAuth(async (h) => {
        const cred = typeof h.auth.token === 'string' ? h.auth.token : null;
        if (!cred) return null;
        try {
          const p = await d.authn.authenticate(cred, null);
          if (p.restrict) return null;
          return { tenantId: p.tenantId, canSee: await realtimeFilter(d.db, p) };
        } catch { return null; }
      });
    },
    async started() {
      if (!deps || !log) return;
      if (await needsSetup(deps.db)) log.warn({ setup_token: await deps.setupToken() }, 'FiberCore has no users yet: open the web UI and complete setup with this setup token (also: `node server.js setup-token`)');
    },
    commands: {
      'setup-token': {
        help: 'Print the first-run setup token.',
        async run(ctx) {
          const d = build(ctx);
          process.stdout.write(`${await d.setupToken()}\n`);
          if (!(await needsSetup(ctx.db))) process.stderr.write('note: setup was already completed\n');
          return 0;
        },
      },
      'sso-disable': {
        help: 'sso-disable <key>: turn off a single sign-on provider (when it is broken and enforced, so passwords work again).',
        async run(ctx, args) {
          const key = args[0];
          if (!key) { process.stderr.write('usage: sso-disable <key>\n'); return 64; }
          const r = await ctx.db.system(async (tx) => {
            const p = (await sql<{ id: string; tenant_id: string }>`UPDATE iam.identity_provider SET enabled = false WHERE key = ${key} RETURNING id, tenant_id`.execute(tx)).rows[0];
            if (p) await recordAudit(tx, { tenantId: p.tenant_id, actor: { type: 'system', id: null, label: 'cli' }, action: 'identity_provider.disable', targetType: 'identity_provider', targetId: p.id, metadata: { via: 'cli' } });
            return p;
          });
          if (!r) { process.stderr.write(`no identity provider with key ${key}\n`); return 1; }
          process.stdout.write(`identity provider ${key} disabled: its users sign in with a password (reset-password <email> if they have none)\n`);
          return 0;
        },
      },
      'reset-password': {
        help: 'reset-password <email>: set a temporary password, unlock the account and end its sessions.',
        async run(ctx, args) {
          const email = args[0];
          if (!email) { process.stderr.write('usage: reset-password <email>\n'); return 64; }
          const d = build(ctx);
          const temp = randomBytes(12).toString('base64url');
          const hash = await d.hasher.hash(temp);
          const n = await ctx.db.system(async (tx) => {
            const u = (await sql<{ id: string }>`UPDATE iam.user SET password_hash = ${hash}, must_change_password = true, password_changed_at = now(),
                failed_login_count = 0, locked_until = NULL, status = CASE WHEN status = 'locked' THEN 'active' ELSE status END
              WHERE lower(email) = lower(${email}) RETURNING id`.execute(tx)).rows;
            for (const r of u) {
              await d.auth.revokeAllSessions(tx, r.id, 'admin');
              const tid = (await sql<{ t: string }>`SELECT tenant_id AS t FROM iam.user WHERE id = ${r.id}`.execute(tx)).rows[0]!.t;
              await recordAudit(tx, { tenantId: tid, actor: { type: 'system', id: null, label: 'cli' }, action: 'user.reset_password', targetType: 'user', targetId: r.id, metadata: { via: 'cli', unlocked: true } });
            }
            return u.length;
          });
          if (!n) { process.stderr.write(`no user with email ${email}\n`); return 1; }
          process.stdout.write(`temporary password for ${email} (${n} account${n > 1 ? 's' : ''}): ${temp}\nthe user must change it at the next sign-in\n`);
          return 0;
        },
      },
    },
  };
}

export const iamModule = createIamModule();
