-- 310_olt_counts.sql : ONU and PON-port counts per OLT, kept by triggers
-- (FC-P10-007).
--
-- The OLT list showed onu_count and pon_port_count by counting rows for each
-- OLT on the page. Row-level security must read every counted row's tenant
-- columns, so a page of 100 OLTs with 200 ONUs each read 20,000 heap rows
-- (9 to 14 ms) and the OLT list ran at 240 requests a second, with PostgreSQL
-- using most of four cores. The counts now live in one row per OLT that these
-- triggers keep; the list reads 100 rows.
--
-- No tenant_id and no row-level security here, on purpose. An ONU and a port
-- always have their OLT's tenant (composite foreign keys), but a delegated
-- tenant may change an ONU it cannot see the OLT of; under a tenant policy the
-- trigger's update would then find no row and the count would drift. The table
-- holds two numbers keyed by an OLT id and is read only through inv.olt, whose
-- policy decides who sees the OLT. Nothing else writes it.
CREATE TABLE inv.olt_count (
  olt_id         uuid PRIMARY KEY REFERENCES inv.olt (id) ON DELETE CASCADE,
  onu_count      integer NOT NULL DEFAULT 0,
  pon_port_count integer NOT NULL DEFAULT 0
);

-- The backfill reads every tenant's rows, so it runs in the system context
-- (row-level security is forced on the owner too).
SELECT set_config('fc.system', 'on', true);
INSERT INTO inv.olt_count (olt_id, onu_count, pon_port_count)
SELECT o.id,
       (SELECT count(*) FROM inv.onu u WHERE u.olt_id = o.id AND u.deleted_at IS NULL),
       (SELECT count(*) FROM inv.olt_port p WHERE p.olt_id = o.id AND p.kind = 'pon' AND p.removed_at IS NULL)
FROM inv.olt o;
SELECT set_config('fc.system', '', true);

CREATE FUNCTION inv.olt_count_add() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO inv.olt_count (olt_id) VALUES (NEW.id);
  RETURN NULL;
END $$;

CREATE TRIGGER olt_count_add AFTER INSERT ON inv.olt
  FOR EACH ROW EXECUTE FUNCTION inv.olt_count_add();

-- An update moves a count only when the row changes OLT or starts or stops
-- being counted (the WHEN clauses), so the pollers' state updates never touch
-- the counts. A row is counted while it is live: an ONU not deleted, a PON
-- port not removed.
CREATE FUNCTION inv.onu_count_track() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.deleted_at IS NULL THEN
    UPDATE inv.olt_count SET onu_count = onu_count - 1 WHERE olt_id = OLD.olt_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.deleted_at IS NULL THEN
    UPDATE inv.olt_count SET onu_count = onu_count + 1 WHERE olt_id = NEW.olt_id;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER onu_count_insdel AFTER INSERT OR DELETE ON inv.onu
  FOR EACH ROW EXECUTE FUNCTION inv.onu_count_track();
CREATE TRIGGER onu_count_upd AFTER UPDATE OF olt_id, deleted_at ON inv.onu
  FOR EACH ROW WHEN (OLD.olt_id IS DISTINCT FROM NEW.olt_id
                     OR (OLD.deleted_at IS NULL) IS DISTINCT FROM (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION inv.onu_count_track();

CREATE FUNCTION inv.olt_port_count_track() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.kind = 'pon' AND OLD.removed_at IS NULL THEN
    UPDATE inv.olt_count SET pon_port_count = pon_port_count - 1 WHERE olt_id = OLD.olt_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.kind = 'pon' AND NEW.removed_at IS NULL THEN
    UPDATE inv.olt_count SET pon_port_count = pon_port_count + 1 WHERE olt_id = NEW.olt_id;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER olt_port_count_insdel AFTER INSERT OR DELETE ON inv.olt_port
  FOR EACH ROW EXECUTE FUNCTION inv.olt_port_count_track();
CREATE TRIGGER olt_port_count_upd AFTER UPDATE OF olt_id, kind, removed_at ON inv.olt_port
  FOR EACH ROW WHEN (OLD.olt_id IS DISTINCT FROM NEW.olt_id OR OLD.kind IS DISTINCT FROM NEW.kind
                     OR (OLD.removed_at IS NULL) IS DISTINCT FROM (NEW.removed_at IS NULL))
  EXECUTE FUNCTION inv.olt_port_count_track();
