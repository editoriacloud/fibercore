# FiberCore OSS — Phase 5: Driver Design

| Field     | Value |
|-----------|-------|
| Document  | FC-P5-001 |
| Phase     | 5 — Vendor driver architecture |
| Status    | **Approved 2026-12-12** (D30–D36) |
| Date      | 2026-12-12 |
| Inputs    | SRS FC-P2-001 v1.1 (FR-DRV-*, FR-PRV-*, FR-TEL-*), database design FC-P3-001, API design FC-P4-001, decisions D1–D29 |
| Artifacts | [`packages/driver-sdk/`](../../packages/driver-sdk/): reference TypeScript for the SDK contracts, the injection-safe command builder, the plan executor, the CLI session engine, Huawei/ZTE dialects, a scripted device simulator, a reference Huawei planner, and 36 tests |
| Next      | Phase 6 — UI/UX design |

---

## 1. Summary

A driver is the only vendor-specific code in FiberCore. Everything else (API, database, jobs, alarms, webhooks, UI) talks to devices through one contract. This document defines that contract and the machinery around it.

The design rests on five ideas:

1. **Capabilities, not one big interface.** A driver declares what each device family can do (`onu.provision`, `onu.optical.read`, `config.backup`, …) and implements matching *facets*. The UI and API show and allow exactly what the device supports. No fake `NotImplemented` methods. (D30)
2. **Drivers plan; the core executes.** A driver turns a vendor-neutral intent into a serialisable **Plan**: ordered steps, each with a compensation. The core's `PlanExecutor` runs it with one writer per OLT, persists every step, rolls back on failure, verifies by reading config back, and resumes safely after a crash. Every vendor gets the same safety for free. (D31)
3. **No string concatenation reaches a device.** Every value goes through a typed validator that returns a `SafeToken`. The `cmd` template accepts nothing else. Command injection becomes a compile error. (D32)
4. **SNMP for telemetry, CLI for configuration.** Polling 100k ONUs over CLI is not feasible. Bulk SNMP walks are, and drivers decode vendor index formats. (D33)
5. **Universal through data as well as code.** Long-tail and white-label OLTs can be supported with *declarative driver profiles* (templates and parsers as data) that run on the same engine and safety rails. (D34)

All five are implemented in the reference SDK and tested, not just described (§16).

### 1.1 How this answers the brief's driver methods

The brief asks for 16 methods. All of them exist; they are grouped by capability so unsupported ones are visible rather than throwing at runtime. The mapping is exported as `BRIEF_METHOD_MAP` and checked by a test.

| Brief method | SDK equivalent | Capability |
|---|---|---|
| connect / disconnect | `Driver.open(ctx)` → `DeviceSession`, `session.close()` | — |
| execute | `session.cli.run(cmd)` (permission `olt:cli`, always audited) | `cli.raw` |
| discoverONU | `session.discovery.discover(pon?)` | `onu.discover` |
| provisionONU | `session.lifecycle.planProvision(intent)` → executor | `onu.provision` |
| deleteONU | `lifecycle.planDelete(target)` → executor | `onu.delete` |
| enableONU / disableONU | `lifecycle.planAction(target, 'enable' \| 'disable')` | `onu.enable` / `onu.disable` |
| rebootONU / factoryReset | `lifecycle.planAction(target, 'reboot' \| 'factory_reset')` | `onu.reboot` / `onu.factory_reset` |
| readSignal | `session.telemetry.readOptical(pon?)` (streaming) | `onu.optical.read` |
| readTraffic | `session.telemetry.readTraffic(pon?)` (raw counters) | `onu.traffic.read` |
| backup / restore | `session.config.backup()`, `config.planRestore(backup)` → executor | `config.backup` / `config.restore` |
| detectFirmware | `Driver.detect(facts)` + `session.identity` | `detect` |
| capabilities | `session.capabilities` (family declaration refined at runtime) | — |

### 1.2 Why not a flat 16-method interface?

The flat interface is what SmartOLT-style tools effectively have, and it causes the problems listed in Phase 1 (W2, W5, W7):

- Every driver must implement every method, so unsupported operations become runtime errors the UI cannot predict.
- `provisionONU()` that sends commands directly cannot be dry-run, reviewed, resumed or rolled back consistently. Each driver re-invents (or skips) error recovery.
- Reads that return a whole OLT at once (`readSignal()` → array) do not scale to 2,000 ONUs per OLT. Streaming iterators do.

---

## 2. Requirements covered

| Requirement | Where |
|---|---|
| FR-DRV-001, 002, 013 (plugin packages, manifest, loading) | §4 |
| FR-DRV-003 (interfaces grouped by capability), FR-DRV-004 (capability check before running) | §1.1, §5, §6 |
| FR-DRV-005 (intent → plan → apply → verify → rollback), FR-DRV-006 (dry run), FR-DRV-009 (serialised writes) | §7 |
| FR-DRV-007, 008, 010 (transports, session pool, timeouts, circuit breaker) | §8, §9 |
| FR-DRV-011 (traps, syslog) | §10.4 |
| FR-DRV-012 (simulator, conformance suite), D14 | §11 |
| FR-DRV-014 (raw CLI) | §6, §13 |
| FR-PRV-011 (drift), FR-PRV-012 (brownfield import via inventory reads) | §7.4, §6 |
| FR-TEL-001..005 (optical, status, traffic, health, live reads) | §10 |
| FR-CFG-001..004 (backup, restore) | §6, §7 |
| NFR-PERF-003..005 (event latency, detection, provisioning time) | §14 |
| NFR-SEC-003, 006, 011, 012 (secrets, injection, driver trust, insecure transports) | §8, §13 |

---

## 3. Architecture

```mermaid
flowchart TB
  subgraph Core["FiberCore core (vendor-neutral)"]
    API["API / jobs<br/>(Phase 4)"] --> PROV["Provisioning service<br/>intent resolution"]
    PROV --> REG["Driver registry<br/>detect · capabilities"]
    PROV --> EXEC["PlanExecutor<br/>lock · persist · rollback · verify"]
    POLL["Poller / collector"] --> REG
    TRAP["Trap & syslog receiver"] --> REG
    EXEC --> POOL
    POLL --> POOL["Session pool<br/>per-OLT limits · backoff"]
  end
  subgraph SDK["Driver SDK (shared runtime)"]
    POOL --> CLI["CLI engine<br/>prompts · pager · confirm"]
    POOL --> SNMP["SNMP v2c/v3<br/>GETBULK walker"]
    CLI --> T1["SSH / Telnet"]
    SNMP --> T2["UDP 161"]
    TOK["SafeToken · cmd``"]
  end
  subgraph Drivers["Drivers (vendor-specific, pure)"]
    HW["@fibercore/driver-huawei"]
    ZTE["@fibercore/driver-zte"]
    VS["@fibercore/driver-vsol"]
    PRO["Declarative profiles<br/>(YAML, D34)"]
  end
  REG --> HW & ZTE & VS & PRO
  HW & ZTE & VS & PRO -. "use" .-> TOK
  HW & ZTE & VS & PRO -. "plans / parsed data" .-> EXEC
```

**Layering rules**

| Layer | May do | May not do |
|---|---|---|
| Driver | Build plans, parse output, decode SNMP indexes and traps, declare capabilities | Touch the database, queue, clock, file system or network directly; keep state between sessions |
| SDK runtime | Own transports, sessions, CLI engine, token validation | Know about tenants, ONU records or jobs |
| Core | Resolve intents from the service catalogue, allocate resources, lock, persist, emit events | Contain vendor command strings |

Drivers being pure translators is what makes them testable against fixtures, safe to load, and simple enough for the community to write.

---

## 4. Packaging, manifest and loading

### 4.1 Package

A driver is an npm package (`@fibercore/driver-<vendor>` for first-party ones) whose default export is a `Driver`:

```ts
export default {
  manifest,                                // static, JSON-serialisable
  detect(facts) { … },                     // pure, no I/O
  async open(ctx) { return session; },     // gets transports from the core
} satisfies Driver;
```

The manifest (see `DriverManifest` in [`types.ts`](../../packages/driver-sdk/src/types.ts)) declares:

- `id` (package name, stored in `inv.olt.driver_id`), `vendor`, `version`, and `sdk`, the semver range of the SDK it was built for.
- `families`, each with model/firmware regexes, PON technologies, static capabilities, and a certification level (`certified` / `community` / `experimental`).
- `transports` it needs and `detection` rules (sysObjectID prefixes such as `1.3.6.1.4.1.2011.` for Huawei and `1.3.6.1.4.1.3902.` for ZTE, sysDescr and CLI banner patterns).
- `settings_schema` (JSON Schema rendered as a form in the OLT settings page, stored in `inv.olt.driver_settings`).
- `resource_pools` (ONU IDs per PON, service-port indexes per OLT, gemports per ONU) that the core's allocator (`prov.resource_allocation`) manages.

### 4.2 Loading and trust (D36)

| Source | How it is loaded | Trust |
|---|---|---|
| First-party drivers | Bundled in the release, loaded at start | Signed with the release |
| Admin-installed drivers | Installed with `fibercore driver install <pkg@version>` into the app directory; recorded with its integrity hash (SRI) in `ops.setting` | Hash checked at every start; a mismatch disables the driver and raises a system alarm |
| Declarative profiles (D34) | YAML files imported through the API/UI and stored in the database | Data only; validated against a schema; cannot execute code |

There is no runtime download of code from the internet: a cPanel or air-gapped install must behave the same as a connected one.

Drivers run inside the `worker` and `poller` processes (or the single process on cPanel). Node's worker threads are not a security boundary, so, as NFR-SEC-011 already states, an enabled driver has full trust; the trust line is drawn at installation (admin action plus integrity pinning), not at runtime isolation. An out-of-process driver host (JSON-RPC over stdio) stays an option for later; the plan/executor split already makes the driver surface serialisable, so it can be added without changing drivers.

### 4.3 SDK compatibility

The registry refuses a driver whose `sdk` range does not include the running `SDK_VERSION`. SDK minor versions only add optional facets and capabilities; removals or signature changes are a major version and go through a deprecation window of at least one minor release.

---

## 5. Detection and capability resolution

```mermaid
sequenceDiagram
  participant U as Operator / API
  participant R as Registry
  participant D as Drivers
  participant O as OLT
  U->>R: add OLT (host, credentials, driver_mode=auto)
  R->>O: SNMP GET sysObjectID, sysDescr (if SNMP configured)
  R->>O: SSH/Telnet connect, read banner + first prompt
  R->>D: detect(facts) for every driver (pure)
  D-->>R: {confidence, family_key, model, firmware}
  R->>R: highest confidence wins (ties → certified family)
  R->>D: open(ctx) → session.capabilities
  R-->>U: OLT saved with driver_id, family, capabilities snapshot
```

- `detect()` is pure, so the registry can run every driver on the same facts without side effects, and the logic is unit-tested on recorded facts.
- `driver_mode = pinned` skips detection (for devices with misleading sysObjectIDs, common among white-label OEMs).
- Capabilities are resolved in two stages: the family's static declaration, then `session.capabilities`, which the driver may narrow after probing (for example, a firmware without `ont optical-info` support reports `onu.optical.read: partial`). The result is stored in `inv.olt.capabilities` and drives:
  - the API: an operation needing a missing capability returns `422 capability_not_supported` (FR-DRV-004) before any job is created;
  - the UI: actions are hidden or disabled, with the `note` as tooltip.
- Re-detection runs on firmware change (detected by the poller from `sysDescr`/uptime reset), on demand, and after a driver upgrade.

---

## 6. Interfaces

The full contract is in [`driver-sdk/src/types.ts`](../../packages/driver-sdk/src/types.ts). Its main shapes:

```ts
interface DeviceSession {
  capabilities: CapabilitySet;
  identity: DeviceIdentity;
  inventory?: InventoryFacet;   // cards, PON ports, ONUs, profiles, VLANs
  discovery?: DiscoveryFacet;   // unprovisioned ONUs (autofind / uncfg)
  lifecycle?: LifecycleFacet;   // planProvision, planDelete, planAction, readOnuConfig
  telemetry?: TelemetryFacet;   // AsyncIterable streams: status, optical, traffic; OLT health
  config?: ConfigFacet;         // backup, planRestore
  events?: EventsFacet;         // decodeTrap, decodeSyslog
  cli?: RawCliFacet;            // permission-gated raw CLI
  close(): Promise<void>;
}
```

Design choices in the types:

- **Facets are optional properties.** `session.lifecycle?.planProvision` makes "not supported" a type-level fact, and capabilities explain partial support.
- **Telemetry returns `AsyncIterable`.** The poller writes batches as they stream in (into `tel.onu_optical` with `COPY`), so memory stays flat for a 2,048-ONU OLT, and a slow OLT does not hold a large array.
- **Raw values, core-side maths.** Traffic is returned as raw `bigint` octet counters; the core computes rates and handles counter wrap and resets once for every vendor. Optical values are dBm or `null` (a device saying "no value" is not 0 dBm).
- **Errors are typed.** `DriverError` has a `code` (`device_unreachable`, `auth_failed`, `timeout`, `command_rejected`, `unsupported`, `invalid_parameter`, `resource_exhausted`, `parse_error`, `device_busy`, `verify_failed`) and `retryable`. The core maps codes to RFC 9457 problem types (D26) and retry policy.
- **Identifiers are positional.** `PonRef {frame, slot, port}` plus `onu_id` is what every OLT CLI addresses. Vendor naming (`0/1/0`, `gpon-olt_1/1/1`, `gpon_olt-1/1/1`) is produced inside drivers only.

---

## 7. Intent → Plan → Execute → Verify

### 7.1 Flow

```mermaid
sequenceDiagram
  participant API
  participant P as Provisioning service
  participant D as Driver (lifecycle)
  participant X as PlanExecutor
  participant O as OLT
  API->>P: POST /onus (or /onus/{id}/actions/…) → Job 202
  P->>P: resolve service plan → ResolvedService (VLANs, profiles, flows)
  P->>D: planProvision(intent, ctx)   [inside a DB transaction]
  D->>P: ctx.allocate('onu_id', '0/1/0') …
  D-->>P: Plan {steps + compensations, allocations, expect}
  alt dry_run
    P-->>API: preview: exact commands per step
  else apply
    P->>X: execute(plan, job_id)
    X->>X: acquire OLT write lock
    loop each step
      X->>X: persist step = running
      X->>O: commands (via CLI engine / SNMP)
      X->>X: persist step = succeeded | failed
    end
    X->>D: readOnuConfig(target)  (verify)
    X-->>P: succeeded | succeeded_with_warnings | rolled_back | failed(drift)
    P->>P: commit state, release unused allocations, emit outbox events
  end
```

### 7.2 Plan model

A `Plan` is plain data: it can be stored on the job, shown in the UI as "commands that will run", diffed, and replayed in tests.

```ts
interface PlanStep {
  id: string;                 // stable, e.g. 'ont.add', 'service_port.internet'
  description: string;
  action: PlanAction;         // { type: 'cli', mode, commands: SafeCommand[], confirm? } | snmp.set | driver op
  compensation?: PlanAction;  // undo, run in reverse order on failure
  idempotent: boolean;        // safe to re-run after a crash?
}
```

`expect` describes what verify must find (serial, profiles, flows, admin state). `allow_offline` marks plans where an offline ONU is acceptable (pre-provisioning).

### 7.3 Executor semantics

Implemented in [`executor.ts`](../../packages/driver-sdk/src/executor.ts) and covered by tests:

| Situation | Behaviour | Job status |
|---|---|---|
| All steps succeed, verify matches | — | `succeeded` |
| Verify matches but ONU offline and `allow_offline` false | Warning | `succeeded_with_warnings` |
| A step fails | Compensate that step and all earlier ones in reverse | `rolled_back` |
| Verify finds a mismatch | Compensate all steps in reverse | `rolled_back` (`verify_failed`) |
| A compensation fails, or a completed step has no compensation | Continue compensating the rest, flag drift, open a reconciliation alarm | `failed`, `drift: true` |
| Verify read itself fails | Do not roll back an applied change we cannot see; flag drift | `succeeded_with_warnings`, `drift: true` |
| Worker crashed: next worker finds a step `running` and the step is idempotent | Re-run it and continue | as above |
| Same, and the step is not idempotent | Treat as in doubt: compensate it and earlier steps | `rolled_back` (`in_doubt`) |
| Stored steps differ from the plan | Refuse to resume | error |
| Job cancelled | Stop before the next step; compensation still runs, with its own signal | `rolled_back` |
| `dry_run` | Render every command; no lock, no I/O, nothing persisted | `dry_run` + preview |

Rules that make this safe:

- **Compensations must be idempotent** ("undo if present"). That is why in-doubt rollback is safe. The conformance suite (§11.3) runs every compensation twice against the simulator.
- **One writer per OLT.** Many OLT CLIs misbehave with concurrent configuration sessions, and two jobs allocating on the same PON must not interleave. In-process this is `KeyedMutex` (FIFO, cancellable); across processes the executor takes `pg_try_advisory_lock(hash(olt_id))` with the same interface (`OltLock`). Reads (polling) do not take the lock.
- **Persistence model.** Step records map onto `ops.job_step` (Phase 3): each plan step is a `kind='device'` row; each compensation run is a separate `kind='compensate'` row with `compensates_seq`; verify is a `kind='verify'` row. `command_redacted` stores the rendered commands with secrets replaced (`redact()`).
- **Allocations are transactional.** Planning runs inside the job's DB transaction, so a planner that throws after allocating (for example on an unsupported flow) leaves nothing reserved. After apply, allocations of a rolled-back plan are released.

### 7.4 Drift and reconciliation

Drift means "the device may not match the database" (FR-PRV-011). It is raised by the executor (above) and by the periodic reconciler, which compares `readOnuConfig()` and inventory reads against the intent in `prov.onu_service_state`, sets `drift_status`, and emits `onu.drift.detected`. The ONU page offers re-apply intent (`POST /onus/{id}/reapply`) or adopt device state (`POST /onus/{id}/adopt-device-state`), both R2 in the Phase 4 catalogue. Re-apply uses the same plan machinery, so it is dry-runnable too.

---

## 8. Transports and session pool

| Transport | Library (licence) | Notes |
|---|---|---|
| SSH | `ssh2` (MIT) | Host-key pinning (TOFU, then strict); legacy KEX/ciphers (`diffie-hellman-group1-sha1`, `ssh-rsa`, CBC) only when enabled per OLT, because many deployed OLTs still need them |
| Telnet | built in (small IAC negotiator) | Many low-end OLTs offer only Telnet. Off by default; flagged as insecure on the OLT page (NFR-SEC-012) |
| SNMP v2c / v3 | `net-snmp` (MIT) | GETBULK walks with tunable max-repetitions; v3 authPriv recommended |
| NETCONF | over `ssh2` | Reserved for newer platforms (for example ZTE C600 and Huawei MA5800 on newer firmware); not in the MVP |
| HTTP | `undici` (MIT) | For OLTs whose management is web/JSON only |

**Session pool rules (per OLT, configurable in driver settings):**

- `max_cli_sessions` defaults to 1 for writes (the OLT lock) and 1 for reads. OLT VTY limits are small and shared with human operators, so FiberCore never takes more than configured.
- Sessions are reused for 60 s idle and then closed. Keepalives keep long jobs alive.
- Connection failures back off exponentially (1 s → 5 min) behind a per-OLT circuit breaker, so 50 unreachable OLTs do not exhaust worker slots. An open breaker marks the OLT `unreachable` and raises `olt.offline` through the normal alarm path.
- Credentials come from `inv.credential_set` and are decrypted only inside the transport factory; drivers never see passwords.

---

## 9. CLI session engine

Implemented in [`cli-session.ts`](../../packages/driver-sdk/src/cli-session.ts). Vendor differences are data in a `CliDialect` ([`dialects.ts`](../../packages/driver-sdk/src/dialects.ts)):

| Dialect field | Huawei SmartAX (illustrative) | ZTE ZXA10 (illustrative) |
|---|---|---|
| Prompts → modes | `host>` user, `host#` privileged, `host(config)#`, `host(config-if-gpon-0/1)#` → `interface gpon 0/1` | `host#`, `host(config)#`, `host(config-if)#` for any interface, `host(gpon-onu-mng)#` |
| Pager | `---- More ( Press 'Q' to break ) ----` → space | `--More--` → space |
| Auto-answers | `{ <cr>\|… }:` → Enter (optional-parameter prompt) | — |
| Confirmations | `(y/n)[n]:` | `[yes/no]` |
| Errors | lines starting `% `, `Failure:`, `Error:` | `%Error`, `% Invalid input`, `%Code n:` |
| Mode transitions | `enable`, `config`, `interface gpon F/S`, `quit` | `configure terminal`, `interface gpon-olt_R/S/P`, `exit`, `end` |

Engine guarantees (all tested):

- **Serial command queue** per session, even when callers run concurrently.
- **Mode tracking.** The engine knows the current mode from the prompt and runs the dialect's transitions before a command that needs another mode. When prompts do not name the interface (ZTE), `classify()` lets the engine keep the precise logical mode and re-enter interfaces only when needed.
- **Clean output.** ANSI escapes, backspace redraws and CR redraws are applied. Only complete lines are cleaned, and the unfinished last line is re-cleaned on every chunk, so a CR or escape sequence split across TCP reads still works (this was a real bug found by the tests). The echo and trailing prompt are removed.
- **Prompt settle time.** A prompt only counts if it is on the unfinished last line and nothing arrives for `prompt_settle_ms` (20 ms default). A prompt-like line inside output (`host#` in a config dump) does not end the command early, at any chunk size.
- **Confirmations refused by default.** A yes/no prompt is answered "no" and the command fails with `command_rejected` unless the plan step set `confirm: 'yes'`. A driver cannot accidentally confirm a destructive prompt it did not expect.
- **Timeouts and cap.** On timeout the engine sends Ctrl-C so the next command starts clean. Output over `max_output_bytes` (4 MiB default) aborts.
- **Closed channel** fails the pending command and all later ones with `device_unreachable`, which the session pool turns into reconnect/backoff.

---

## 10. Telemetry collection

### 10.1 Budget

100k ONUs with optical every 5 min and status every 1 min means ~333 optical rows/s and ~1,667 status checks/s across the fleet. CLI cannot do this: `display ont optical-info` style commands return one ONU per call and take ~0.3–1 s each. Hence D33:

| Data | Primary method | Fallback |
|---|---|---|
| ONU status (online/offline/LOS/dying-gasp) | SNMP walk of the vendor ONU status table, plus traps for immediate changes | CLI per-PON summary (`display ont info 0 all` style) |
| ONU optical (Rx/Tx/temp/voltage/bias) | SNMP walk per PON | CLI per ONU, low frequency, only for families without SNMP support |
| ONU traffic | SNMP 64-bit counters | — |
| PON port, uplink, OLT health | SNMP (IF-MIB `ifHCInOctets` etc., ENTITY-MIB, vendor tables) | CLI |

### 10.2 Driver responsibilities

- **OID tables and index decoding.** Vendors encode frame/slot/port/ONU into SNMP indexes differently (Huawei uses a packed ifIndex plus an ONU ID column; ZTE has its own packed interface index). The driver owns this decoding and returns `PonRef` + `onu_id`. OIDs are captured from vendor MIBs and recorded walks; this document deliberately cites none until they are verified against fixtures.
- **Unit conversion.** Raw values such as hundredths of dBm, or a sentinel for "no reading", become dBm or `null` in the driver.

### 10.3 Core responsibilities

Scheduling with jitter, per-OLT concurrency limits, one walk per table per OLT per interval (never per ONU), batch inserts into partitioned `tel.*` tables, `tel.*_latest` upserts, counter-to-rate conversion with wrap and reset detection, threshold evaluation (`tel.threshold`) that emits `onu.signal.warning` / `onu.signal.critical`.

### 10.4 Traps and syslog

The core runs the UDP trap and syslog listeners (or the remote collector does, D7). It maps the source address to an OLT and calls `events.decodeTrap()` / `decodeSyslog()` on that OLT's driver, which returns a neutral `DeviceEvent` (`onu.online`, `onu.offline`, `onu.dying_gasp`, `onu.los`, `pon.los`, `olt.card_fault`, `config.changed`). Events flow into `flt.event` → correlation → `flt.alarm` → outbox → webhooks (`onu.online`, `onu.offline`, `alarm.created`, … per the brief). Traps trigger a targeted status poll to confirm, so a lost or spoofed trap cannot leave state wrong for long.

---

## 11. Parsers, fixtures, simulator and certification (D14, D35)

### 11.1 Golden fixtures

Every parser is tested against recorded output from real devices, stored as files:

```
packages/driver-huawei/fixtures/ma5800-x7/V100R021/
  display_ont_autofind_all.txt          # raw output
  display_ont_autofind_all.json         # expected parsed result
  snmp/ont_optical_walk.snmprec         # recorded SNMP walk
  sessions/provision_ok.cast            # full recorded CLI session
```

Parsers are written to be tolerant: column positions are found from headers, unknown columns are ignored, and unparseable lines produce a `parse_error` warning with the line, never silent wrong data.

### 11.2 Recorder

Built in FC-P10-015 as `node server.js driver-record --host …` (standalone, so it runs wherever the OLT is reachable; D228). `fibercore driver record --olt <id>` records a read-only session (and SNMP walks) with secrets, serials and customer descriptions anonymised consistently, so operators can contribute fixtures for unsupported firmware without exposing customer data. Recordings replay through `ScriptedDevice` ([`simulator.ts`](../../packages/driver-sdk/src/simulator.ts)), which reproduces chunking, pagers, confirmations and hangs.

### 11.3 Conformance suite

A shared test suite every driver must pass for each declared family:

1. Manifest is valid; every declared capability has its facet; `BRIEF_METHOD_MAP` capabilities exist.
2. `detect()` identifies the family from recorded facts and rejects other vendors' facts.
3. Every parser matches its golden fixtures.
4. Every plan only contains `SafeCommand`s; injection strings in every intent field are rejected with `invalid_parameter`.
5. Provision → verify → delete against the simulator leaves the simulated device as it started.
6. Every compensation is idempotent (run twice).
7. A failure injected at each step rolls back to the starting state.
8. Telemetry streams decode recorded walks to the expected samples, including offline ONUs (`null` values).

### 11.4 Certification levels

| Level | Meaning | Shown in UI |
|---|---|---|
| `certified` | Conformance suite green on fixtures from at least two real devices or firmware versions; maintained by the project | Default |
| `community` | Suite green on contributed fixtures | Badge |
| `experimental` | Partial; write capabilities disabled unless the admin opts in per OLT | Warning badge |

The public support matrix (model × firmware × capability × level) is generated from manifests and fixture folders, so it cannot drift from the code.

---

## 12. Vendor designs (MVP, D11)

> All command examples are **illustrative**, based on public vendor documentation and common field usage. Exact syntax per firmware is pinned by golden fixtures before a family is marked `certified`.

### 12.1 Huawei SmartAX (MA5608T, MA5683T, MA5800 series)

| Concern | Approach |
|---|---|
| Detection | sysObjectID under `1.3.6.1.4.1.2011.`; banner/sysDescr contains `MA56xx` / `MA58xx`; version string gives `V100R0xx` |
| Discovery | `display ont autofind all` (with the `{ <cr>\|… }:` auto-answer) |
| Provision | In `interface gpon F/S`: `ont add P ID sn-auth SN omci ont-lineprofile-name … ont-srvprofile-name … desc "…"`; in config: `service-port IDX vlan SVLAN gpon F/S/P ont ID gemport G multi-service user-vlan CVLAN tag-transform translate` |
| Compensation | `ont delete P ID` (confirmed), `undo service-port IDX` |
| Actions | `ont activate` / `ont deactivate` / `ont reset` (confirmed) |
| Verify | `display ont info P ID` and `display service-port port F/S/P ont ID` |
| Telemetry | SNMP tables for ONU status and optical; `display ont optical-info P ID` as fallback |
| Resources | ONU ID per PON (0–127 for most GPON boards, up to 255 where the board allows: from the family limits), service-port index per OLT |
| Backup | `display current-configuration` (paged) or TFTP/SFTP backup where configured |

The reference planner ([`reference-huawei.ts`](../../packages/driver-sdk/src/reference-huawei.ts)) implements provision, delete, enable, disable and reboot this way and runs end to end against the simulator. It refuses factory reset and untagged flows rather than guessing their syntax.

### 12.2 ZTE ZXA10 (C300 / C320 vs C600 / C620)

Two families in one driver, because the CLIs differ materially:

| Concern | C300 / C320 | C600 / C620 |
|---|---|---|
| Interface naming | `gpon-olt_R/S/P`, `gpon-onu_R/S/P:ID` | `gpon_olt-R/S/P`, `gpon_onu-R/S/P:ID` |
| Discovery | `show gpon onu uncfg` | same command; output columns differ |
| Register | In `interface gpon-olt_…`: `onu ID type TYPE sn SN` | same pattern |
| Service | In `interface gpon-onu_…`: `tcont`, `gemport`, `service-port N vport V user-vlan C vlan S`; in `pon-onu-mng gpon-onu_…`: `service`, `vlan port eth_0/1 mode tag vlan C` | Model differs (VLAN profiles and `vport` mapping); planned as a separate planner sharing parsers |
| Prompt | `host(config-if)#` for every interface, so `classify()` keeps the logical mode | same |

`zteName()` validates and builds both naming styles from typed parts. The ZTE test drives the engine through interface changes using the generic prompt.

### 12.3 VSOL (V1600 series) and other white-label OLTs

VSOL and many OEM OLTs (C-Data, HSGQ, BDCOM and rebadged units) use Cisco-like CLIs with small variations, are often Telnet-only on older firmware, and expose partial SNMP. They are the main target of declarative profiles (D34): the VSOL driver ships as a profile on the generic engine plus a small code module only where needed (index decoding). Commands are captured from fixtures first; none are listed here to avoid guessing.

### 12.4 Declarative driver profiles (D34)

A profile is data that the generic driver interprets:

```yaml
# Illustrative shape, not a real device's syntax.
profile: example-oem-gpon
detect: { sys_descr: ["^EXAMPLE-OLT"], banner: ["Example OLT"] }
dialect:
  prompts: [{ mode: config, pattern: '\(config\)#$' }, { mode: privileged, pattern: '#$' }]
  pager: '--More--'
  errors: ['^% ']
operations:
  onu.provision:
    steps:
      - id: onu.add
        mode: 'interface gpon {pon.frame}/{pon.slot}'
        command: 'onu add {pon.port} {onu_id:int[1..128]} sn {serial:serial}'
        compensation: 'onu delete {pon.port} {onu_id}'
parsers:
  onu.discover:
    command: 'show onu unauth {pon}'
    table: { header: '^ONU-ID', columns: { serial: SN, model: Type } }
```

Each `{placeholder:type}` maps to a SafeToken validator, so profiles get the same injection protection as code drivers. Profiles pass the same conformance suite. This is how FiberCore can cover many white-label OLTs without a code release for each, which is the practical meaning of "universal".

---

## 13. Security

| Threat | Control |
|---|---|
| Command injection via descriptions, serials, profile names | SafeToken validators reject (not escape) unsafe input; `cmd` template accepts only tokens; one SafeCommand is always one line (§1, D32). Tested, including mutation checks |
| Destructive prompts confirmed by accident | Confirmations refused unless the plan step opts in |
| Raw CLI misuse | `olt:cli` permission (FR-DRV-014), per-role allowlist of read-only commands, per-tenant setting (off by default), every command audited with output excerpt |
| Secret leakage | Credentials decrypted only in the transport factory; `secret()` errors never include the value; `redact()` before persisting commands; recorder anonymises |
| Man-in-the-middle on SSH | Host-key pinning (TOFU then strict, key change raises an alarm and blocks writes); legacy algorithms opt-in per OLT |
| Malicious third-party driver | Admin-only install, integrity pinning, no runtime download, data-only profiles for the long tail (§4.2) |
| Spoofed traps | Source-address mapping to known OLTs, SNMPv3 where available, confirmation polls before state changes |

---

## 14. Performance budgets

| Item | Budget | Basis |
|---|---|---|
| Optical poll, 2,000-ONU OLT via SNMP | ≤ 20 s per cycle | GETBULK, max-repetitions 25–50, ~2,000 × 6 values |
| Fleet optical poll (100k ONUs, 500 OLTs) | ≤ 5 min cycle with 32 concurrent OLTs per poller | 500 OLTs × ≤ 20 s ÷ 32 ≈ 5.2 min; add a second poller or remote collector beyond this |
| Status detection latency | ≤ 5 s with traps; ≤ 60 s polling only | §10 |
| Single ONU provision (Huawei, 3 steps) | ≤ 10 s p95 including verify | ~1 s per CLI command plus mode changes |
| Bulk provision | Serial per OLT (lock), parallel across OLTs | §7.3 |
| CLI engine overhead | 20 ms settle per command | §9; configurable per dialect |
| Memory per open CLI session | < 1 MiB typical, hard cap 4 MiB output | §9 |

Ingest-side numbers (100k optical rows in 0.36 s) were measured in Phase 3.

---

## 15. Versioning and support matrix

- Drivers follow semver. A **patch** may fix parsers and add fixtures; a **minor** may add families or capabilities; a **major** may drop a family or change settings incompatibly.
- `inv.olt.driver_version` records the version that last managed each OLT. After an upgrade, the registry re-resolves capabilities and logs differences in the OLT's activity feed.
- An OLT can be pinned to a driver version (`driver_mode = pinned`) during a cautious rollout.

---

## 16. Verification

Implementation in `packages/driver-sdk/`:

| Check | Result |
|---|---|
| `node --test "test/**/*.test.ts"` (Node 22, type stripping, no build step) | **36 tests, 36 pass** |
| `tsc -p tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`) | **0 errors** |
| Mutation checks: prompt settle disabled, compensation order reversed, `cmd` accepting strings, auto-confirm | **Each caught by at least one failing test** |

Test coverage by file:

| Test file | What it proves |
|---|---|
| `tokens.test.ts` (6) | Ranges and canonical integers; GPON/hex/EPON serials; description/ident refuse `"`, `;`, `\|`, `?`, newline, tab, non-ASCII; secrets never echoed; `cmd` rejects non-tokens and line breaks; redaction |
| `executor.test.ts` (12) | Ordered apply; reverse compensation including the failed step; drift on compensation failure and missing compensation; dry run touches nothing; verify mismatch → rollback; offline warning vs `allow_offline`; crash resume for idempotent and in-doubt steps; refusing changed plans; per-OLT serialisation with cross-OLT parallelism; cancellable lock waits; duplicate step IDs |
| `cli-session.test.ts` (12) | ANSI/backspace/CR cleaning; echo removal; login and mode transitions; pager + auto-answer + ANSI prompt over 23 rows; error detection; refused vs consented confirmations; timeout recovery with Ctrl-C; concurrent callers serialised; output cap; closed channel; ZTE generic-prompt mode tracking; prompt-like lines at chunk sizes 1, 3, 7 and 64 |
| `huawei-plan.test.ts` (5) | Plan shape, allocations and `expect`; injection via description rejected before planning; end-to-end provision over the simulated CLI with verify; device rejection mid-plan rolled back on the device in reverse order; unsupported features fail clearly |
| `manifest.test.ts` (1) | All 16 brief methods mapped to real capabilities |

What this does **not** yet prove: behaviour on real hardware. The command forms are illustrative until fixtures are recorded (§11). That work belongs to Phase 8, starting with the Huawei driver.

---

## 17. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D30 | Capability-based driver SDK: manifest + optional facets; the brief's 16 methods are mapped onto it (§1.1) | Flat 16-method interface | Unsupported features are visible up front; streaming telemetry; UI and API gate on capabilities |
| D31 | Drivers return serialisable Plans with compensations; the core's PlanExecutor applies them with one writer per OLT, per-step persistence, reverse compensation, read-back verify and crash resume (§7) | Drivers run commands directly | Dry run, rollback, audit and resume are the same for every vendor; drivers stay small and testable |
| D32 | All device input passes typed SafeToken validators; commands are built only with the `cmd` template; raw CLI is permission-gated and audited (§13) | Escaping strings | Rejecting is safer than escaping across dozens of CLI parsers; injection becomes a compile/runtime error |
| D33 | SNMP bulk walks for telemetry, traps for fast state changes, CLI for configuration; drivers decode vendor indexes, the core does rates/thresholds (§10) | CLI polling | Only SNMP meets the 100k-ONU budget; one place for counter maths |
| D34 | Declarative driver profiles (data-only, same engine, same validators, same conformance suite) for long-tail and white-label OLTs (§12.4) | Code drivers only | Adds vendors without code releases; the practical route to "universal" |
| D35 | Certification by recorded fixtures + simulator + conformance suite; families labelled certified / community / experimental; support matrix generated from code (§11) | Manual testing on lab devices | Repeatable, contributor-friendly, no hardware lab needed for every change |
| D36 | Drivers run in-process in worker/poller roles; first-party bundled; third-party installed by admins with integrity pinning; no runtime code download; out-of-process host deferred (§4.2) | Sandboxed out-of-process drivers now | Works on cPanel single-process; the plan split keeps the out-of-process option open |
