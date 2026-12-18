# FiberCore OSS — Phase 10 step 9: polling OLTs through remote collectors

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-009 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Approved 2026-12-18** (D177–D183) |
| Date      | 2026-12-18 |
| Inputs    | FC-P7-001 §8 (collector design), FC-P8-008 (collector registration and traps), D106 (polling deferred) |
| Artifacts | [`server/src/modules/collector/relay.ts`](../../server/src/modules/collector/relay.ts), [`executor.ts`](../../server/src/modules/collector/executor.ts), [`wire.ts`](../../server/src/modules/collector/wire.ts), [`agent.ts`](../../server/src/modules/collector/agent.ts), [`drivers/runtime.ts`](../../server/src/modules/drivers/runtime.ts), [`platform/listen.ts`](../../server/src/platform/listen.ts), migration [`330_collector_calls.sql`](../../server/migrations/330_collector_calls.sql), the web page [`admin-collectors.tsx`](../../apps/web/src/routes/admin-collectors.tsx), tests in [`module8.test.ts`](../../server/test/module8.test.ts) and [`crypto.test.ts`](../../server/test/crypto.test.ts), the release check in [`verify/e2e.mjs`](../../server/verify/e2e.mjs) |

---

## 1. Why this step

Many ISPs keep their OLTs on a private management network. Until now FiberCore could manage an OLT only if the server itself could open SSH or SNMP to it. That meant a VPN to every point of presence, or the server inside the network. That is hard on cPanel and cloud hosting, where the brief says FiberCore must run.

Phase 8 shipped the remote collector for SNMP traps only and deferred polling (D106). This step finishes it. An OLT can now be **reached through a collector**, and every device job uses it:

- status and optical polls;
- inventory sync and ONU discovery;
- configuration backups;
- provisioning plans;
- connection tests.

The collector still only connects outbound, has no database and keeps no device credentials.

## 2. Where the work is split (D177)

The core keeps everything that decides *what* to do:

- driver choice (pinned or detected);
- the drivers' facets and parsers;
- the provisioning plan executor;
- the device-command audit.

The collector runs only the **raw channels**: SNMP get/walk/set and an SSH or Telnet login with its CLI engine.

`connect()` in [`runtime.ts`](../../server/src/modules/drivers/runtime.ts) now builds a session from a **device link**:

- **A local link** (`openLocalLink`, the code that was inline before) opens SNMP and SSH/Telnet from this process.
- **A remote link** has the same interface, and each operation is relayed to the collector.

The driver, the audit wrappers and `driver.open()` run on top of either link, unchanged. So a driver cannot tell whether it is reached directly or through a collector, and no driver needs changes.

The CLI engine needs the driver's dialect: its prompts, its mode changes and its paging. A dialect holds functions, so it cannot be sent over the wire. The collector builds the engine from **its own copy of the same bundled driver**, named by the core. The collector must therefore run the core's release. A collector that lacks the driver says so ("upgrade it").

A relayed command is rebuilt on the collector with `relayedCommand()`, a new driver SDK function. It checks the one-line rule again: no line breaks or control characters. The core built the command with `cmd` and validated tokens, so a collector never turns arbitrary text into several device commands.

## 3. The relay (D178)

```
worker (job)                 PostgreSQL                      API process                collector
  INSERT ops.collector_call ───► queued ── NOTIFY fc_collector_call ──► wakes long poll ◄── POST /collector/calls/next
                                                                   claims (SKIP LOCKED) ──► runs it on the OLT
  wakes, DELETE … RETURNING ◄── done ◄── NOTIFY fc_collector_result ◄── stores result ◄── POST /collector/calls/results
```

- **One row per operation** in `ops.collector_call`. The operations are `open`, `cli.ready`, `cli.run`, `snmp.get`, `snmp.walk`, `snmp.set` and `close`. Rows exist for milliseconds: the worker deletes the row when it reads the result.
- **The table is `UNLOGGED`.** A call that is in flight when PostgreSQL restarts is lost either way, because its worker's session is gone. Skipping the WAL saves a write for every device command.
- **The collector long-polls any API process.** It waits up to 25 s, and gets up to 20 calls at once. The process claims rows with `FOR UPDATE SKIP LOCKED`, so the API can run as several processes (FC-P10-008) or several instances.
- **A long poll from a collector that has gone away** (a restart, a cut link) gets no calls. Calls are handed out only on a connection that is still open, so they are not lost to a dead socket.
- **The worker waits on NOTIFY and re-checks its row every 2 s** in case a notification was missed. Each call has a deadline: the operation's own time plus 30 s to be picked up. Past the deadline the call is deleted and the job sees a `timeout` driver error, like a slow OLT. The scheduler leader purges calls nobody will read.
- **Calls of one session run in order on the collector**, and up to 64 calls run at once across sessions. A session nobody has used for 2 minutes is closed: its worker died, or its `close` call was lost.

Each process now has **one LISTEN connection** (`PgListener`) for every channel its modules need. Modules subscribe with `ctx.listen(channel, fn, resync)`. After a reconnect, `resync` lets each subscriber look for what it missed (D181). The realtime gateway's event listener moved onto it, so a process still opens one LISTEN connection, not one per feature.

## 4. Credentials (D179)

FC-P7-001 §8 requires that credentials "arrive per job, encrypted to the collector's key".

- **The key pair.** On first start the collector creates an X25519 key pair. It keeps it in `FC_DATA_DIR/collector-key.json` (mode 0600) and reports the public key in its heartbeat.
- **Sealing.** For each session, the `open` call carries the CLI and SNMP credentials sealed to that key with `sealTo()`:
  - an ephemeral X25519 key;
  - HKDF-SHA256;
  - AES-256-GCM;
  - the context `collector-id:session-id` bound in as additional data, so a sealed blob cannot be replayed into another session or opened by another collector.
- **On the collector.** It opens the blob only to log in, and keeps nothing after the session closes.
- **In the database.** The credentials never appear in plaintext. The `open` row holds only the sealed blob, and the worker deletes the row when it reads the answer. The test checks the row while it waits.

The collector token remains the root of trust. Whoever holds the token can report a key of their own and then receive the credentials of that collector's OLTs. The security guide says so, and says what to do when a collector is lost: revoke it, then change its OLTs' passwords. Mutual TLS with a pinned collector certificate would remove that dependency; it is not in this step.

## 5. Failing fast (D180)

An OLT whose collector is unavailable should not hang a job for minutes. Before opening a session, the worker checks the collector and fails the job **at once** with a reason the operator can act on:

- the collector is **revoked**;
- the collector has been **offline** for more than 3 minutes (no heartbeat or traps);
- the collector **cannot poll**: an older release, with no polling capability or no key.

These errors are normal driver errors (`device_unreachable` or `unsupported`). So the OLT's reachability, the alarms and the Jobs page treat them like any unreachable OLT.

## 6. Web UI (D183)

- **Administration → Collectors** (permission `platform:status`; changes need `collector:manage`). It lists each collector with:
  - its status;
  - what it can do (traps, polling);
  - its host, version and when it was last heard from.

  It creates a collector and shows the token once, with the start command. It also issues a new token or re-enables a collector, and revokes one, with type-to-confirm.
- **Add OLT wizard.** A **Reach it through** choice appears when collectors exist. The connection test then runs through the collector too.
- **OLT page.** A *Reached through* line, and a **Collector** button to change it. Collectors that cannot poll are shown but cannot be chosen.

## 7. Verification

| Check | Result |
|---|---|
| Integration test with an in-process collector agent and the SSH simulator | **Sync through the collector:**<ul><li>the sync ran through the collector;</li><li>every command was audited by the core.</li></ul>**With the collector stopped, a poll waited in the queue:**<ul><li>the waiting row held the credentials sealed (no `password`, no user name);</li><li>the restarted collector kept its key, took the waiting call and the poll succeeded;</li><li>every answered row was gone.</li></ul>**Other paths:**<ul><li>a connection test through the collector detected the Huawei driver;</li><li>after revocation a sync failed in under 10 s with "revoked".</li></ul> |
| Unit tests | <ul><li>`sealTo`/`openFrom`: a wrong key, a wrong context and a tampered ciphertext are refused, and the ephemeral key is fresh each time;</li><li>the wire format: octet strings, 64-bit counters and driver errors survive JSON;</li><li>`relayedCommand` refuses line breaks and control characters.</li></ul> |
| Release check (`verify/e2e.mjs`) | **15/15.** The built artefact ran as a real `FC_ROLE=collector` process:<ul><li>it connected and reported polling;</li><li>its key file is 0600;</li><li>an OLT moved to it synced through it (7 boards);</li><li>`fc_collector_relay_calls_total` counted the calls.</li></ul> |
| Browser checks (`apps/web/test/e2e.mjs --admin …`) | **166/166.** The Collectors page passed axe in light, dark and phone layouts. One flow ran end to end:<ul><li>create a collector, with the token shown once;</li><li>a heartbeat shows it as connected with traps and polling;</li><li>the OLT page offers it under **Collector**;</li><li>revoking it makes its token stop working.</li></ul> |
| Latency (simulator, 131 ONUs, same host, medians of 15) | <ul><li>**Status poll:** 422 ms direct, 457 ms through the collector (6 relayed calls, about 6 ms each).</li><li>**Inventory sync:** 607 ms both ways.</li></ul> |

The latency was measured on one host, so it shows the relay's own cost. A real collector adds the round-trip time between it and the core to each relayed call.

The G6 load target (500 OLTs, FC-P10-006) was measured with direct polling. It was not repeated with the OLTs behind collectors. Each relayed operation costs:

- an insert and a delete on an unlogged table;
- two NOTIFYs;
- an HTTP round trip.

Spreading the OLTs over several collectors keeps each collector's 64 calls in flight well clear of that load.

## 8. Decisions

| # | Decision |
|---|---|
| D177 | An OLT with a `collector_id` is reached through that collector for every device job and for connection tests. The split is at the raw channel. The core keeps:<ul><li>driver choice;</li><li>the drivers' logic;</li><li>the plan executor;</li><li>the device-command audit.</li></ul>The collector:<ul><li>opens SNMP and SSH/Telnet;</li><li>runs the CLI engine from its own copy of the bundled driver the core names;</li><li>rebuilds each command with the one-line check (`relayedCommand`).</li></ul> |
| D178 | Relayed operations are rows in the unlogged `ops.collector_call`. The worker inserts a row and sends NOTIFY. Collectors long-poll any API process (up to 25 s, claimed with `SKIP LOCKED`, only on a live connection) and post results back, which wakes the worker by NOTIFY with a 2 s re-check. The worker deletes the row as it reads the result. Each call has a deadline: the operation's time plus 30 s. The leader purges leftovers. |
| D179 | Device credentials go to a collector per session, sealed to the X25519 key it creates in `FC_DATA_DIR` (0600) and reports in its heartbeat. The seal uses an ephemeral key, HKDF-SHA256 and AES-256-GCM, bound to `collector:session`. A collector never stores credentials. The collector token stays the root of trust. |
| D180 | A job for an OLT whose collector is revoked, offline (no contact for 3 minutes) or unable to poll fails at once with that reason, as a normal driver error. |
| D181 | Each process has one LISTEN connection for all channels (`PgListener`), offered to modules as `ctx.listen(channel, fn, resync)`, with a resync after every reconnect. Realtime events use it. |
| D182 | Wire format: octet strings as base64, 64-bit counters as decimal strings, driver errors as code, message and JSON-safe detail. A walk returns its rows in one result (at most 50,000). On a collector, calls of one session run in order, at most 64 calls run at once, and a session idle for 2 minutes is closed. |
| D183 | The web UI gets **Administration → Collectors** (create with the token shown once, new token, revoke) and a **Reach it through** choice in the Add OLT wizard and on the OLT page. Only collectors that can poll may be chosen. |
