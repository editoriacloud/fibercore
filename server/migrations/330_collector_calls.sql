-- 330_collector_calls.sql : device calls relayed through remote collectors
-- (FC-P10-009).
--
-- An OLT with a collector_id is reached through that collector: the worker
-- that polls it keeps the driver, the plan executor and the device-command
-- audit, and asks the collector to run the raw channel operations (open a
-- session, run one CLI line, an SNMP get/walk/set, close). Each operation is
-- one row here. The worker inserts it and sends NOTIFY fc_collector_call; the
-- collector long-polls an API process, which claims queued rows with
-- FOR UPDATE SKIP LOCKED; the collector posts the result, the API process
-- stores it and sends NOTIFY fc_collector_result; the worker deletes the row
-- as it reads the result. Rows live for seconds.
--
-- UNLOGGED on purpose: a call in flight when PostgreSQL restarts or fails over
-- is lost either way (its worker and session are gone), and the table sees a
-- write for every device command, so skipping the WAL saves real I/O. The
-- `open` call carries the device credentials sealed to the collector's public
-- key (X25519), never in plaintext; its row is deleted when read.
CREATE UNLOGGED TABLE ops.collector_call (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  collector_id  uuid NOT NULL,
  session       uuid NOT NULL,
  op            text NOT NULL CHECK (op IN ('open', 'cli.ready', 'cli.run', 'snmp.get', 'snmp.walk', 'snmp.set', 'close')),
  args          jsonb NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'done', 'failed')),
  result        jsonb,
  error         jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  finished_at   timestamptz,
  deadline_at   timestamptz NOT NULL
);
CREATE INDEX collector_call_queued_idx ON ops.collector_call (collector_id, id) WHERE status = 'queued';
CREATE INDEX collector_call_deadline_idx ON ops.collector_call (deadline_at);
SELECT fc.enable_tenant_rls('ops.collector_call');

-- The collector's X25519 public key (base64 SPKI DER), reported in its heartbeat.
ALTER TABLE ops.collector ADD COLUMN public_key text;
