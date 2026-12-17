-- 270_module8.sql : Module 8 (FC-P8-008).
--
-- Audit entries written in one transaction (e.g. the fifth failed login and
-- the lockout it causes) shared now() and were ordered by their UUIDv7, which
-- is not monotonic within a millisecond. clock_timestamp() keeps the real
-- order in listings and in the hash chain.
ALTER TABLE audit.entry ALTER COLUMN occurred_at SET DEFAULT clock_timestamp();

-- Snapshot retention and the scheduled backup look up the newest snapshot per OLT.
CREATE INDEX IF NOT EXISTS config_snapshot_changed_idx ON cfg.config_snapshot (olt_id, captured_at DESC) WHERE changed;
