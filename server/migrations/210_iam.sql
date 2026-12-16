-- =============================================================================
-- 210_iam.sql : Phase 8 module 2 (IAM). Expand-only (D48).
-- =============================================================================

-- Access-token signing keys (EdDSA / Ed25519). Platform-level: no tenant.
-- The private key is envelope-encrypted with the master key (D49); the public
-- half is published at /.well-known/jwks.json until `expires_at`.
CREATE TABLE iam.signing_key (
  kid                 text PRIMARY KEY,
  alg                 text NOT NULL DEFAULT 'EdDSA' CHECK (alg = 'EdDSA'),
  public_jwk          jsonb NOT NULL,
  private_key_sealed  jsonb NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sign_until          timestamptz NOT NULL,   -- new tokens are signed with the newest key still in this window
  expires_at          timestamptz NOT NULL,   -- verification stops (sign_until + max token lifetime)
  CHECK (expires_at > sign_until)
);

-- Pending second-factor step of a login: opaque, single-use, short-lived,
-- with an attempt limit.
CREATE TABLE iam.mfa_challenge (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  attempts    smallint NOT NULL DEFAULT 0,
  used_at     timestamptz,
  ip          inet,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX mfa_challenge_expiry_idx ON iam.mfa_challenge (expires_at);
SELECT fc.enable_tenant_rls('iam.mfa_challenge');

-- TOTP replay protection: the last accepted 30-second time step.
ALTER TABLE iam.mfa_factor ADD COLUMN last_step bigint;

-- Users must change an administrator-set password at next login.
ALTER TABLE iam.user ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN iam.user.password_hash IS 'scrypt PHC-style string scrypt$<logN>$<r>$<p>$<salt>$<hash> (D49); NULL for SSO-only';
