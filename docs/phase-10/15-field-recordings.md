# FiberCore OSS — Phase 10 step 15: field recordings and driver certification

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-015 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed** (D227–D234) |
| Date      | 2026-12-26 |
| Inputs    | FC-P5-001 §11 (fixtures, recorder, conformance, certification levels, D35), FC-P10-005 §5 (ZTE stays `experimental` until run on a real device), PROGRESS §5 item 2 |
| Artifacts | [`recording.ts`](../../packages/driver-sdk/src/recording.ts) in the driver SDK (recording, replay, read exercise, anonymiser), [`serial.ts`](../../packages/driver-sdk/src/serial.ts) (moved from the drivers package), [`record.ts`](../../server/src/modules/drivers/record.ts) (`driver-record`, `driver-replay`), [`support-matrix.ts`](../../packages/drivers/src/support-matrix.ts), [`packages/drivers/recordings/`](../../packages/drivers/recordings/), the generated [support matrix](../guides/support-matrix.md); tests in [`recording.test.ts`](../../packages/driver-sdk/test/recording.test.ts) and [`recordings.test.ts`](../../packages/drivers/test/recordings.test.ts); the release check in [`verify/e2e.mjs`](../../server/verify/e2e.mjs) |

---

## 1. Why this step, and what it does not claim

The next item on the roadmap was "ZTE on a real device": run the ZTE driver against a real C320 or C600 and move it from `experimental` towards `certified`. The Huawei families are `experimental` for the same reason.

There is no OLT in this project's environment. Without one, the honest deliverable is the means to do it anywhere, in one step, without risk:

- An operator with a ZTE or Huawei OLT runs one **read-only** command.
- It records what the device answers to every read operation of its driver, and runs each operation.
- It reports what works and what does not, then writes a file with the customer data replaced. The operator can read the file and share it.
- A developer replays that file into the driver, fixes the parser, and keeps the file as a fixture, so the fix stays fixed.
- A family becomes `certified` when such recordings come from two real devices. A test enforces this, and the support matrix is generated from the recordings.

**This step certifies nothing yet:** every family stays at its level. The pipeline is proven end to end against both simulators, over real SSH, from the built release (§8). The first real-device recording is the next step, and needs an operator with an OLT.

The Phase 5 design planned this as `fibercore driver record --olt <id>` (FC-P5-001 §11.2). §3 explains why the command now takes a host instead.

## 2. Recorded at the driver's channel boundary (D227)

A recording could hold the raw bytes of the terminal session, or the driver's questions and answers. It holds the questions and answers:

- each CLI command (with its mode) and the cleaned output, or the error with its detail;
- each SNMP get or walk and its values.

**Why this level:**

- Drivers parse exactly this, so a recording replays straight into `driver.open()` without a terminal, a pager or prompts.
- Terminal handling (pagers, split prompts, ANSI, confirmations) is the CLI engine's job, and it is already tested with `ScriptedDevice`.
- It is the same for SSH, Telnet and a remote collector.
- Errors are kept with their detail. Drivers read it: the ZTE driver treats "No related information to show" as an empty answer.

On replay, the same question gets the next recorded answer, then the last one again. A question the recording does not hold fails, and is listed as "not recorded".

A file holds `source` (real device or simulator, driver and version, family, model, firmware, a device fingerprint), the detection facts, the answers, the anonymisation counts and `expected`: the results the driver read.

## 3. `driver-record`: standalone and read-only (D228)

```sh
FC_RECORD_PASSWORD='…' node server.js driver-record --host 10.20.0.5 --user noc-read
# @fibercore/driver-zte 0.1.0, family c300: C320 firmware V2.1.0
#   ok    inventory.readOnus  (412)
#   FAIL  telemetry.readOptical  parse_error: …
# 14/15 operations worked
# written to recording-driver-zte-C320-V2.1.0.json. Read it before you share it…
```

- **No configuration, no database.** It runs on any host that reaches the OLT: a laptop, a remote collector's host, a jump box. It does not need FiberCore to be installed against that OLT. It uses the same transports, host guard (`FC_DEVICE_HOST_ALLOW`) and driver detection as the server.
- **Read-only by construction.** The driver gets a channel that refuses every command that does not start with `display` or `show`, and every SNMP SET. Refused commands are not recorded. Besides them, the CLI engine sends only its dialect's session set-up and the mode changes that reach a read's mode. These are `enable` and `quit`, and for Huawei's optical readings `config` and `interface gpon F/S`, since `display ont optical-info` exists only in that mode. Entering a mode changes nothing on the device.
- **No secret on the command line.** The password comes from `FC_RECORD_PASSWORD` or `--password-file`, the SNMP community from `FC_RECORD_SNMP_COMMUNITY` or `--snmp-community-file`. The SSH host key is printed, and can be pinned with `--host-key`.
- **Every operation runs, whatever fails:** identity, chassis, cards, PON ports, ONUs, profiles, VLANs, used resources, discovery, the configuration of the first three ONUs (`--onus`), ONU status, optical readings, traffic, OLT health and the configuration backup (`--no-backup` leaves it out).
- **Exit codes:**
  - 0: everything worked.
  - 1: the file is written, but some operations failed. This is the useful case to share.
  - 2: no session.
  - 64: usage.
- The file is written with mode 0600.

`--olt <id>`, as planned in Phase 5, would need the database, the master key and a core process that can reach the OLT. A host-based command works in all the places where the OLT is reachable and the core is not, which is often why an OLT sits behind a collector.

## 4. Anonymisation (D229)

Recordings are meant to be shared, so customer data is replaced before anything is written:

| Replaced | Found by | Stand-in |
|---|---|---|
| ONU and board serials | the driver's results (`serial`), and the shape: `HWTC1A2B3C4D`, `HWTC-1A2B3C4D`, `485754431A2B3C4D` | the same vendor prefix and 8 other hex digits, in each of the three forms |
| Descriptions and ONU names | the driver's results (`description`), and `name` / `description` / `desc` / `alias` lines in configuration | the same shape: letters, digits, spaces and punctuation in the same places |
| Host names | SNMP `sysName`, `hostname` / `sysname` in configuration | the same shape |
| Passwords, LOIDs, communities, keys | the driver's results (`password`, `loid`), `Password : …` style fields in any output, and keyword values in configuration | `*` for each character; unset values (`0x000…`, `N/A`) are kept |
| IPv4 addresses | their shape, except masks, `0.0.0.0` and loopback; OIDs are not addresses | the same number of digits in each octet |
| MAC addresses | their shape, in the three usual notations | a locally administered address (`02…`), in the same layout and case |

**Design choices:**

- **Same shape.** OLT tables are often fixed-width, and parsers find columns from headers. A stand-in of the same length keeps every column where it was.
- **Consistent.** The same original always gets the same stand-in, so an ONU's serial in the state table and in its configuration still match.
- **Not reversible.** Stand-ins are derived with a random key that is never stored, so nobody can reverse them by guessing.
- **Whole words only.** A description `100234` never changes part of a counter.

**Two checks before writing:**

1. **Nothing left behind.** No value the anonymiser learned is still in the file. If one is, the command refuses to write and asks for a bug report.
2. **Meaning kept.** The anonymised answers are replayed into the driver, and the results must equal the original results with the same replacements applied. A difference is printed as a warning.

The second replay's results become `expected`. The backup is compared by success only, since it is kept as a digest.

**The limit:** a free-text field the driver does not parse, and that is not in one of the forms above, is kept. The command says so, and asks the operator to read the file before sharing it.

## 5. `driver-replay` and recordings as fixtures (D230)

`node server.js driver-replay FILE` replays a recording into the installed driver. It prints each operation and every difference from `expected` (for example `inventory.readOnus: result differs at [3].admin_up: expected true, got false`), and exits 1 on any difference. `--update` stores the new results after a deliberate parser fix.

Recordings live in [`packages/drivers/recordings/<vendor>/`](../../packages/drivers/recordings/). The drivers' test suite replays every file. It requires that:

- detection still picks the recorded family;
- the driver asks only for recorded things;
- the results equal `expected`.

A change that breaks reading a recorded device fails `npm test`.

Two simulator recordings ship now: Huawei MA5800-X7 and ZTE C320, made with `driver-record` over SSH against `simulate-olt`. They exercise the whole pipeline. They are marked `"kind": "simulator"` and never count towards a level.

## 6. Certification from recordings (D231, D232)

The levels of FC-P5-001 §11.4, now enforced:

| Level | Rule |
|---|---|
| `certified` | Recordings from **at least two real devices or firmware versions** replay correctly. A test fails otherwise, so a family cannot be marked `certified` by editing its manifest alone |
| `community` | Contributed or standard-based, checked by its own tests (the generic SNMP driver: standard MIB-II only) |
| `experimental` | Built from vendor documentation; not yet recorded from a real device |

**Telling devices apart:** two recordings come from different devices when their `device_id` differs. The `device_id` is the first 16 hex digits of a sha256 of the chassis serial: it tells devices apart without naming one, and chassis serials are long enough that guessing them is impractical. Without a serial, the firmware version tells recordings apart. The same device recorded twice counts once.

**Support matrix:** [docs/guides/support-matrix.md](../guides/support-matrix.md) is generated by `npm run support-matrix` from the manifests and the recordings. It lists each family's level, real devices recorded, firmware recorded and capabilities. A test fails if the file is out of date, so it cannot drift from the code (FC-P5-001 §11.4).

**Moving a family up:**

1. Collect two real-device recordings.
2. Fix what they show.
3. Commit them.
4. Change the family's `certification`.
5. Run `npm run support-matrix`.

## 7. Reuse

The recording, replay, exercise and anonymiser are in the driver SDK, not the server. A third-party driver gets the same tooling and the same rule. The GPON serial helpers (`vendorSerial`, `hexSerial`) moved from the drivers package into the SDK, so the anonymiser and the drivers share one copy (D233).

## 8. How it was verified (D234)

| Check | What it proves |
|---|---|
| SDK unit tests (6) | Only `display`/`show` commands pass, and refused ones are not recorded. SNMP SET is never sent. Errors replay with their detail, and the mode is part of the question. 64-bit counters and octets survive JSON. A repeated question gets the next answer. The anonymiser handles all serial forms, keeps tables aligned and is idempotent, with a new key per recording. Addresses keep their digit counts while masks and OIDs stay. MACs are handled in the three notations. Secrets of any length, configuration names and the banner host name are replaced, and nothing learned is left. Results comparison names the first difference. `device_id` names nothing |
| Drivers tests (5) | Both recordings replay exactly as recorded through the current drivers. The certification rule holds for the bundled drivers, and its edge cases are checked: no real devices; the same device twice; two devices; firmware without a fingerprint; per family. The support matrix is current |
| By hand, against both simulators over SSH | 15 of 15 operations each. 28 serials, 22 and 44 descriptions, and the host name replaced. No warnings. The simulators' serials and descriptions are absent, and the replay is identical |
| Release check on the built artefact | `driver-record` against `simulate-olt --vendor zte` over SSH: 15/15, only read commands sent, none of the simulator's serials or descriptions in the file. `driver-replay` gives the same results, and a changed expected result is reported with exit 1 |

**Not yet run against a real OLT.** That is the purpose of the tool, and the next step for anyone with a ZTE C300/C320/C600 or a Huawei MA5600/MA5800. The procedure is in the [driver SDK guide](../guides/driver-sdk-guide.md) §9.

## 9. Decisions

| ID | Decision |
|---|---|
| D227 | A recording holds the driver's questions and answers at the channel boundary (each CLI command with its mode and cleaned output or error with detail; each SNMP get and walk), not terminal bytes. It replays straight into `driver.open()`; a repeated question gets the next answer, then the last; an unrecorded question fails and is listed. Format 1 adds `source`, facts, anonymisation counts and `expected` results. |
| D228 | `node server.js driver-record --host …` is standalone (no configuration or database), uses the server's transports, host guard and detection, and is read-only by construction: only `display`/`show` commands and SNMP reads pass. Secrets come from environment variables or files, never arguments. It runs every read operation regardless of failures and exits 0 (all worked), 1 (written, some failed), 2 (no session) or 64 (usage). It replaces the Phase 5 `--olt` form. |
| D229 | Anonymisation replaces serials (in their three forms), descriptions and ONU names, host names, secrets, IPv4 and MAC addresses with consistent stand-ins of the same shape, derived with a random key that is never stored; known values match whole words only. Before writing, no learned value may remain (else it refuses) and a replay of the anonymised answers must read the same (else it warns). Free text it cannot recognise is kept, and the operator is told to read the file before sharing. |
| D230 | `driver-replay FILE [--update]` replays a recording into the installed driver and reports every difference from `expected`. Recordings in `packages/drivers/recordings/<vendor>/` are fixtures: the drivers' tests replay every one and require the recorded family, no unrecorded question and identical results. |
| D231 | `certified` requires recordings from at least two real devices or firmware versions (devices told apart by a 16-hex sha256 fingerprint of the chassis serial, else by firmware); a test enforces it. Simulator recordings never count. `community` and `experimental` keep their FC-P5-001 meaning. |
| D232 | `docs/guides/support-matrix.md` is generated from the manifests and recordings by `npm run support-matrix`, and a test fails when it is out of date. |
| D233 | The recording, replay, exercise and anonymiser live in the driver SDK, available to third-party drivers; the GPON serial helpers move from the drivers package into the SDK so there is one copy. |
| D234 | Verified by SDK and drivers tests, by hand against both simulators over SSH, and by a release check on the artefact. No family changes level in this step: no real-device recording exists yet. |
