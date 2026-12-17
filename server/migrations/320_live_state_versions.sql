-- 320_live_state_versions.sql : live state does not change an OLT's or ONU's
-- version (FC-P10-008).
--
-- `version` is the optimistic-concurrency token behind If-Match (P4 §8): it
-- should change when the record changes, not when the network is observed.
-- fc.trg_touch bumped it on every update, so every status poll (reachability,
-- last_seen_at, every 120 s) and every ONU state change made an operator's
-- open edit form fail with 412 "someone else changed this".
--
-- fc.trg_touch_except(col, ...) bumps version and updated_at only when a
-- column outside the listed live-state columns changed. An update that
-- changes nothing else (a poll, or a sync that finds the same model and
-- firmware) leaves both as they were.
CREATE FUNCTION fc.trg_touch_except() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  live text[] := TG_ARGV || ARRAY['updated_at', 'version'];
BEGIN
  IF (to_jsonb(NEW) - live) = (to_jsonb(OLD) - live) THEN
    NEW.updated_at := OLD.updated_at;
    NEW.version := OLD.version;
  ELSE
    NEW.updated_at := now();
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER trg_touch ON inv.olt;
CREATE TRIGGER trg_touch BEFORE UPDATE ON inv.olt FOR EACH ROW
  EXECUTE FUNCTION fc.trg_touch_except('reachability', 'reachability_changed_at', 'last_seen_at', 'last_inventory_sync_at', 'last_backup_at');

DROP TRIGGER trg_touch ON inv.onu;
CREATE TRIGGER trg_touch BEFORE UPDATE ON inv.onu FOR EACH ROW
  EXECUTE FUNCTION fc.trg_touch_except('oper_state', 'oper_state_changed_at', 'last_down_cause', 'last_online_at', 'last_offline_at');
