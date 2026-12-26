/**
 * Device credential sets (FR-INV-007, D49). The secret part is sealed with
 * envelope encryption bound to the row (AAD "inv.credential_set:<id>") and
 * is never returned by any API: responses list only which secret fields are
 * set. Drivers (module 5) obtain plaintext through openCredential().
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { type Keyring, type Sealed } from '../../platform/crypto.ts';
import type { Database, Tx } from '../../platform/db.ts';
import type { SealedColumn } from '../../platform/keyrotation.ts';
import { isUniqueViolation } from '../../platform/db.ts';
import { Problem } from '../../platform/errors.ts';
import { emit } from '../../platform/outbox.ts';
import { auditInTx } from '../audit/hook.ts';
import { diff } from '../audit/service.ts';
import { principalOf } from '../iam/guard.ts';
import { etag, idParams, ifMatch } from '../iam/http.ts';
import { assertTenantWide, isFkViolation } from './scope.ts';

export const KINDS = ['ssh', 'telnet', 'snmp_v2c', 'snmp_v3', 'netconf', 'http_api'] as const;
export type CredentialKind = (typeof KINDS)[number];

const str = (max = 256) => ({ type: 'string', minLength: 1, maxLength: max });
/** Per kind: non-secret params and secret fields (JSON schema), and which secret fields are required. */
const SPEC: Record<CredentialKind, { params: Record<string, unknown>; paramsRequired: string[]; secret: Record<string, unknown>; secretRequired: string[] }> = {
  ssh: { params: { username: str(64) }, paramsRequired: ['username'], secret: { password: str(), enable_password: str(), private_key: str(16384), passphrase: str() }, secretRequired: [] },
  telnet: { params: { username: str(64) }, paramsRequired: ['username'], secret: { password: str(), enable_password: str() }, secretRequired: ['password'] },
  snmp_v2c: { params: {}, paramsRequired: [], secret: { read_community: str(64), write_community: str(64) }, secretRequired: ['read_community'] },
  snmp_v3: {
    params: { username: str(64), security_level: { type: 'string', enum: ['noAuthNoPriv', 'authNoPriv', 'authPriv'] }, auth_protocol: { type: 'string', enum: ['md5', 'sha', 'sha224', 'sha256', 'sha384', 'sha512'] }, priv_protocol: { type: 'string', enum: ['des', 'aes', 'aes256b', 'aes256r'] } },
    paramsRequired: ['username', 'security_level'], secret: { auth_key: { type: 'string', minLength: 8, maxLength: 256 }, priv_key: { type: 'string', minLength: 8, maxLength: 256 } }, secretRequired: [],
  },
  netconf: { params: { username: str(64) }, paramsRequired: ['username'], secret: { password: str(), private_key: str(16384) }, secretRequired: [] },
  http_api: { params: { username: str(64), base_path: str(200) }, paramsRequired: [], secret: { password: str(), token: str(4096) }, secretRequired: [] },
};

/** Which credential kinds each OLT credential slot accepts. */
export const SLOT_KINDS = { cli_credential_id: ['ssh', 'telnet'], snmp_credential_id: ['snmp_v2c', 'snmp_v3'], netconf_credential_id: ['netconf', 'http_api'] } as const;

function validate(kind: CredentialKind, params: Record<string, unknown>, secret: Record<string, unknown> | undefined, creating: boolean) {
  const sp = SPEC[kind];
  const errors: { path: string; code: string; message: string }[] = [];
  for (const k of Object.keys(params)) if (!(k in sp.params)) errors.push({ path: `/params/${k}`, code: 'unknown_field', message: `not used by ${kind}` });
  for (const k of sp.paramsRequired) if (params[k] === undefined) errors.push({ path: `/params/${k}`, code: 'required', message: 'required' });
  for (const [k, v] of Object.entries(params)) {
    const s = sp.params[k] as { enum?: string[]; maxLength?: number } | undefined;
    if (s && (typeof v !== 'string' || !v || (s.enum && !s.enum.includes(v)) || (s.maxLength && v.length > s.maxLength))) errors.push({ path: `/params/${k}`, code: 'invalid', message: s.enum ? `one of ${s.enum.join(', ')}` : 'a non-empty string' });
  }
  if (secret) {
    for (const k of Object.keys(secret)) if (!(k in sp.secret)) errors.push({ path: `/secret/${k}`, code: 'unknown_field', message: `not used by ${kind}` });
    for (const [k, v] of Object.entries(secret)) {
      const s = sp.secret[k] as { minLength?: number; maxLength?: number } | undefined;
      if (s && (typeof v !== 'string' || v.length < (s.minLength ?? 1) || v.length > (s.maxLength ?? 256))) errors.push({ path: `/secret/${k}`, code: 'invalid', message: `a string of ${s.minLength ?? 1}–${s.maxLength ?? 256} characters` });
    }
    for (const k of sp.secretRequired) if (secret[k] === undefined) errors.push({ path: `/secret/${k}`, code: 'required', message: 'required' });
    if ((kind === 'ssh' || kind === 'netconf') && !secret.password && !secret.private_key) errors.push({ path: '/secret', code: 'required', message: 'a password or a private_key' });
  } else if (creating) errors.push({ path: '/secret', code: 'required', message: 'required' });
  if (kind === 'snmp_v3') {
    const lvl = params.security_level;
    const need = lvl === 'authPriv' ? ['auth', 'priv'] : lvl === 'authNoPriv' ? ['auth'] : [];
    for (const n of need) {
      if (!params[`${n}_protocol`]) errors.push({ path: `/params/${n}_protocol`, code: 'required', message: `required for ${lvl}` });
      if (secret && !secret[`${n}_key`]) errors.push({ path: `/secret/${n}_key`, code: 'required', message: `required for ${lvl}` });
    }
  }
  if (errors.length) throw new Problem('validation_failed', 'The credential set is not valid.', { errors });
}

const ctx = (id: string) => `inv.credential_set:${id}`;
/** For master-key rotation (FC-P10-013); kek_id follows the wrapping key. */
export const SEALED_CREDENTIALS: SealedColumn = { table: 'inv.credential_set', id: 'id', column: 'secret_enc', storage: 'bytea', context: ctx, kidColumn: 'kek_id' };
const sealFor = (master: Keyring, id: string, secret: Record<string, unknown>) => Buffer.from(JSON.stringify(master.seal(JSON.stringify(secret), ctx(id))));

export interface OpenedCredential { id: string; kind: CredentialKind; params: Record<string, string>; secret: Record<string, string> }

/** Plaintext for a driver session (module 5). Never log or return the result. */
export async function openCredential(tx: Tx, master: Keyring, id: string): Promise<OpenedCredential> {
  const r = (await sql<{ kind: CredentialKind; params: Record<string, string>; secret_enc: Buffer }>`SELECT kind, params, secret_enc FROM inv.credential_set WHERE id = ${id}`.execute(tx)).rows[0];
  if (!r) throw new Problem('not_found', 'No such credential set.');
  const secret = JSON.parse(master.open(JSON.parse(r.secret_enc.toString()) as Sealed, ctx(id))) as Record<string, string>;
  return { id, kind: r.kind, params: r.params, secret };
}

const SELECT = sql`SELECT c.id, c.name, c.kind, c.params, c.rotated_at, c.created_at, c.updated_at, c.version, c.secret_fields,
  (SELECT count(*)::int FROM inv.olt o WHERE o.deleted_at IS NULL AND c.id IN (o.cli_credential_id, o.snmp_credential_id, o.netconf_credential_id)) AS used_by_olts
  FROM inv.credential_set c`;

export function credentialRoutes(db: Database, master: Keyring) {
  return async (api: FastifyInstance) => {
    api.get('/credential-sets', { config: { permission: 'olt:read' } }, async (req) => {
      const p = principalOf(req);
      return { data: await db.tenant(p.tenantId, async (tx) => (await sql`${SELECT} ORDER BY c.name`.execute(tx)).rows), page: { has_more: false, next_cursor: null } };
    });
    api.get('/credential-sets/:id', { config: { permission: 'olt:read' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      const r = await db.tenant(p.tenantId, async (tx) => (await sql<{ version: number }>`${SELECT} WHERE c.id = ${(req.params as { id: string }).id}`.execute(tx)).rows[0]);
      if (!r) throw new Problem('not_found', 'No such credential set.');
      return reply.header('etag', etag(r.version)).send(r);
    });

    const body = (required: string[]) => ({ type: 'object', additionalProperties: false, required, minProperties: 1, properties: {
      name: { type: 'string', minLength: 1, maxLength: 100 }, kind: { type: 'string', enum: KINDS },
      params: { type: 'object', maxProperties: 10 }, secret: { type: 'object', minProperties: 1, maxProperties: 10 } } });

    api.post('/credential-sets', { config: { permission: 'olt:write' }, schema: { body: body(['name', 'kind', 'secret']) } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'olt:write');
      const b = req.body as { name: string; kind: CredentialKind; params?: Record<string, unknown>; secret: Record<string, unknown> };
      validate(b.kind, b.params ?? {}, b.secret, true);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const id = (await sql<{ id: string }>`SELECT fc.uuid_v7() AS id`.execute(tx)).rows[0]!.id;
          await sql`INSERT INTO inv.credential_set (id, tenant_id, name, kind, params, secret_enc, kek_id, secret_fields)
            VALUES (${id}, ${p.tenantId}, ${b.name}, ${b.kind}, ${JSON.stringify(b.params ?? {})}::jsonb, ${sealFor(master, id, b.secret)}, ${master.kid}, ${Object.keys(b.secret).sort()}::text[])`.execute(tx);
          await auditInTx(req, tx, { targetId: id, metadata: { name: b.name, kind: b.kind, secret_fields: Object.keys(b.secret).sort() } });
          return (await sql<{ id: string; version: number }>`${SELECT} WHERE c.id = ${id}`.execute(tx)).rows[0]!;
        });
        return reply.code(201).header('location', `/api/v1/credential-sets/${r.id}`).header('etag', etag(r.version)).send(r);
      } catch (e) {
        if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'A credential set with this name already exists.', { field: 'name' });
        throw e;
      }
    });

    api.patch('/credential-sets/:id', { config: { permission: 'olt:write' }, schema: { params: idParams(), body: body([]) } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'olt:write');
      const id = (req.params as { id: string }).id;
      const b = req.body as { name?: string; kind?: CredentialKind; params?: Record<string, unknown>; secret?: Record<string, unknown> };
      const want = ifMatch(req);
      try {
        const r = await db.tenant(p.tenantId, async (tx) => {
          const cur = (await sql<{ kind: CredentialKind; name: string; params: Record<string, unknown>; version: number; secret_fields: string[] }>`SELECT kind, name, params, version, secret_fields FROM inv.credential_set WHERE id = ${id} FOR UPDATE`.execute(tx)).rows[0];
          if (!cur) throw new Problem('not_found', 'No such credential set.');
          if (want !== null && cur.version !== want) throw new Problem('version_mismatch', `The credential set is at version ${cur.version}.`);
          if (b.kind && b.kind !== cur.kind) throw new Problem('validation_failed', 'The kind of a credential set cannot change. Create a new one.');
          const params = b.params ?? cur.params;
          if (b.params && !b.secret && cur.kind === 'snmp_v3') throw new Problem('validation_failed', 'Changing SNMPv3 parameters needs the keys again in secret.');
          validate(cur.kind, params, b.secret, false);
          await sql`UPDATE inv.credential_set SET name = coalesce(${b.name ?? null}, name), params = ${JSON.stringify(params)}::jsonb
              ${b.secret ? sql`, secret_enc = ${sealFor(master, id, b.secret)}, kek_id = ${master.kid}, secret_fields = ${Object.keys(b.secret).sort()}::text[], rotated_at = now()` : sql``}
            WHERE id = ${id}`.execute(tx);
          const changes = diff({ name: cur.name, params: cur.params }, { name: b.name ?? cur.name, params }) ?? {};
          if (b.secret) changes.secret = ['[redacted]', '[redacted]'];
          await auditInTx(req, tx, { changes: Object.keys(changes).length ? changes : null });
          await emit(tx, { tenantId: p.tenantId, type: 'credential_set.updated', subjectType: 'credential_set', subjectId: id, data: { secret_rotated: !!b.secret } });
          return (await sql<{ version: number }>`${SELECT} WHERE c.id = ${id}`.execute(tx)).rows[0]!;
        });
        return reply.header('etag', etag(r.version)).send(r);
      } catch (e) {
        if (isUniqueViolation(e)) throw new Problem('duplicate_identifier', 'A credential set with this name already exists.', { field: 'name' });
        throw e;
      }
    });

    api.delete('/credential-sets/:id', { config: { permission: 'olt:write' }, schema: { params: idParams() } }, async (req, reply) => {
      const p = principalOf(req);
      assertTenantWide(p, 'olt:write');
      const id = (req.params as { id: string }).id;
      try {
        await db.tenant(p.tenantId, async (tx) => {
          const n = Number((await sql`DELETE FROM inv.credential_set WHERE id = ${id}`.execute(tx)).numAffectedRows ?? 0);
          if (!n) throw new Problem('not_found', 'No such credential set.');
          await auditInTx(req, tx);
        });
      } catch (e) {
        if (isFkViolation(e)) throw new Problem('conflict', 'OLTs still use this credential set (removed OLTs included). Point them at another set first.');
        throw e;
      }
      return reply.code(204).send();
    });
  };
}
