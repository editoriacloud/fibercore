-- 340_sso.sql : single sign-on through OpenID Connect (FC-P10-011, FR-IAM-009).
--
-- A tenant configures identity providers (Keycloak, Microsoft Entra ID,
-- Google Workspace, Okta, Authentik ...). Users sign in there; FiberCore
-- receives an ID token through the authorization-code flow with PKCE,
-- verifies it, and opens its own session exactly as a password sign-in does.

CREATE TABLE iam.identity_provider (
  id                 uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  -- In the sign-in URL (/auth/sso/<key>/start), so unique across tenants.
  key                text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  issuer             text NOT NULL,
  client_id          text NOT NULL,
  -- Sealed with the master key (AES-256-GCM, bound to the row id). NULL: a
  -- public client that authenticates with PKCE alone.
  client_secret_enc  bytea,
  scopes             text[] NOT NULL DEFAULT '{openid,email,profile}',
  -- Home-realm discovery: an email in one of these domains signs in here.
  email_domains      text[] NOT NULL DEFAULT '{}',
  show_on_login      boolean NOT NULL DEFAULT true,
  -- Create a user at the first sign-in (just-in-time provisioning).
  auto_create        boolean NOT NULL DEFAULT false,
  default_role_id    uuid REFERENCES iam.role(id) ON DELETE SET NULL,
  -- Claim with the user's groups; a dotted path reaches nested claims
  -- (Keycloak: realm_access.roles).
  groups_claim       text NOT NULL DEFAULT 'groups',
  -- [{group, role_id, scope_type, scope_id}]. Non-empty: the IdP decides the
  -- user's roles at every sign-in.
  role_mappings      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(role_mappings) = 'array'),
  -- Link to an existing user by email even without email_verified (Entra ID
  -- does not send it).
  trust_email        boolean NOT NULL DEFAULT false,
  -- Users linked to this provider cannot sign in with a password.
  enforce            boolean NOT NULL DEFAULT false,
  enabled            boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
SELECT fc.enable_tenant_rls('iam.identity_provider');
SELECT fc.track_updates('iam.identity_provider');

-- A user is linked to at most one provider, by the provider's stable "sub".
ALTER TABLE iam.user ADD COLUMN idp_id uuid,
  ADD CONSTRAINT user_idp_fk FOREIGN KEY (tenant_id, idp_id) REFERENCES iam.identity_provider (tenant_id, id),
  ADD CONSTRAINT user_idp_link_ck CHECK ((idp_id IS NULL) = (external_idp_subject IS NULL));
CREATE UNIQUE INDEX user_idp_subject_uq ON iam.user (idp_id, external_idp_subject) WHERE idp_id IS NOT NULL;

-- One sign-in in progress: between the redirect to the provider and its
-- answer (at most 10 minutes). Single use; bound to the browser that started
-- it by the hash of a cookie, so a code cannot be replayed in another browser.
CREATE TABLE iam.sso_login (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL,
  provider_id    uuid NOT NULL,
  state_hash     bytea NOT NULL UNIQUE,
  browser_hash   bytea NOT NULL,
  nonce          text NOT NULL,
  code_verifier  text NOT NULL,
  return_to      text NOT NULL DEFAULT '/',
  ip             inet,
  user_agent     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, provider_id) REFERENCES iam.identity_provider (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX sso_login_expiry_idx ON iam.sso_login (expires_at);
SELECT fc.enable_tenant_rls('iam.sso_login');

-- How the first factor was proven ('pwd' or 'sso'), so tokens carry the right
-- "amr" after the second factor and after every refresh.
ALTER TABLE iam.mfa_challenge ADD COLUMN first_factor text NOT NULL DEFAULT 'pwd' CHECK (first_factor IN ('pwd', 'sso'));
ALTER TABLE iam.session ADD COLUMN first_factor text NOT NULL DEFAULT 'pwd' CHECK (first_factor IN ('pwd', 'sso'));
