-- =============================================================================
-- 010_iam.sql : tenants, users, roles, credentials for API access, sessions
-- =============================================================================

CREATE TABLE iam.tenant (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  parent_id     uuid REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  kind          text NOT NULL DEFAULT 'operator'
                CHECK (kind IN ('system', 'operator', 'reseller')),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name          text NOT NULL,
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'suspended', 'deleted')),
  settings      jsonb NOT NULL DEFAULT '{}',   -- timezone, locale, units, branding
  quotas        jsonb NOT NULL DEFAULT '{}',   -- max_olts, max_onus, api_rate, retention
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1,
  CHECK (kind <> 'reseller' OR parent_id IS NOT NULL)
);
CREATE INDEX tenant_parent_idx ON iam.tenant (parent_id) WHERE parent_id IS NOT NULL;
SELECT fc.track_updates('iam.tenant');
-- A tenant sees itself and its direct children (resellers).
ALTER TABLE iam.tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON iam.tenant
  USING (fc.is_system() OR id = fc.current_tenant() OR parent_id = fc.current_tenant())
  WITH CHECK (fc.is_system() OR id = fc.current_tenant() OR parent_id = fc.current_tenant());

CREATE TABLE iam.user (
  id                   uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id            uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  email                text NOT NULL CHECK (position('@' IN email) > 1),
  display_name         text NOT NULL,
  password_hash        text,                    -- argon2id PHC string; NULL for SSO-only
  status               text NOT NULL DEFAULT 'invited'
                       CHECK (status IN ('invited', 'active', 'locked', 'disabled')),
  locale               text,
  timezone             text,
  mfa_required         boolean NOT NULL DEFAULT false,
  failed_login_count   integer NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  last_login_at        timestamptz,
  password_changed_at  timestamptz,
  external_idp_subject text,                    -- OIDC "sub" when SSO-linked
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
-- Email is globally unique so login can resolve the tenant from the address.
CREATE UNIQUE INDEX user_email_uq ON iam.user (lower(email));
CREATE INDEX user_tenant_idx ON iam.user (tenant_id, status);
SELECT fc.track_updates('iam.user');
SELECT fc.enable_tenant_rls('iam.user');

-- Roles: permissions are keys from the code-defined catalogue ("onu:provision").
-- Built-in roles have tenant_id NULL and are visible to every tenant.
CREATE TABLE iam.role (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid REFERENCES iam.tenant(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  name         text NOT NULL,
  description  text,
  permissions  text[] NOT NULL DEFAULT '{}',
  is_builtin   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  CHECK (is_builtin = (tenant_id IS NULL))
);
CREATE UNIQUE INDEX role_key_uq ON iam.role (tenant_id, key) NULLS NOT DISTINCT;
SELECT fc.track_updates('iam.role');
ALTER TABLE iam.role ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.role FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON iam.role FOR SELECT
  USING (fc.is_system() OR tenant_id IS NULL OR tenant_id = fc.current_tenant());
CREATE POLICY tenant_write ON iam.role FOR ALL
  USING (fc.is_system() OR tenant_id = fc.current_tenant())
  WITH CHECK (fc.is_system() OR tenant_id = fc.current_tenant());

CREATE TABLE iam.role_assignment (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  role_id     uuid NOT NULL REFERENCES iam.role(id) ON DELETE CASCADE,
  scope_type  text NOT NULL DEFAULT 'tenant' CHECK (scope_type IN ('tenant', 'site', 'olt')),
  scope_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE,
  CHECK ((scope_type = 'tenant') = (scope_id IS NULL))
);
CREATE UNIQUE INDEX role_assignment_uq
  ON iam.role_assignment (user_id, role_id, scope_type, scope_id) NULLS NOT DISTINCT;
SELECT fc.enable_tenant_rls('iam.role_assignment');

CREATE TABLE iam.api_key (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  name           text NOT NULL,
  prefix         text NOT NULL UNIQUE,          -- public lookup part, e.g. "fc_live_8f3k2a"
  secret_hash    text NOT NULL,                 -- SHA-256/HMAC of the secret part
  scopes         text[] NOT NULL DEFAULT '{}',  -- subset of creator's permissions
  allowed_cidrs  cidr[],
  expires_at     timestamptz,
  last_used_at   timestamptz,
  last_used_ip   inet,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz
);
CREATE INDEX api_key_tenant_idx ON iam.api_key (tenant_id) WHERE revoked_at IS NULL;
SELECT fc.enable_tenant_rls('iam.api_key');

CREATE TABLE iam.oauth_client (
  id                 uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  client_id          text NOT NULL UNIQUE,
  secret_hash        text NOT NULL,
  name               text NOT NULL,
  scopes             text[] NOT NULL DEFAULT '{}',
  token_ttl_seconds  integer NOT NULL DEFAULT 3600 CHECK (token_ttl_seconds BETWEEN 60 AND 86400),
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz
);
SELECT fc.enable_tenant_rls('iam.oauth_client');

-- A session = one refresh-token family (one login on one device).
CREATE TABLE iam.session (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id     uuid NOT NULL,
  user_id       uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  ip            inet,
  user_agent    text,
  mfa_verified  boolean NOT NULL DEFAULT false,
  revoked_at    timestamptz,
  revoked_reason text CHECK (revoked_reason IN ('logout', 'admin', 'reuse_detected', 'password_change', 'expired')),
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX session_user_idx ON iam.session (user_id) WHERE revoked_at IS NULL;
SELECT fc.enable_tenant_rls('iam.session');

CREATE TABLE iam.refresh_token (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL,
  session_id   uuid NOT NULL REFERENCES iam.session(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,
  parent_id    uuid REFERENCES iam.refresh_token(id) ON DELETE SET NULL,
  issued_at    timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz             -- set on rotation; reuse of a used token => revoke family
);
CREATE INDEX refresh_token_session_idx ON iam.refresh_token (session_id);
SELECT fc.enable_tenant_rls('iam.refresh_token');

CREATE TABLE iam.mfa_factor (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL,
  user_id        uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('totp', 'webauthn')),
  label          text,
  secret_enc     bytea,                   -- TOTP seed (envelope-encrypted)
  credential_id  bytea,                   -- WebAuthn
  public_key     bytea,                   -- WebAuthn
  sign_count     bigint,
  confirmed_at   timestamptz,
  last_used_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE,
  CHECK (kind <> 'totp' OR secret_enc IS NOT NULL),
  CHECK (kind <> 'webauthn' OR (credential_id IS NOT NULL AND public_key IS NOT NULL))
);
CREATE INDEX mfa_factor_user_idx ON iam.mfa_factor (user_id);
SELECT fc.enable_tenant_rls('iam.mfa_factor');

CREATE TABLE iam.mfa_recovery_code (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  code_hash   text NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX mfa_recovery_user_idx ON iam.mfa_recovery_code (user_id) WHERE used_at IS NULL;
SELECT fc.enable_tenant_rls('iam.mfa_recovery_code');

CREATE TABLE iam.password_reset (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('iam.password_reset');
