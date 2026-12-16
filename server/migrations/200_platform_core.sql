-- =============================================================================
-- 200_platform_core.sql : Phase 8 module 1 (platform core). Expand-only (D48).
--   * ops.job becomes its own durable queue (D44): leases, retry back-off,
--     attempt limits, and a claim index. Lower priority number runs first.
--   * ops.lease gets a takeover helper that bumps the fencing token.
-- =============================================================================

ALTER TABLE ops.job
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN run_after        timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN max_attempts     smallint    NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 50);

-- Claim order: priority (0 = most urgent), then due time, then age (UUIDv7).
CREATE INDEX job_claim_idx ON ops.job (priority, run_after, id) WHERE status = 'queued';
-- One writer per OLT (D31), enforced by the database: two workers racing to
-- claim jobs for the same OLT cannot both succeed; the loser retries.
CREATE UNIQUE INDEX job_one_running_per_olt ON ops.job (olt_id) WHERE status = 'running' AND olt_id IS NOT NULL;
-- Expired leases of crashed workers are found here.
CREATE INDEX job_lease_idx ON ops.job (lease_expires_at) WHERE status = 'running';

-- Acquire or renew a lease. A takeover (new holder) increments the fencing
-- token; the holder passes the token with its writes so a stalled former
-- holder is rejected (FC-P7-001 §7.3, D44). Returns NULL when someone else
-- holds an unexpired lease.
CREATE OR REPLACE FUNCTION ops.acquire_lease(p_resource text, p_holder text, p_ttl interval)
RETURNS bigint
LANGUAGE sql
AS $$
  INSERT INTO ops.lease AS l (resource, holder, acquired_at, expires_at, fencing)
  VALUES (p_resource, p_holder, now(), now() + p_ttl, 1)
  ON CONFLICT (resource) DO UPDATE
     SET holder      = EXCLUDED.holder,
         acquired_at = CASE WHEN l.holder = EXCLUDED.holder THEN l.acquired_at ELSE now() END,
         expires_at  = EXCLUDED.expires_at,
         fencing     = CASE WHEN l.holder = EXCLUDED.holder THEN l.fencing ELSE l.fencing + 1 END
   WHERE l.holder = EXCLUDED.holder OR l.expires_at < now()
  RETURNING fencing;
$$;

-- Unconditional takeover, used when leadership is already proven by the
-- session advisory lock: always bumps the token.
CREATE OR REPLACE FUNCTION ops.take_lease(p_resource text, p_holder text, p_ttl interval)
RETURNS bigint
LANGUAGE sql
AS $$
  INSERT INTO ops.lease AS l (resource, holder, acquired_at, expires_at, fencing)
  VALUES (p_resource, p_holder, now(), now() + p_ttl, 1)
  ON CONFLICT (resource) DO UPDATE
     SET holder = EXCLUDED.holder, acquired_at = now(), expires_at = EXCLUDED.expires_at, fencing = l.fencing + 1
  RETURNING fencing;
$$;

-- True when p_token is still the current token for the resource.
CREATE OR REPLACE FUNCTION ops.fencing_valid(p_resource text, p_token bigint)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$ SELECT EXISTS (SELECT 1 FROM ops.lease WHERE resource = p_resource AND fencing = p_token) $$;

-- One row: this installation's identity, used in CloudEvent `source`
-- (/fibercore/<installation>/tenants/<tenant>, P4 §10.1). Survives key rotation.
CREATE TABLE ops.installation (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  singleton   boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
  created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ops.installation DEFAULT VALUES;
