-- 350_collector_keys.sql : pinned collector keys (FC-P10-012).
--
-- A collector enrolls its Ed25519 signing key and its X25519 sealing key once,
-- with its token. The core pins both; every later request must be signed by
-- the pinned key, so a stolen token alone is refused. A new token (rotate)
-- forgets the keys, and the next collector to start with it enrolls its own.
--
-- The certificate columns from the Phase 3 design were never used: the keys
-- replace them (TLS client certificates cannot pass the TLS-terminating
-- proxies FiberCore runs behind, FC-P10-012 §2).

ALTER TABLE ops.collector
  DROP COLUMN cert_fingerprint,
  DROP COLUMN cert_expires_at,
  DROP COLUMN enrollment_expires_at,
  ADD COLUMN signing_key               text,         -- Ed25519, base64 SPKI DER
  ADD COLUMN key_fingerprint           text,         -- SHA256:<base64> of signing_key
  ADD COLUMN enrolled_at               timestamptz,
  -- The last time another key tried to enroll with this collector's token, and its fingerprint.
  ADD COLUMN key_rejected_at           timestamptz,
  ADD COLUMN key_rejected_fingerprint  text,
  ADD CONSTRAINT collector_enrolled_ck CHECK ((signing_key IS NULL) = (enrolled_at IS NULL) AND (signing_key IS NULL) = (key_fingerprint IS NULL));

COMMENT ON COLUMN ops.collector.public_key IS 'X25519 sealing key (base64 SPKI DER), pinned at enrollment with signing_key.';

-- Collectors from before this step have reported a sealing key but enrolled
-- nothing: they enroll on their first start of this version. Until then no
-- credentials are sealed to them.
UPDATE ops.collector SET public_key = NULL WHERE signing_key IS NULL;
