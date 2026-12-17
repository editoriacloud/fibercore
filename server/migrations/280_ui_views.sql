-- 280_ui_views.sql : saved views for the web UI (FC-P9-004, D133).
--
-- A saved view is a named set of list filters and visible columns for one
-- page of the UI (e.g. the ONU list). It belongs to the user who saved it;
-- a shared view is also visible (read-only) to everyone in the tenant.
CREATE TABLE iam.saved_view (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  page        text NOT NULL CHECK (page ~ '^[a-z][a-z0-9_-]{0,39}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  query       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(query) = 'object'),
  columns     text[],
  shared      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, user_id) REFERENCES iam.user (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX saved_view_name_uq ON iam.saved_view (user_id, page, lower(name));
CREATE INDEX saved_view_page_idx ON iam.saved_view (tenant_id, page) WHERE shared;
SELECT fc.track_updates('iam.saved_view');
SELECT fc.enable_tenant_rls('iam.saved_view');
