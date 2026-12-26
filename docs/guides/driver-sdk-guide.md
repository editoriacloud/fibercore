# FiberCore OSS — Driver SDK Guide

| Field | Value |
|---|---|
| Document | FC-GUIDE-DRV |
| Applies to | Driver SDK **1.2.0** (`SDK_VERSION`), FiberCore 0.9.0-dev |
| Audience | Developers adding support for an OLT vendor or model |
| Design background | [FC-P5-001 Driver design](../phase-5/01-driver-design.md), [FC-P8-005 Driver runtime](../phase-8/05-drivers.md) |
| Code | [`packages/driver-sdk/src/`](../../packages/driver-sdk/src/) (contract and machinery), [`packages/drivers/src/`](../../packages/drivers/src/) (bundled drivers) |

A driver is the **only** vendor-specific code in FiberCore. The API, jobs, alarms, webhooks and UI talk to every OLT through the contract described here. Getting a new OLT family supported means writing one driver, and everything else (provisioning UI, dry-run preview, rollback, audit, telemetry charts, alarms) works for it.

---

## 1. The five rules

1. **Declare capabilities; implement facets.** A driver says what each device family can do (`onu.provision`, `onu.optical.read`, `config.backup`, …) and implements the matching facet. Unsupported facets are simply absent; the UI greys out the action with the reason. Never throw "not implemented".
2. **Plan, do not execute.** For changes, a driver returns a **Plan**: ordered steps, each with a compensation. The core's `PlanExecutor` runs it (one writer per OLT, each step persisted, verify by read-back, rollback on failure, safe resume after a crash). You get dry-run preview, audit and rollback for free.
3. **No string concatenation reaches a device.** Values go through validators that return a `SafeToken`; the `cmd` template accepts nothing else.
4. **SNMP for telemetry, CLI for configuration** where the device allows it. Reads stream (async iterators) so a 2,000-ONU OLT does not load into memory at once.
5. **No I/O outside the transports given to you.** The core opens SSH/Telnet/SNMP with the stored credentials and hands the driver channels. A driver never sees passwords and never opens sockets.

## 2. Anatomy

```ts
import type { Driver } from '../../driver-sdk/src/index.ts';

export const acmeDriver: Driver = {
  manifest,              // static, JSON-serialisable description
  cli_dialect,           // how the CLI prompts, pagers and errors look (if it has a CLI)
  detect(facts) { … },   // pure: sysObjectID / sysDescr / banner → family + confidence
  async open(ctx) { … }, // returns a DeviceSession with the facets this device supports
};
```

| Piece | Type (in `types.ts`) | Notes |
|---|---|---|
| `manifest` | `DriverManifest` | `id` (e.g. `@fibercore/driver-acme`, stored on the OLT), `vendor`, `version`, `sdk` (caret range, e.g. `^1.2.0`), `families`, `transports`, `detection`, optional `settings_schema` and `resource_pools` |
| family | `DeviceFamily` | `key` (`acme.x1`), `display_name`, `model_patterns`, `technologies` (`gpon`, `xgspon`, `epon` …), `capabilities`, `certification` (`certified` / `community` / `experimental`) |
| capability | `CapabilityState` | `{ support: 'full' \| 'partial' \| 'none', note?, limits? }` for each key in `CAPABILITY_KEYS` |
| `cli_dialect` | `CliDialect` | prompts per mode, pagers, auto-answers, confirmations, error patterns, `transition(from, to)`, `setup` commands |
| `detect` | `(DetectInput) => DetectResult \| null` | Confidence 0–1. The registry takes the highest; ties go to the more certified family |
| `open` | `(SessionContext) => Promise<DeviceSession>` | `ctx.transports.cli` / `.snmp`, `ctx.settings` (validated against `settings_schema`), `ctx.log`, `ctx.signal` |

Capability keys: `detect`, `inventory.read`, `profiles.read`, `profiles.write`, `vlans.read`, `onu.discover`, `onu.provision`, `onu.delete`, `onu.enable`, `onu.disable`, `onu.reboot`, `onu.factory_reset`, `onu.move`, `onu.import`, `onu.status.read`, `onu.optical.read`, `onu.traffic.read`, `onu.uni.read`, `olt.health.read`, `pon.stats.read`, `uplink.stats.read`, `config.backup`, `config.restore`, `events.trap`, `events.syslog`, `firmware.olt`, `firmware.onu`, `cli.raw`.

### 2.1 Facets of a `DeviceSession`

| Facet | Methods | Capability |
|---|---|---|
| `identity` (required) | `{ family_key, model, firmware, serial? }` | `detect` |
| `inventory` | `readCards()`, `readPonPorts()`, `readOnus(pon?)`; optional `readChassis()`, `readProfiles()`, `readVlans()`, `readUsedResources()` | `inventory.read`, `profiles.read`, `vlans.read`, `onu.import` |
| `discovery` | `discover(pon?)` → unprovisioned ONUs | `onu.discover` |
| `lifecycle` | `planProvision(intent, ctx)`, `planDelete(target, ctx)`, `planAction(target, action, ctx)`, `readOnuConfig(target)` | `onu.provision`, `onu.delete`, `onu.enable`/`disable`/`reboot`/`factory_reset` |
| `telemetry` | `readOnuStatus(pon?)`, `readOptical(pon?)`, `readTraffic(pon?)` (async iterables), `readOltHealth()` | `onu.status.read`, `onu.optical.read`, `onu.traffic.read`, `olt.health.read` |
| `config` | `backup()`; optional `planRestore(backup, ctx)` | `config.backup`, `config.restore` |
| `events` | `decodeTrap(varbinds)`, `decodeSyslog(line)` → `DeviceEvent` | `events.trap`, `events.syslog` |
| `cli` | `run(command, options)` — only reachable with `olt:cli`, always audited | `cli.raw` |

`session.capabilities` may refine the family's static declaration after looking at the device (for example, a firmware without `ont reset`).

## 3. Safe commands

```ts
import { cmd, int, vlan, serial, ident, description, secret, oneOf } from '../../driver-sdk/src/index.ts';

const port = int(target.pon.port, 0, 15, 'port');
const sn   = serial(intent.target.serial);           // vendor-prefix + hex, upper-cased
const lp   = ident(intent.service.line_profile!, 'line_profile');
const c    = cmd`ont add ${port} ${onuId} sn-auth ${sn} omci ont-lineprofile-name ${lp}`;
```

| Validator | Accepts |
|---|---|
| `int(v, min, max, what)` | integers in range |
| `vlan(v)` | 1–4094 |
| `serial(v)` | ONU serial numbers |
| `ident(v, what, maxLen)` | profile and object names (no spaces, quotes or control characters) |
| `description(v, maxLen)` | free text safe for a device description |
| `secret(v, what, maxLen)` | passwords; use `redact(command, [token])` when logging |
| `oneOf(v, allowed)` | keywords from a fixed list |

Interpolating a plain string into `cmd` throws, and so does a line break or control character. A `SafeCommand` cannot be built any other way.

## 4. Planning changes

A `Plan` has a `kind` (`onu.provision`, `onu.delete`, `onu.reboot` …), `olt_id`, `steps`, `allocations` and an optional `expect` (what `readOnuConfig` must show afterwards). Each `PlanStep`:

```ts
{
  id: 'ont.add',                                   // stable: used to resume after a crash
  description: 'Register ONU HWTC12345678 as 0/1/3:7',
  action:       { type: 'cli', mode: huaweiMode.gpon(0, 1), commands: [cmd`ont add …`] },
  compensation: { type: 'cli', mode: huaweiMode.gpon(0, 1), commands: [cmd`ont delete ${port} ${onuId}`] },
  idempotent: false,                               // the executor reads state before re-running it
}
```

Rules:

- Allocate pool values (ONU ids, service-port indexes, gemports) with `ctx.allocate(kind, scopeKey, preferred?)`, never by guessing. Declare the pools in `manifest.resource_pools`. Report values already used on the device through `inventory.readUsedResources()` so allocation never collides with configuration made outside FiberCore. Report ONU ids per PON (`kind: 'onu_id'`, `scope_key: 'frame/slot/port'`) as well as service-port indexes: before provisioning, the core reads the ONU at the reserved index and, if the device has a different, unmanaged ONU there, moves to a free index with a warning, or refuses with `resource_exhausted` when the operator chose that index (D153).
- Every step that changes the device has a compensation that undoes it.
- Throw `DriverError` with a precise code: `invalid_parameter`, `unsupported`, `resource_exhausted`, `command_rejected`, `verify_failed`, `device_unreachable`, `auth_failed`, `timeout`, `device_busy`, `parse_error`. The core maps them to API problems and decides about retries (`retryable`).
- Planning must not change the device. Reading is allowed but should be avoided: `ctx.known` holds profiles and used ONU ids the core already knows.

The reference planner [`reference-huawei.ts`](../../packages/driver-sdk/src/reference-huawei.ts) and the full Huawei driver [`packages/drivers/src/huawei/`](../../packages/drivers/src/huawei/) are the models to copy.

## 5. The CLI dialect

The core runs the CLI engine (`CliEngine`) with your dialect: it logs in, runs `setup` commands (disable paging), moves between modes with `transition(from, to)`, answers pagers and harmless prompts, refuses confirmations unless the step says `confirm: 'yes'`, strips echo and ANSI codes, and turns error patterns into `command_rejected`. `huaweiDialect` and `zteDialect` in [`dialects.ts`](../../packages/driver-sdk/src/dialects.ts) are complete examples.

## 6. Walk-through: adding a vendor

1. **Collect fixtures** from a real device (or the vendor manual): login banner, prompts in each mode, the output of every read command you parse, error messages. Once the driver reads anything, record a real device with `driver-record` (§9): it anonymises the output for you. Keep hand-made fixtures next to the tests (the Huawei tests in `packages/drivers/test/huawei.test.ts` run against the Huawei simulator, which answers in the format of the MA5800 CLI). Never commit customer data or real passwords.
2. **Create** `packages/drivers/src/<vendor>/` with `driver.ts` (manifest, detect, open), `parse.ts` (pure functions from text to typed records) and, ideally, `simulator.ts` (a `ScriptedDevice` script answering like the device).
3. **Start read-only:** `identity`, `inventory`, `discovery`, `telemetry`. Declare only those capabilities. Operators can already add the OLT, import its ONUs, see them on the dashboard and get alarms.
4. **Write parser tests** against the fixtures, and session tests against the simulator:
   ```ts
   const dev = new ScriptedDevice({ mode: 'user', prompt: (m) => …, handle: (line, mode) => ({ output: FIXTURE[line] ?? '% Unknown command' }) });
   ```
5. **Add lifecycle** (provision, delete, actions) as plans with compensations, and `readOnuConfig` for verification. Test the generated command text and run the plan through `PlanExecutor` with `MemoryExecutionStore` and a failing step to check the rollback.
6. **Register** the driver: add it to `BUNDLED_DRIVERS` in [`packages/drivers/src/index.ts`](../../packages/drivers/src/index.ts). The registry refuses a driver whose `sdk` range does not match `SDK_VERSION`, and the server logs why.
7. **Certification:** start at `experimental`. A family may be marked `certified` only with recordings from two real devices or firmware versions in `packages/drivers/recordings/`; a test enforces it (§9, FC-P10-015 §6).
8. Run `npm test` at the root and `npm run verify`, then try it in the UI against your simulator: `node server/dist/server.js simulate-olt` shows how the Huawei one is wired.

## 7. Bundled drivers

| Driver | Families | Transports | Notes |
|---|---|---|---|
| `@fibercore/driver-huawei` | Huawei SmartAX MA5600T/MA5608T/MA5683T, MA5800 series (GPON, XG-PON/XGS-PON) | SSH, Telnet, SNMP | Inventory (chassis, boards, ports, SFPs, profiles), discovery, ONU import, provisioning (SN authentication, tagged flows) with rollback, delete, enable/disable/reboot, ONU status and optical telemetry, config backup. Certification `experimental` until certified on more hardware. A simulator for tests and training. Not yet: factory reset, traffic counters, OLT CPU/memory |
| `@fibercore/driver-zte` | ZTE ZXA10 C300/C320 (`gpon-olt_…` names) and C600/C650/C620 (`gpon_olt-…` names) | SSH, Telnet | Inventory (cards, PON ports), discovery, ONU import, provisioning (SN authentication with an ONU type; T-CONT, GEM port, service port with VLAN translation, ONU services and UNI VLANs) with rollback, delete, enable/disable/reboot, ONU status and optical readings, config backup. Setting `default_onu_type`. Certification `experimental` until checked on real devices. A simulator (`simulate-olt --vendor zte`). Not yet: password/LOID authentication, factory reset, EPON and XGS-PON provisioning |
| `@fibercore/driver-generic-snmp` | Any SNMP device | SNMP | Identity and uptime only, so any OLT can be added and watched before its vendor driver exists. Never writes |

The ZTE driver ([`packages/drivers/src/zte/`](../../packages/drivers/src/zte/)) is the best example to copy for a new vendor. It keeps parsers pure in `parse.ts`, the lifecycle plans in `plan.ts` and wiring in `driver.ts`. It also shows how a vendor-specific need (the ONU type) is met without changing the core: the model catalogue's `vendor_type_profiles` and a driver setting (D156).

**Driver settings.** Declare per-OLT options in `manifest.settings_schema` (JSON Schema). FiberCore validates `driver_settings` against it when an OLT is created or changed (errors at `/driver_settings/...`). `GET /drivers` publishes the schema, and the OLT page builds its **Driver settings** form from it, so a new setting needs no UI code (D159).

## 8. Compatibility promise

SDK minor versions only add optional facets, methods and capabilities. Removing or changing a signature is a major version, announced at least one minor release before. Build against a caret range (`^1.2.0`).

## 9. Recording a real OLT and certifying a family

Anyone with access to an OLT can help a driver become `certified`, without changing anything on the device (FC-P10-015).

1. **Record** from any host that reaches the OLT's management address. FiberCore need not be installed against it; the release's `server.js` and Node.js are enough:
   ```sh
   FC_RECORD_PASSWORD='…' node server.js driver-record --host 10.20.0.5 --user noc-read
   # SNMP too:   FC_RECORD_SNMP_COMMUNITY='…' … --snmp-port 161
   # Telnet:     … --telnet [--telnet-port 23]
   # Old SSH:    … --ssh-legacy
   ```
   It sends only `display`/`show` commands (plus the mode changes needed to reach them) and SNMP reads, and runs every read operation of the detected driver. It prints what worked and what failed, and writes `recording-<driver>-<model>-<firmware>.json`. An account with read-only rights on the OLT is enough, and best.
2. **Read the file.** Serials, descriptions, ONU names, host names, addresses and secrets are replaced with stand-ins of the same shape. Free text the tool cannot recognise is kept.
3. **Share it**, for example in an issue or a pull request that adds it under `packages/drivers/recordings/<vendor>/`. A failing operation is the most useful case: its answer is in the file.
4. **Fix the driver** against it: `node server.js driver-replay FILE` (or `node server/src/main.ts driver-replay FILE` from a clone) replays it into the current driver and shows each difference. After a deliberate fix, `--update` stores the new results.
5. **Certify:** with recordings of two real devices or firmware versions replaying cleanly, set the family's `certification` to `certified` and run `npm run support-matrix`. `npm test` checks both.

The [support matrix](support-matrix.md) shows each family's level and the devices recorded so far.
