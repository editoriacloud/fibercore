-- 300_load_tuning.sql : indexes found by the fleet load test (FC-P10-006).
--
-- Row-level security reads `fc.is_system() OR tenant_id = fc.current_tenant()`.
-- The OR keeps the planner from using an index that starts with tenant_id to
-- narrow a list to the tenant, so a list served only by such an index sorts
-- every row. The active alarm list (newest first) did that: with 25,000 active
-- alarms, 20 ms idle and 350 ms median under load. This index is in the list's
-- order and holds only what the list shows; the policy filters while reading,
-- so a page reads about one page of rows (0.1 ms).
CREATE INDEX alarm_open_recent_idx ON flt.alarm (last_seen_at DESC, id DESC)
  WHERE status IN ('active', 'acknowledged') AND NOT suppressed;
