-- =============================================================================
-- 110_search.sql : global search projection
--
-- WHY THIS TABLE HAS NO ROW-LEVEL SECURITY
-- PostgreSQL only uses an index under RLS when the predicate's operator is
-- LEAKPROOF. Equality/range operators on core types are (uuid =, text =/<,
-- timestamptz </>=, real <), but LIKE/ILIKE (pg_trgm), array @>/&& and
-- jsonb @> are not. Under RLS those predicates fall back to a sequential scan
-- (measured: 49 ms vs 0.7 ms at 100k ONUs, growing linearly). Marking them
-- LEAKPROOF needs a superuser, which cPanel/managed hosting do not provide.
--
-- Therefore fuzzy search and tag filtering run against this denormalized,
-- trigger-maintained projection WITHOUT RLS. It contains identifiers and
-- labels only (never secrets). Access is restricted to the search module's
-- repository, which always binds tenant_id explicitly; a CI rule forbids any
-- other module from referencing inv.search_doc, and the cross-tenant test
-- suite covers every search endpoint.
-- =============================================================================

CREATE TABLE inv.search_doc (
  entity_type         text NOT NULL CHECK (entity_type IN ('onu', 'olt', 'site', 'splitter', 'odn_node')),
  entity_id           uuid NOT NULL,
  tenant_id           uuid NOT NULL,
  delegate_tenant_id  uuid,
  label               text NOT NULL,            -- what the UI shows in results
  sublabel            text,
  search_text         text NOT NULL,            -- lower-cased concatenation of searchable fields
  tags                text[] NOT NULL DEFAULT '{}',
  status              text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id)
);
CREATE INDEX search_doc_trgm_idx   ON inv.search_doc USING gin (search_text gin_trgm_ops);
CREATE INDEX search_doc_tags_idx   ON inv.search_doc USING gin (tags);
CREATE INDEX search_doc_tenant_idx ON inv.search_doc (tenant_id, entity_type);
CREATE INDEX search_doc_deleg_idx  ON inv.search_doc (delegate_tenant_id) WHERE delegate_tenant_id IS NOT NULL;

CREATE OR REPLACE FUNCTION inv.search_doc_upsert(
  p_type text, p_id uuid, p_tenant uuid, p_delegate uuid,
  p_label text, p_sublabel text, p_text text, p_tags text[], p_status text)
RETURNS void
LANGUAGE sql
AS $$
  INSERT INTO inv.search_doc AS d
    (entity_type, entity_id, tenant_id, delegate_tenant_id, label, sublabel, search_text, tags, status, updated_at)
  VALUES (p_type, p_id, p_tenant, p_delegate, p_label, p_sublabel, lower(p_text), coalesce(p_tags, '{}'), p_status, now())
  ON CONFLICT (entity_type, entity_id) DO UPDATE SET
    tenant_id = EXCLUDED.tenant_id, delegate_tenant_id = EXCLUDED.delegate_tenant_id,
    label = EXCLUDED.label, sublabel = EXCLUDED.sublabel, search_text = EXCLUDED.search_text,
    tags = EXCLUDED.tags, status = EXCLUDED.status, updated_at = now();
$$;

CREATE OR REPLACE FUNCTION inv.trg_search_onu()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.deleted_at IS NOT NULL THEN
    DELETE FROM inv.search_doc WHERE entity_type = 'onu' AND entity_id = OLD.id;
    RETURN NULL;
  END IF;
  PERFORM inv.search_doc_upsert('onu', NEW.id, NEW.tenant_id, NEW.delegate_tenant_id,
    coalesce(NEW.serial_number, NEW.mac_address::text, NEW.loid),
    concat_ws(' · ', NEW.external_ref, NEW.description),
    concat_ws(' ', NEW.serial_number, NEW.mac_address::text, NEW.loid, NEW.external_ref,
              NEW.description, NEW.address),
    NEW.tags, NEW.oper_state);
  RETURN NULL;
END; $$;
CREATE TRIGGER trg_search AFTER INSERT OR UPDATE OR DELETE ON inv.onu
  FOR EACH ROW EXECUTE FUNCTION inv.trg_search_onu();

CREATE OR REPLACE FUNCTION inv.trg_search_olt()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.deleted_at IS NOT NULL THEN
    DELETE FROM inv.search_doc WHERE entity_type = 'olt' AND entity_id = OLD.id;
    RETURN NULL;
  END IF;
  PERFORM inv.search_doc_upsert('olt', NEW.id, NEW.tenant_id, NULL, NEW.name,
    concat_ws(' · ', NEW.vendor, NEW.model, NEW.mgmt_host),
    concat_ws(' ', NEW.name, NEW.vendor, NEW.model, NEW.mgmt_host, NEW.serial_number),
    NEW.tags, NEW.reachability);
  RETURN NULL;
END; $$;
CREATE TRIGGER trg_search AFTER INSERT OR UPDATE OR DELETE ON inv.olt
  FOR EACH ROW EXECUTE FUNCTION inv.trg_search_olt();

CREATE OR REPLACE FUNCTION inv.trg_search_site()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM inv.search_doc WHERE entity_type = 'site' AND entity_id = OLD.id;
    RETURN NULL;
  END IF;
  PERFORM inv.search_doc_upsert('site', NEW.id, NEW.tenant_id, NULL, NEW.name, NEW.code,
    concat_ws(' ', NEW.code, NEW.name, NEW.address), NEW.tags, NEW.kind);
  RETURN NULL;
END; $$;
CREATE TRIGGER trg_search AFTER INSERT OR UPDATE OR DELETE ON inv.site
  FOR EACH ROW EXECUTE FUNCTION inv.trg_search_site();

CREATE OR REPLACE FUNCTION inv.trg_search_splitter()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM inv.search_doc WHERE entity_type = 'splitter' AND entity_id = OLD.id;
    RETURN NULL;
  END IF;
  PERFORM inv.search_doc_upsert('splitter', NEW.id, NEW.tenant_id, NULL, NEW.code,
    '1:' || NEW.ratio_out, NEW.code, NEW.tags, NULL);
  RETURN NULL;
END; $$;
CREATE TRIGGER trg_search AFTER INSERT OR UPDATE OR DELETE ON odn.splitter
  FOR EACH ROW EXECUTE FUNCTION inv.trg_search_splitter();

CREATE OR REPLACE FUNCTION inv.trg_search_odn_node()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM inv.search_doc WHERE entity_type = 'odn_node' AND entity_id = OLD.id;
    RETURN NULL;
  END IF;
  PERFORM inv.search_doc_upsert('odn_node', NEW.id, NEW.tenant_id, NULL, coalesce(NEW.name, NEW.code),
    NEW.kind, concat_ws(' ', NEW.code, NEW.name, NEW.address), NEW.tags, NULL);
  RETURN NULL;
END; $$;
CREATE TRIGGER trg_search AFTER INSERT OR UPDATE OR DELETE ON odn.node
  FOR EACH ROW EXECUTE FUNCTION inv.trg_search_odn_node();
