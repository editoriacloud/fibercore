-- =============================================================================
-- 220_audit.sql : audit sealing and verification (Phase 8 module 3, FC-P8-003)
--
-- Rows are chained per tenant in the order the sealer assigns `seq` (not by
-- occurred_at: a transaction that commits late must not break the chain).
--   hash(n) = SHA-256(hash(n-1) || audit.canonical(row n))      hash(0) = ''
-- audit.canonical() is the exact byte string that is hashed. It is defined
-- here in SQL so that the chain can be checked outside the application with
-- nothing but psql (see FC-P8-003 §4).
-- =============================================================================

CREATE INDEX audit_entry_seq_idx ON audit.entry (tenant_id, seq) WHERE seq IS NOT NULL;

-- Canonical form: jsonb text of a fixed object. jsonb sorts keys and prints
-- values deterministically; time is integer microseconds since the epoch.
CREATE OR REPLACE FUNCTION audit.canonical(e audit.entry, p_seq bigint)
RETURNS bytea
LANGUAGE sql IMMUTABLE
AS $$
  SELECT convert_to(jsonb_build_object(
    'v', 1,
    'seq', p_seq,
    'id', e.id,
    'tenant_id', e.tenant_id,
    'occurred_us', (extract(epoch FROM e.occurred_at) * 1000000)::bigint,
    'actor_type', e.actor_type,
    'actor_id', e.actor_id,
    'actor_label', e.actor_label,
    'action', e.action,
    'outcome', e.outcome,
    'target_type', e.target_type,
    'target_id', e.target_id,
    'changes', e.changes,
    'metadata', e.metadata,
    'ip', host(e.ip),
    'user_agent', e.user_agent,
    'request_id', e.request_id)::text, 'UTF8')
$$;

-- Seal up to p_max unsealed rows of one tenant. Safe to run concurrently:
-- the chain head row is locked for the duration.
CREATE OR REPLACE FUNCTION audit.seal(p_tenant uuid, p_max integer DEFAULT 5000)
RETURNS TABLE (sealed integer, last_seq bigint, last_hash bytea)
LANGUAGE plpgsql
AS $$
DECLARE
  h   audit.chain_head%ROWTYPE;
  e   audit.entry%ROWTYPE;
  n   integer := 0;
  s   bigint;
  ph  bytea;
  nh  bytea;
BEGIN
  INSERT INTO audit.chain_head (tenant_id) VALUES (p_tenant) ON CONFLICT DO NOTHING;
  SELECT * INTO h FROM audit.chain_head ch WHERE ch.tenant_id = p_tenant FOR UPDATE;
  s := h.last_seq; ph := h.last_hash;
  FOR e IN SELECT * FROM audit.entry ae WHERE ae.tenant_id = p_tenant AND ae.hash IS NULL
            ORDER BY ae.occurred_at, ae.id LIMIT p_max LOOP
    s := s + 1;
    nh := sha256(coalesce(ph, '\x'::bytea) || audit.canonical(e, s));
    UPDATE audit.entry ae SET seq = s, prev_hash = ph, hash = nh WHERE ae.id = e.id AND ae.occurred_at = e.occurred_at;
    ph := nh; n := n + 1;
  END LOOP;
  IF n > 0 THEN
    UPDATE audit.chain_head ch SET last_seq = s, last_hash = ph, last_sealed_at = now() WHERE ch.tenant_id = p_tenant;
  END IF;
  sealed := n; last_seq := s; last_hash := ph;
  RETURN NEXT;
END;
$$;

-- Recompute the chain of one tenant from p_from_seq (default: the first row
-- still kept; older partitions may have been archived and dropped). Reports
-- the first problem found, if any.
CREATE OR REPLACE FUNCTION audit.verify(p_tenant uuid, p_from_seq bigint DEFAULT NULL)
RETURNS TABLE (ok boolean, checked bigint, first_seq bigint, last_seq bigint, bad_seq bigint, reason text, unsealed bigint)
LANGUAGE plpgsql
AS $$
DECLARE
  e        audit.entry%ROWTYPE;
  expect_s bigint;
  ph       bytea;
  started  boolean := false;
  h        audit.chain_head%ROWTYPE;
BEGIN
  ok := true; checked := 0; reason := NULL; bad_seq := NULL;
  SELECT count(*) INTO unsealed FROM audit.entry ae WHERE ae.tenant_id = p_tenant AND ae.hash IS NULL;
  FOR e IN SELECT * FROM audit.entry ae WHERE ae.tenant_id = p_tenant AND ae.seq IS NOT NULL
            AND ae.seq >= coalesce(p_from_seq, 0) ORDER BY ae.seq LOOP
    IF NOT started THEN
      started := true; first_seq := e.seq; expect_s := e.seq;
      -- The first row checked anchors on its stored prev_hash, which must be empty only for seq 1.
      IF e.seq = 1 AND e.prev_hash IS NOT NULL THEN ok := false; bad_seq := e.seq; reason := 'first entry has a previous hash'; EXIT; END IF;
      ph := e.prev_hash;
    END IF;
    IF e.seq <> expect_s THEN ok := false; bad_seq := expect_s; reason := 'entry missing from the chain'; EXIT; END IF;
    IF e.prev_hash IS DISTINCT FROM ph THEN ok := false; bad_seq := e.seq; reason := 'previous hash does not match'; EXIT; END IF;
    IF e.hash IS DISTINCT FROM sha256(coalesce(ph, '\x'::bytea) || audit.canonical(e, e.seq)) THEN
      ok := false; bad_seq := e.seq; reason := 'entry content was changed'; EXIT;
    END IF;
    ph := e.hash; expect_s := e.seq + 1; checked := checked + 1; last_seq := e.seq;
  END LOOP;
  IF ok THEN
    SELECT * INTO h FROM audit.chain_head ch WHERE ch.tenant_id = p_tenant;
    IF h.tenant_id IS NOT NULL AND h.last_seq > 0 AND (h.last_seq <> coalesce(last_seq, 0) OR h.last_hash IS DISTINCT FROM ph) THEN
      ok := false; bad_seq := coalesce(last_seq, 0) + 1; reason := 'entries at the end of the chain are missing';
    END IF;
  END IF;
  RETURN NEXT;
END;
$$;
