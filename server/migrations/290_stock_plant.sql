-- 290_stock_plant.sql : physical plant and stock (FC-P10-002, D142–D147).
--
-- The stock and plant tables came with 030/040; this adds what the API needs:
-- a movement ledger for stock, where-is-it rules on stock items, merging of
-- quantity stock, labels on ODF ports, and a few lookups.

-- Where an item is follows from its status (D143): in a warehouse when in
-- stock, with a technician when issued, nowhere once installed, at the
-- vendor (RMA) or scrapped. Quantity stock only lives in stock or issued.
ALTER TABLE inv.stock_item
  ADD COLUMN notes text,
  ADD CONSTRAINT stock_item_location_ck CHECK (
    CASE status
      WHEN 'in_stock' THEN warehouse_id IS NOT NULL AND technician_id IS NULL
      WHEN 'issued'   THEN technician_id IS NOT NULL AND warehouse_id IS NULL
      ELSE warehouse_id IS NULL AND technician_id IS NULL
    END),
  ADD CONSTRAINT stock_item_bulk_ck CHECK (serial_number IS NOT NULL OR status IN ('in_stock', 'issued')),
  ADD CONSTRAINT stock_item_sku_ck CHECK (length(sku) BETWEEN 1 AND 64),
  ADD CONSTRAINT stock_item_uq UNIQUE (tenant_id, id);
-- One quantity row per SKU and place, so movements merge into it.
CREATE UNIQUE INDEX stock_bulk_place_uq ON inv.stock_item (tenant_id, item_type, sku,
  coalesce(warehouse_id, '00000000-0000-0000-0000-000000000000'), coalesce(technician_id, '00000000-0000-0000-0000-000000000000'), status)
  WHERE serial_number IS NULL;
CREATE INDEX stock_item_warehouse_idx ON inv.stock_item (warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX stock_item_technician_idx ON inv.stock_item (technician_id) WHERE technician_id IS NOT NULL;
CREATE INDEX stock_item_installed_idx ON inv.stock_item (installed_ref) WHERE installed_ref IS NOT NULL;

ALTER TABLE inv.technician ADD COLUMN notes text, ADD CONSTRAINT technician_name_ck CHECK (length(name) BETWEEN 1 AND 120);
CREATE UNIQUE INDEX technician_user_uq ON inv.technician (user_id) WHERE user_id IS NOT NULL;

-- The stock ledger (D142): every change of place, status or quantity is one
-- immutable row. A stock item's history is its movements.
CREATE TABLE inv.stock_movement (
  id                  uuid PRIMARY KEY DEFAULT fc.uuid_v7(),
  tenant_id           uuid NOT NULL REFERENCES iam.tenant(id) ON DELETE RESTRICT,
  type                text NOT NULL CHECK (type IN ('receive', 'transfer', 'issue', 'return', 'install', 'rma', 'scrap')),
  stock_item_id       uuid NOT NULL,
  to_stock_item_id    uuid,                -- quantity stock merged into another row
  quantity            integer NOT NULL CHECK (quantity > 0),
  from_status         text,
  to_status           text NOT NULL,
  from_warehouse_id   uuid,
  to_warehouse_id     uuid,
  from_technician_id  uuid,
  to_technician_id    uuid,
  installed_ref       uuid,                -- inv.onu.id or inv.sfp_module.id
  reference           text,                -- delivery note, PO, RMA or ticket number
  note                text,
  automatic           boolean NOT NULL DEFAULT false,   -- linked by serial (D145)
  actor_type          text NOT NULL,
  actor_id            uuid,
  occurred_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, stock_item_id)      REFERENCES inv.stock_item (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, to_stock_item_id)   REFERENCES inv.stock_item (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, from_warehouse_id)  REFERENCES inv.warehouse (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, to_warehouse_id)    REFERENCES inv.warehouse (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, from_technician_id) REFERENCES inv.technician (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, to_technician_id)   REFERENCES inv.technician (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX stock_movement_item_idx ON inv.stock_movement (stock_item_id, occurred_at DESC);
CREATE INDEX stock_movement_to_item_idx ON inv.stock_movement (to_stock_item_id) WHERE to_stock_item_id IS NOT NULL;
CREATE INDEX stock_movement_time_idx ON inv.stock_movement (tenant_id, occurred_at DESC, id DESC);
SELECT fc.enable_tenant_rls('inv.stock_movement');
CREATE TRIGGER trg_stock_movement_guard BEFORE UPDATE ON inv.stock_movement
  FOR EACH ROW EXECUTE FUNCTION fc.trg_immutable();

-- Patch-panel ports get a free label (customer, circuit); splices are found by fibre.
ALTER TABLE odn.odf_port ADD COLUMN label text CHECK (length(label) <= 120),
  ADD CONSTRAINT odf_port_no_ck CHECK (port_no BETWEEN 1 AND 1000),
  ADD CONSTRAINT odf_port_panel_ck CHECK (length(panel) BETWEEN 1 AND 32);
CREATE INDEX odf_port_fiber_idx ON odn.odf_port (fiber_id) WHERE fiber_id IS NOT NULL;
CREATE INDEX odf_port_olt_port_idx ON odn.odf_port (olt_port_id) WHERE olt_port_id IS NOT NULL;
CREATE INDEX splice_fiber_a_idx ON odn.splice (fiber_a_id);
CREATE INDEX splice_fiber_b_idx ON odn.splice (fiber_b_id);
CREATE INDEX sfp_olt_port_idx ON inv.sfp_module (olt_port_id, installed_at DESC);
