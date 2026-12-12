-- =============================================================================
-- verify.sql : behavioural checks of the reference schema.
-- Run as the (non-superuser) database owner after applying all DDL files.
-- Every check raises an exception on failure; success prints "ALL CHECKS PASSED".
-- =============================================================================
\set ON_ERROR_STOP 1
SET client_min_messages = warning;

BEGIN;

-- ---------------------------------------------------------------------------
-- Fixtures (system context)
-- ---------------------------------------------------------------------------
SET LOCAL fc.system = 'on';

INSERT INTO iam.tenant (id, slug, name) VALUES
  ('00000000-0000-7000-8000-00000000000a', 'isp-a', 'ISP A'),
  ('00000000-0000-7000-8000-00000000000b', 'isp-b', 'ISP B');

INSERT INTO inv.site (id, tenant_id, code, name) VALUES
  ('00000000-0000-7000-8000-0000000005a1', '00000000-0000-7000-8000-00000000000a', 'CO1', 'Central A'),
  ('00000000-0000-7000-8000-0000000005b1', '00000000-0000-7000-8000-00000000000b', 'CO1', 'Central B');

INSERT INTO inv.olt (id, tenant_id, site_id, name, vendor, mgmt_host) VALUES
  ('00000000-0000-7000-8000-0000000001a1', '00000000-0000-7000-8000-00000000000a',
   '00000000-0000-7000-8000-0000000005a1', 'OLT-A1', 'huawei', '10.0.0.1'),
  ('00000000-0000-7000-8000-0000000001b1', '00000000-0000-7000-8000-00000000000b',
   '00000000-0000-7000-8000-0000000005b1', 'OLT-B1', 'zte', '10.0.1.1');

INSERT INTO inv.olt_port (id, tenant_id, olt_id, kind, technology, slot, port, name) VALUES
  ('00000000-0000-7000-8000-0000000002a1', '00000000-0000-7000-8000-00000000000a',
   '00000000-0000-7000-8000-0000000001a1', 'pon', 'gpon', 1, 0, '0/1/0'),
  ('00000000-0000-7000-8000-0000000002a2', '00000000-0000-7000-8000-00000000000a',
   '00000000-0000-7000-8000-0000000001a1', 'pon', 'gpon', 1, 1, '0/1/1'),
  ('00000000-0000-7000-8000-0000000002b1', '00000000-0000-7000-8000-00000000000b',
   '00000000-0000-7000-8000-0000000001b1', 'pon', 'gpon', 1, 1, 'gpon-olt_1/1/1');

-- ---------------------------------------------------------------------------
-- 1. UUIDv7 shape and ordering
-- ---------------------------------------------------------------------------
DO $$
DECLARE a uuid := fc.uuid_v7(); b uuid;
BEGIN
  PERFORM pg_sleep(0.002);
  b := fc.uuid_v7();
  IF substring(a::text, 15, 1) <> '7' THEN RAISE EXCEPTION 'uuid_v7: wrong version nibble %', a; END IF;
  IF substring(a::text, 20, 1) NOT IN ('8','9','a','b') THEN RAISE EXCEPTION 'uuid_v7: wrong variant %', a; END IF;
  IF NOT (a < b) THEN RAISE EXCEPTION 'uuid_v7: not time-ordered (% !< %)', a, b; END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Cross-tenant composite FK: ONU of tenant A cannot reference OLT of B
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  BEGIN
    INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number)
    VALUES ('00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001b1',
            '00000000-0000-7000-8000-0000000002b1', 1, 'HWTC00000001');
    RAISE EXCEPTION 'cross-tenant FK not enforced';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- PON port must belong to the same OLT
  BEGIN
    INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number)
    VALUES ('00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001a1',
            '00000000-0000-7000-8000-0000000002b1', 1, 'HWTC00000001');
    RAISE EXCEPTION 'ONU/PON-port OLT consistency not enforced';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- SN format
  BEGIN
    INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number)
    VALUES ('00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001a1',
            '00000000-0000-7000-8000-0000000002a1', 1, 'bad-sn');
    RAISE EXCEPTION 'SN format not enforced';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- ONUs for tenant A: 6 on PON 0/1/0, 1 on 0/1/1
INSERT INTO inv.onu (id, tenant_id, olt_id, pon_port_id, onu_index, serial_number, external_ref)
SELECT ('00000000-0000-7000-8000-0000000030' || lpad(i::text, 2, '0'))::uuid,
       '00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001a1',
       CASE WHEN i <= 6 THEN '00000000-0000-7000-8000-0000000002a1'::uuid
            ELSE '00000000-0000-7000-8000-0000000002a2'::uuid END,
       i, 'HWTC' || lpad(to_hex(i), 8, '0'), 'CUST-' || i
  FROM generate_series(1, 7) i;

-- Duplicate SN in same tenant rejected; position uniqueness enforced
DO $$
BEGIN
  BEGIN
    INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number)
    VALUES ('00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001a1',
            '00000000-0000-7000-8000-0000000002a2', 50, 'HWTC00000001');
    RAISE EXCEPTION 'duplicate SN accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, serial_number)
    VALUES ('00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001a1',
            '00000000-0000-7000-8000-0000000002a1', 1, 'HWTC0000FFFF');
    RAISE EXCEPTION 'duplicate ONU position accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------------------
-- 3. PON tree + closure table
--    PON 0/1/0 -> SP1 (1:4) -> {ONU1, ONU2, SP2 (1:4) -> {ONU3, ONU4, ONU5}}
--             -> ONU6 directly on PON (no splitter data)
-- ---------------------------------------------------------------------------
INSERT INTO odn.splitter (id, tenant_id, code, ratio_out) VALUES
  ('00000000-0000-7000-8000-0000000004a1', '00000000-0000-7000-8000-00000000000a', 'SP1', 4),
  ('00000000-0000-7000-8000-0000000004a2', '00000000-0000-7000-8000-00000000000a', 'SP2', 4),
  ('00000000-0000-7000-8000-0000000004a3', '00000000-0000-7000-8000-00000000000a', 'SP3', 2);

INSERT INTO odn.tree_node (id, tenant_id, kind, pon_port_id) VALUES
  ('00000000-0000-7000-8000-00000000a000', '00000000-0000-7000-8000-00000000000a', 'pon_port',
   '00000000-0000-7000-8000-0000000002a1');
INSERT INTO odn.tree_node (id, tenant_id, kind, splitter_id, parent_id) VALUES
  ('00000000-0000-7000-8000-00000000a001', '00000000-0000-7000-8000-00000000000a', 'splitter',
   '00000000-0000-7000-8000-0000000004a1', '00000000-0000-7000-8000-00000000a000');
INSERT INTO odn.tree_node (id, tenant_id, kind, splitter_id, parent_id, parent_port_no) VALUES
  ('00000000-0000-7000-8000-00000000a002', '00000000-0000-7000-8000-00000000000a', 'splitter',
   '00000000-0000-7000-8000-0000000004a2', '00000000-0000-7000-8000-00000000a001', 3);
INSERT INTO odn.tree_node (tenant_id, kind, onu_id, parent_id, parent_port_no) VALUES
  ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003001', '00000000-0000-7000-8000-00000000a001', 1),
  ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003002', '00000000-0000-7000-8000-00000000a001', 2),
  ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003003', '00000000-0000-7000-8000-00000000a002', 1),
  ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003004', '00000000-0000-7000-8000-00000000a002', 2),
  ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003005', '00000000-0000-7000-8000-00000000a002', 3),
  ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003006', '00000000-0000-7000-8000-00000000a000', NULL);

DO $$
DECLARE n integer; d smallint;
BEGIN
  -- ONUs under SP1 (direct + via SP2) = 5
  SELECT count(*) INTO n FROM odn.tree_closure c JOIN odn.tree_node t ON t.id = c.descendant_id
   WHERE c.ancestor_id = '00000000-0000-7000-8000-00000000a001' AND t.kind = 'onu';
  IF n <> 5 THEN RAISE EXCEPTION 'closure: expected 5 ONUs under SP1, got %', n; END IF;
  -- Ancestors of ONU3: itself, SP2, SP1, PON = 4 rows; depth 3 to PON
  SELECT count(*) INTO n FROM odn.tree_closure c JOIN odn.tree_node t ON t.id = c.descendant_id
   WHERE t.onu_id = '00000000-0000-7000-8000-000000003003';
  IF n <> 4 THEN RAISE EXCEPTION 'closure: expected 4 ancestor rows for ONU3, got %', n; END IF;
  SELECT depth INTO d FROM odn.tree_node WHERE onu_id = '00000000-0000-7000-8000-000000003003';
  IF d <> 3 THEN RAISE EXCEPTION 'depth: expected 3, got %', d; END IF;
  -- root PON propagated
  SELECT count(*) INTO n FROM odn.tree_node
   WHERE root_pon_port_id = '00000000-0000-7000-8000-0000000002a1';
  IF n <> 9 THEN RAISE EXCEPTION 'root_pon_port_id: expected 9 nodes, got %', n; END IF;
END $$;

-- Splitter capacity / port bounds / ONU-as-parent / cycle are rejected
DO $$
BEGIN
  BEGIN
    INSERT INTO odn.tree_node (tenant_id, kind, onu_id, parent_id, parent_port_no)
    VALUES ('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003007',
            '00000000-0000-7000-8000-00000000a002', 9);
    RAISE EXCEPTION 'splitter port > ratio accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE odn.tree_node SET parent_id = '00000000-0000-7000-8000-00000000a002'
     WHERE id = '00000000-0000-7000-8000-00000000a001';
    RAISE EXCEPTION 'cycle accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO odn.tree_node (tenant_id, kind, splitter_id, parent_id)
    SELECT '00000000-0000-7000-8000-00000000000a', 'splitter', '00000000-0000-7000-8000-0000000004a3', id
      FROM odn.tree_node WHERE onu_id = '00000000-0000-7000-8000-000000003001';
    RAISE EXCEPTION 'ONU accepted as parent';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- Move SP2 subtree directly under the PON; closure must be rewritten.
UPDATE odn.tree_node SET parent_id = '00000000-0000-7000-8000-00000000a000', parent_port_no = NULL
 WHERE id = '00000000-0000-7000-8000-00000000a002';
DO $$
DECLARE n integer; d smallint;
BEGIN
  SELECT count(*) INTO n FROM odn.tree_closure c JOIN odn.tree_node t ON t.id = c.descendant_id
   WHERE c.ancestor_id = '00000000-0000-7000-8000-00000000a001' AND t.kind = 'onu';
  IF n <> 2 THEN RAISE EXCEPTION 'move: expected 2 ONUs under SP1 after move, got %', n; END IF;
  SELECT depth INTO d FROM odn.tree_node WHERE onu_id = '00000000-0000-7000-8000-000000003003';
  IF d <> 2 THEN RAISE EXCEPTION 'move: expected depth 2 for ONU3, got %', d; END IF;
  SELECT count(*) INTO n FROM odn.tree_closure WHERE descendant_id =
    (SELECT id FROM odn.tree_node WHERE onu_id = '00000000-0000-7000-8000-000000003003');
  IF n <> 3 THEN RAISE EXCEPTION 'move: expected 3 ancestor rows for ONU3, got %', n; END IF;
END $$;

-- Correlation query shape: lowest ancestor explaining failed ONUs 3,4,5
DO $$
DECLARE v_node uuid; v_ratio numeric;
BEGIN
  WITH failed(onu_id) AS (VALUES ('00000000-0000-7000-8000-000000003003'::uuid),
                                 ('00000000-0000-7000-8000-000000003004'::uuid),
                                 ('00000000-0000-7000-8000-000000003005'::uuid)),
  failed_nodes AS (SELECT t.id FROM odn.tree_node t JOIN failed f ON f.onu_id = t.onu_id),
  candidates AS (
    SELECT c.ancestor_id, count(*) AS failed_cnt
      FROM odn.tree_closure c JOIN failed_nodes fn ON fn.id = c.descendant_id
     WHERE c.depth > 0
     GROUP BY c.ancestor_id),
  scored AS (
    SELECT k.ancestor_id, k.failed_cnt,
           (SELECT count(*) FROM odn.tree_closure c2 JOIN odn.tree_node t2 ON t2.id = c2.descendant_id
             WHERE c2.ancestor_id = k.ancestor_id AND t2.kind = 'onu') AS total_cnt,
           a.depth
      FROM candidates k JOIN odn.tree_node a ON a.id = k.ancestor_id)
  SELECT ancestor_id, failed_cnt::numeric / total_cnt INTO v_node, v_ratio
    FROM scored WHERE failed_cnt >= 3 AND failed_cnt::numeric / total_cnt >= 0.8
   ORDER BY depth DESC LIMIT 1;
  IF v_node IS DISTINCT FROM '00000000-0000-7000-8000-00000000a002'::uuid THEN
    RAISE EXCEPTION 'correlation: expected SP2 node, got % (ratio %)', v_node, v_ratio;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Row-level security isolation (tenant context, not system)
-- ---------------------------------------------------------------------------
SET LOCAL fc.system = 'off';
SET LOCAL fc.tenant_id = '00000000-0000-7000-8000-00000000000b';
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM inv.onu;
  IF n <> 0 THEN RAISE EXCEPTION 'RLS: tenant B sees % ONUs of tenant A', n; END IF;
  SELECT count(*) INTO n FROM inv.olt;
  IF n <> 1 THEN RAISE EXCEPTION 'RLS: tenant B should see exactly its 1 OLT, saw %', n; END IF;
  BEGIN
    INSERT INTO inv.site (tenant_id, code, name)
    VALUES ('00000000-0000-7000-8000-00000000000a', 'X', 'Injected into A');
    RAISE EXCEPTION 'RLS: WITH CHECK did not block cross-tenant insert';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- Delegation: tenant A delegates ONU1 to reseller tenant R
SET LOCAL fc.system = 'on';
INSERT INTO iam.tenant (id, parent_id, kind, slug, name) VALUES
  ('00000000-0000-7000-8000-00000000000c', '00000000-0000-7000-8000-00000000000a', 'reseller', 'reseller-r', 'Reseller R');
UPDATE inv.onu SET delegate_tenant_id = '00000000-0000-7000-8000-00000000000c'
 WHERE id = '00000000-0000-7000-8000-000000003001';
SET LOCAL fc.system = 'off';
SET LOCAL fc.tenant_id = '00000000-0000-7000-8000-00000000000c';
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM inv.onu;
  IF n <> 1 THEN RAISE EXCEPTION 'delegation: reseller should see 1 ONU, saw %', n; END IF;
END $$;

-- No context at all => nothing visible (fail closed)
RESET fc.tenant_id;
SET LOCAL fc.tenant_id = '';
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM inv.olt;
  IF n <> 0 THEN RAISE EXCEPTION 'RLS: no-context session sees % OLTs', n; END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Partitions, ingestion, rollup, retention
-- ---------------------------------------------------------------------------
SET LOCAL fc.system = 'on';
SELECT count(*) AS policies_run FROM fc.maintain_partitions() \gset
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_inherits WHERE inhparent = 'tel.onu_optical'::regclass;
  IF n < 8 THEN RAISE EXCEPTION 'partitions: expected >= 8 daily partitions, got %', n; END IF;
END $$;

INSERT INTO tel.onu_optical (ts, tenant_id, olt_id, pon_port_id, onu_id, onu_rx_dbm, olt_rx_dbm)
SELECT date_trunc('hour', now(), 'UTC') + make_interval(mins => m),
       '00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000001a1',
       '00000000-0000-7000-8000-0000000002a1', '00000000-0000-7000-8000-000000003001',
       -20 - m / 15.0, -22
  FROM generate_series(0, 45, 15) m;

DO $$
DECLARE n bigint; r record;
BEGIN
  n := tel.rollup_onu_optical_1h(now());
  IF n <> 1 THEN RAISE EXCEPTION 'rollup: expected 1 row, got %', n; END IF;
  n := tel.rollup_onu_optical_1h(now());   -- idempotent re-run
  SELECT * INTO r FROM tel.onu_optical_1h WHERE onu_id = '00000000-0000-7000-8000-000000003001';
  IF r.samples <> 4 OR r.onu_rx_min <> -23 OR r.onu_rx_max <> -20 OR r.onu_rx_last <> -23 THEN
    RAISE EXCEPTION 'rollup: wrong aggregates %', row_to_json(r);
  END IF;
END $$;

DO $$
DECLARE before integer; after integer; dropped integer;
BEGIN
  PERFORM fc.ensure_partitions('flt.event', 'day', now() - interval '120 days', now() - interval '118 days');
  SELECT count(*) INTO before FROM pg_inherits WHERE inhparent = 'flt.event'::regclass;
  dropped := fc.drop_partitions_before('flt.event', now() - interval '90 days');
  SELECT count(*) INTO after FROM pg_inherits WHERE inhparent = 'flt.event'::regclass;
  IF dropped < 2 OR after <> before - dropped THEN
    RAISE EXCEPTION 'retention: dropped % (before %, after %)', dropped, before, after;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Audit append-only + sealing allowed exactly once
-- ---------------------------------------------------------------------------
INSERT INTO audit.entry (id, tenant_id, actor_type, action, target_type, target_id)
VALUES ('00000000-0000-7000-8000-00000000ae01', '00000000-0000-7000-8000-00000000000a',
        'system', 'onu.provision', 'onu', '00000000-0000-7000-8000-000000003001');
UPDATE audit.entry SET seq = 1, prev_hash = NULL, hash = '\x01'
 WHERE id = '00000000-0000-7000-8000-00000000ae01';
DO $$
BEGIN
  BEGIN
    UPDATE audit.entry SET action = 'tampered' WHERE id = '00000000-0000-7000-8000-00000000ae01';
    RAISE EXCEPTION 'audit: update of sealed row accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM audit.entry WHERE id = '00000000-0000-7000-8000-00000000ae01';
    RAISE EXCEPTION 'audit: delete accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Alarm dedup anchor, outbox sequence, template immutability, touch trigger
-- ---------------------------------------------------------------------------
INSERT INTO flt.alarm (tenant_id, type, severity, object_type, object_id, dedup_key, summary, first_seen_at, last_seen_at)
VALUES ('00000000-0000-7000-8000-00000000000a', 'onu.los', 'major', 'onu',
        '00000000-0000-7000-8000-000000003003', 'los:onu:3003', 'LOS', now(), now());
DO $$
DECLARE s1 bigint; s2 bigint; v integer;
BEGIN
  BEGIN
    INSERT INTO flt.alarm (tenant_id, type, severity, object_type, dedup_key, summary, first_seen_at, last_seen_at)
    VALUES ('00000000-0000-7000-8000-00000000000a', 'onu.los', 'major', 'onu', 'los:onu:3003', 'dup', now(), now());
    RAISE EXCEPTION 'alarm: duplicate open alarm accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  s1 := intg.next_subject_seq('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003001');
  s2 := intg.next_subject_seq('00000000-0000-7000-8000-00000000000a', 'onu', '00000000-0000-7000-8000-000000003001');
  IF s1 <> 1 OR s2 <> 2 THEN RAISE EXCEPTION 'subject seq: got %, %', s1, s2; END IF;

  UPDATE inv.olt SET notes = 'x' WHERE id = '00000000-0000-7000-8000-0000000001a1';
  SELECT version INTO v FROM inv.olt WHERE id = '00000000-0000-7000-8000-0000000001a1';
  IF v <> 2 THEN RAISE EXCEPTION 'touch trigger: version %', v; END IF;
END $$;

INSERT INTO svc.service_template (id, tenant_id, key, name)
VALUES ('00000000-0000-7000-8000-00000000c001', '00000000-0000-7000-8000-00000000000a', 'home-100m', 'Home 100M');
INSERT INTO svc.service_template_version (id, tenant_id, template_id, version_no, spec, spec_hash)
VALUES ('00000000-0000-7000-8000-00000000c101', '00000000-0000-7000-8000-00000000000a',
        '00000000-0000-7000-8000-00000000c001', 1, '{"services":[]}', '\x00');
UPDATE svc.service_template SET current_version_id = '00000000-0000-7000-8000-00000000c101', status = 'active'
 WHERE id = '00000000-0000-7000-8000-00000000c001';
DO $$
BEGIN
  BEGIN
    UPDATE svc.service_template_version SET spec = '{}' WHERE id = '00000000-0000-7000-8000-00000000c101';
    RAISE EXCEPTION 'template version mutable';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------------------
-- 8. Search projection follows source rows (insert, update, soft delete)
-- ---------------------------------------------------------------------------
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM inv.search_doc
   WHERE tenant_id = '00000000-0000-7000-8000-00000000000a' AND entity_type = 'onu'
     AND search_text LIKE '%' || lower('TC0000000') || '%';
  IF n <> 7 THEN RAISE EXCEPTION 'search: expected 7 ONU docs, got %', n; END IF;
  UPDATE inv.onu SET description = 'Mama Mboga shop' WHERE id = '00000000-0000-7000-8000-000000003002';
  SELECT count(*) INTO n FROM inv.search_doc WHERE search_text LIKE '%mboga%';
  IF n <> 1 THEN RAISE EXCEPTION 'search: update not projected'; END IF;
  UPDATE inv.onu SET deleted_at = now() WHERE id = '00000000-0000-7000-8000-000000003002';
  SELECT count(*) INTO n FROM inv.search_doc WHERE entity_id = '00000000-0000-7000-8000-000000003002';
  IF n <> 0 THEN RAISE EXCEPTION 'search: soft-deleted ONU still indexed'; END IF;
  SELECT count(*) INTO n FROM inv.search_doc WHERE entity_type = 'olt';
  IF n <> 2 THEN RAISE EXCEPTION 'search: expected 2 OLT docs, got %', n; END IF;
END $$;

\echo 'ALL CHECKS PASSED'
ROLLBACK;
