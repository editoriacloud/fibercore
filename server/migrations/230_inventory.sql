-- =============================================================================
-- 230_inventory.sql : inventory module additions (Phase 8 module 4, FC-P8-004)
-- =============================================================================

-- Names of the secret fields that are set (never their values), so the API can
-- say "password: set" without opening the sealed blob.
ALTER TABLE inv.credential_set ADD COLUMN secret_fields text[] NOT NULL DEFAULT '{}';

-- Inventory listings sort by name within a tenant.
CREATE INDEX site_name_idx ON inv.site (tenant_id, name, id);
CREATE INDEX olt_name_idx  ON inv.olt (tenant_id, name, id) WHERE deleted_at IS NULL;
CREATE INDEX asset_event_olt_idx ON inv.asset_event ((details->>'olt_id'), occurred_at DESC);
