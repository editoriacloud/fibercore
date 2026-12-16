-- =============================================================================
-- 040_odn.sql : passive plant (nodes, splitters, cables, fibres, splices,
--               ODF ports), the logical PON tree + closure table, fibre paths
--
-- Two layers:
--   1. LOGICAL PON TREE (required for correlation): PON port -> splitter(s)
--      -> ONU, stored as an adjacency list (odn.tree_node) with a trigger-
--      maintained closure table (odn.tree_closure) for O(1)-join ancestor /
--      descendant queries.
--   2. PHYSICAL PLANT (optional detail): cables, fibres, splices, ODF ports,
--      and fibre paths that explain how each tree edge is realized. Used for
--      optical budget, documentation and GIS.
-- Geometry is WGS84 lat/lng + GeoJSON (portable). When PostGIS is present,
-- 910_postgis_optional.sql adds geography columns and GiST indexes.
-- =============================================================================

-- Physical locations / enclosures in the outside plant.
CREATE TABLE odn.node (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  site_id     uuid,
  kind        text NOT NULL CHECK (kind IN ('closure', 'cabinet', 'odf', 'fdt', 'fat', 'pole',
                                            'handhole', 'manhole', 'building', 'other')),
  code        text NOT NULL,
  name        text,
  address     text,
  lat         numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng         numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  tags        text[] NOT NULL DEFAULT '{}',
  custom      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES inv.site (tenant_id, id) ON DELETE SET NULL (site_id),
  CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE INDEX odn_node_latlng_idx ON odn.node (lat, lng) WHERE lat IS NOT NULL;
SELECT fc.track_updates('odn.node');
SELECT fc.enable_tenant_rls('odn.node');

CREATE TABLE odn.splitter (
  id                 uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  node_id            uuid,                       -- enclosure
  code               text NOT NULL,
  ratio_out          smallint NOT NULL CHECK (ratio_out BETWEEN 2 AND 128),
  splitter_type      text NOT NULL DEFAULT 'plc' CHECK (splitter_type IN ('plc', 'fbt')),
  level              smallint CHECK (level BETWEEN 1 AND 6),   -- informational; depth is computed
  insertion_loss_db  numeric(5,2),               -- NULL => default by ratio (app constant table)
  lat                numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng                numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  tags               text[] NOT NULL DEFAULT '{}',
  custom             jsonb NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, node_id) REFERENCES odn.node (tenant_id, id) ON DELETE SET NULL (node_id),
  CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE INDEX splitter_node_idx ON odn.splitter (node_id);
SELECT fc.track_updates('odn.splitter');
SELECT fc.enable_tenant_rls('odn.splitter');

-- ---------------------------------------------------------------------------
-- Physical plant
-- ---------------------------------------------------------------------------
CREATE TABLE odn.cable (
  id                     uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id              uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  code                   text NOT NULL,
  cable_role             text NOT NULL CHECK (cable_role IN ('feeder', 'distribution', 'drop', 'patch')),
  fiber_type             text NOT NULL DEFAULT 'g652d'
                         CHECK (fiber_type IN ('g652d', 'g657a1', 'g657a2', 'g655', 'other')),
  fiber_count            smallint NOT NULL CHECK (fiber_count BETWEEN 1 AND 1728),
  tube_count             smallint,
  length_m               numeric(10,2) CHECK (length_m >= 0),
  attenuation_db_per_km  numeric(5,3) NOT NULL DEFAULT 0.350,
  a_node_id              uuid,
  b_node_id              uuid,
  install_method         text CHECK (install_method IN ('aerial', 'duct', 'buried', 'indoor', 'other')),
  route_geojson          jsonb,                  -- GeoJSON LineString (WGS84)
  color_scheme           text,                   -- e.g. "TIA-598"
  tags                   text[] NOT NULL DEFAULT '{}',
  custom                 jsonb NOT NULL DEFAULT '{}',
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  version                integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, a_node_id) REFERENCES odn.node (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, b_node_id) REFERENCES odn.node (tenant_id, id) ON DELETE RESTRICT,
  CHECK (route_geojson IS NULL OR route_geojson->>'type' = 'LineString')
);
CREATE INDEX cable_nodes_idx ON odn.cable (a_node_id, b_node_id);
SELECT fc.track_updates('odn.cable');
SELECT fc.enable_tenant_rls('odn.cable');

CREATE TABLE odn.fiber (
  id          uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id   uuid NOT NULL,
  cable_id    uuid NOT NULL,
  fiber_no    smallint NOT NULL CHECK (fiber_no >= 1),
  tube_no     smallint,
  color       text,
  status      text NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'used', 'reserved', 'damaged')),
  UNIQUE (cable_id, fiber_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cable_id) REFERENCES odn.cable (tenant_id, id) ON DELETE CASCADE
);
SELECT fc.enable_tenant_rls('odn.fiber');

CREATE TABLE odn.splice (
  id             uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id      uuid NOT NULL,
  node_id        uuid NOT NULL,                  -- closure where the splice lives
  fiber_a_id     uuid NOT NULL,
  fiber_b_id     uuid NOT NULL,
  loss_db        numeric(4,2),
  spliced_at     timestamptz,
  technician_id  uuid,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, node_id)       REFERENCES odn.node (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, fiber_a_id)    REFERENCES odn.fiber (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, fiber_b_id)    REFERENCES odn.fiber (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, technician_id) REFERENCES inv.technician (tenant_id, id) ON DELETE SET NULL (technician_id),
  CHECK (fiber_a_id <> fiber_b_id)
);
-- A fibre end can be spliced once per closure; normalize pair order for uniqueness.
CREATE UNIQUE INDEX splice_pair_uq ON odn.splice (least(fiber_a_id, fiber_b_id), greatest(fiber_a_id, fiber_b_id));
CREATE INDEX splice_node_idx ON odn.splice (node_id);
SELECT fc.enable_tenant_rls('odn.splice');

CREATE TABLE odn.odf_port (
  id           uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id    uuid NOT NULL,
  node_id      uuid NOT NULL,                    -- odn.node of kind odf
  panel        text NOT NULL DEFAULT '1',
  port_no      smallint NOT NULL,
  connector    text CHECK (connector IN ('sc_apc', 'sc_upc', 'lc_apc', 'lc_upc', 'fc_upc', 'other')),
  fiber_id     uuid,                             -- outside-plant fibre terminated here
  olt_port_id  uuid,                             -- patched OLT PON port
  status       text NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'used', 'reserved', 'damaged')),
  UNIQUE (node_id, panel, port_no),
  FOREIGN KEY (tenant_id, node_id)     REFERENCES odn.node (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, fiber_id)    REFERENCES odn.fiber (tenant_id, id) ON DELETE SET NULL (fiber_id),
  FOREIGN KEY (tenant_id, olt_port_id) REFERENCES inv.olt_port (tenant_id, id) ON DELETE SET NULL (olt_port_id)
);
SELECT fc.enable_tenant_rls('odn.odf_port');

-- Ordered list of fibres realizing one logical tree edge (for optical budget).
CREATE TABLE odn.fiber_path (
  id            uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  connectors    smallint NOT NULL DEFAULT 0,      -- mated connector pairs not modelled as ODF ports
  extra_loss_db numeric(5,2) NOT NULL DEFAULT 0,
  notes         text,
  UNIQUE (tenant_id, id)
);
SELECT fc.enable_tenant_rls('odn.fiber_path');

CREATE TABLE odn.fiber_path_segment (
  tenant_id   uuid NOT NULL,
  path_id     uuid NOT NULL,
  seq         smallint NOT NULL,
  fiber_id    uuid NOT NULL,
  length_m    numeric(10,2),                     -- override when only part of the cable is used
  PRIMARY KEY (path_id, seq),
  FOREIGN KEY (tenant_id, path_id)  REFERENCES odn.fiber_path (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, fiber_id) REFERENCES odn.fiber (tenant_id, id) ON DELETE RESTRICT
);
SELECT fc.enable_tenant_rls('odn.fiber_path_segment');

-- ---------------------------------------------------------------------------
-- Logical PON tree
-- ---------------------------------------------------------------------------
CREATE TABLE odn.tree_node (
  id                uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id         uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('pon_port', 'splitter', 'onu')),
  pon_port_id       uuid UNIQUE,
  splitter_id       uuid UNIQUE,
  onu_id            uuid UNIQUE,
  parent_id         uuid,
  parent_port_no    smallint CHECK (parent_port_no >= 1),   -- splitter output port used
  fiber_path_id     uuid,                                   -- physical realization of the edge
  depth             smallint NOT NULL DEFAULT 0,            -- trigger-maintained
  root_pon_port_id  uuid,                                   -- trigger-maintained
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id)     REFERENCES odn.tree_node (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, pon_port_id)   REFERENCES inv.olt_port (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, splitter_id)   REFERENCES odn.splitter (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, onu_id)        REFERENCES inv.onu (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, fiber_path_id) REFERENCES odn.fiber_path (tenant_id, id) ON DELETE SET NULL (fiber_path_id),
  CHECK (num_nonnulls(pon_port_id, splitter_id, onu_id) = 1),
  CHECK ((kind = 'pon_port') = (pon_port_id IS NOT NULL)),
  CHECK ((kind = 'splitter') = (splitter_id IS NOT NULL)),
  CHECK ((kind = 'onu')      = (onu_id IS NOT NULL)),
  CHECK ((kind = 'pon_port') = (parent_id IS NULL))
);
CREATE UNIQUE INDEX tree_node_parent_port_uq ON odn.tree_node (parent_id, parent_port_no)
  WHERE parent_port_no IS NOT NULL;
CREATE INDEX tree_node_parent_idx ON odn.tree_node (parent_id);
CREATE INDEX tree_node_root_idx   ON odn.tree_node (root_pon_port_id, kind);
SELECT fc.track_updates('odn.tree_node');
SELECT fc.enable_tenant_rls('odn.tree_node');

CREATE TABLE odn.tree_closure (
  tenant_id      uuid NOT NULL,
  ancestor_id    uuid NOT NULL REFERENCES odn.tree_node(id) ON DELETE CASCADE,
  descendant_id  uuid NOT NULL REFERENCES odn.tree_node(id) ON DELETE CASCADE,
  depth          smallint NOT NULL CHECK (depth >= 0),
  PRIMARY KEY (ancestor_id, descendant_id)
);
CREATE INDEX tree_closure_desc_idx ON odn.tree_closure (descendant_id, depth);
SELECT fc.enable_tenant_rls('odn.tree_closure');

-- Validation + derived columns (BEFORE).
CREATE OR REPLACE FUNCTION odn.trg_tree_node_before()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  p          odn.tree_node%ROWTYPE;
  v_ratio    smallint;
  v_children integer;
BEGIN
  IF NEW.kind = 'pon_port' THEN
    NEW.depth := 0;
    NEW.root_pon_port_id := NEW.pon_port_id;
    RETURN NEW;
  END IF;

  SELECT * INTO p FROM odn.tree_node WHERE id = NEW.parent_id;
  IF p.kind = 'onu' THEN
    RAISE EXCEPTION 'an ONU cannot be a parent in the PON tree' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
       SELECT 1 FROM odn.tree_closure WHERE ancestor_id = NEW.id AND descendant_id = NEW.parent_id) THEN
    RAISE EXCEPTION 'moving node % under its own descendant would create a cycle', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p.kind = 'splitter' THEN
    SELECT ratio_out INTO v_ratio FROM odn.splitter WHERE id = p.splitter_id;
    IF NEW.parent_port_no IS NOT NULL AND NEW.parent_port_no > v_ratio THEN
      RAISE EXCEPTION 'splitter port % exceeds ratio 1:%', NEW.parent_port_no, v_ratio
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO v_children FROM odn.tree_node
     WHERE parent_id = p.id AND id <> NEW.id;
    IF v_children >= v_ratio THEN
      RAISE EXCEPTION 'splitter 1:% has no free output port', v_ratio USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.parent_port_no IS NOT NULL THEN
    RAISE EXCEPTION 'parent_port_no is only valid under a splitter' USING ERRCODE = 'check_violation';
  END IF;

  NEW.depth := p.depth + 1;
  NEW.root_pon_port_id := p.root_pon_port_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_tree_node_before
  BEFORE INSERT OR UPDATE OF parent_id, parent_port_no ON odn.tree_node
  FOR EACH ROW EXECUTE FUNCTION odn.trg_tree_node_before();

-- Closure maintenance (AFTER).
CREATE OR REPLACE FUNCTION odn.trg_tree_node_after()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO odn.tree_closure (tenant_id, ancestor_id, descendant_id, depth)
    VALUES (NEW.tenant_id, NEW.id, NEW.id, 0);
    IF NEW.parent_id IS NOT NULL THEN
      INSERT INTO odn.tree_closure (tenant_id, ancestor_id, descendant_id, depth)
      SELECT NEW.tenant_id, c.ancestor_id, NEW.id, c.depth + 1
        FROM odn.tree_closure c
       WHERE c.descendant_id = NEW.parent_id;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE with changed parent: detach subtree from old ancestors, attach to new.
  IF NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
    DELETE FROM odn.tree_closure c
     USING odn.tree_closure sub
     WHERE sub.ancestor_id = NEW.id
       AND c.descendant_id = sub.descendant_id
       AND c.ancestor_id NOT IN (SELECT descendant_id FROM odn.tree_closure WHERE ancestor_id = NEW.id);

    INSERT INTO odn.tree_closure (tenant_id, ancestor_id, descendant_id, depth)
    SELECT NEW.tenant_id, p.ancestor_id, s.descendant_id, p.depth + s.depth + 1
      FROM odn.tree_closure p
      CROSS JOIN odn.tree_closure s
     WHERE p.descendant_id = NEW.parent_id
       AND s.ancestor_id = NEW.id;

    UPDATE odn.tree_node t
       SET depth = NEW.depth + c.depth,
           root_pon_port_id = NEW.root_pon_port_id
      FROM odn.tree_closure c
     WHERE c.ancestor_id = NEW.id
       AND c.descendant_id = t.id
       AND t.id <> NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_tree_node_after
  AFTER INSERT OR UPDATE OF parent_id ON odn.tree_node
  FOR EACH ROW EXECUTE FUNCTION odn.trg_tree_node_after();

-- ONUs whose ODN placement disagrees with the PON port the OLT reports
-- (data-quality signal shown to planners).
CREATE VIEW odn.v_onu_tree_mismatch WITH (security_invoker = true) AS
SELECT o.tenant_id, o.id AS onu_id, o.pon_port_id AS reported_pon_port_id,
       t.root_pon_port_id AS documented_pon_port_id
  FROM inv.onu o
  JOIN odn.tree_node t ON t.onu_id = o.id
 WHERE o.deleted_at IS NULL
   AND t.root_pon_port_id IS DISTINCT FROM o.pon_port_id;
