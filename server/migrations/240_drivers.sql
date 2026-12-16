-- 240_drivers.sql : driver runtime (module 5, FC-P8-005).
-- SSH host-key pinning: trust on first use, then strict (FC-P5-001 §8, §13).
ALTER TABLE inv.olt
  ADD COLUMN ssh_host_key     text,          -- "SHA256:<base64>" of the key seen first
  ADD COLUMN ssh_host_key_at  timestamptz;

-- Scheduled inventory sync picks OLTs by age of their last sync.
CREATE INDEX olt_sync_due_idx ON inv.olt (last_inventory_sync_at NULLS FIRST) WHERE deleted_at IS NULL AND lifecycle IN ('staging', 'active');
