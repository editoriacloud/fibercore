# FiberCore OSS — Phase 10 step 5: the ZTE ZXA10 driver

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-005 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Approved 2026-12-17** (D155–D159) |
| Date      | 2026-12-17 |
| Inputs    | Driver SDK 1.2 (FC-P5-001, D64–D69), the Huawei reference driver, SRS goal G1 (vendor neutrality) |
| Artifacts | `packages/drivers/src/zte/`, `packages/drivers/src/serial.ts`, the ZTE simulator, `server/test/zte.test.ts`, the driver settings drawer, the e2e `--zte` flow |

---

## 1. Why this step

Goal G1 says FiberCore manages OLTs of any vendor through one API. With only the Huawei driver, that was true of the design and not yet shown in the code. ZTE is the second-largest GPON vendor in the markets FiberCore targets. Its CLI differs from Huawei's in exactly the ways that test a vendor-neutral core:

- interface names instead of frame/slot/port numbers;
- ONU ids from 1;
- a mandatory ONU *type* on registration;
- T-CONT profiles instead of line and service profiles;
- a separate OMCI management mode.

Building it found one gap in the core: the provisioning engine did not pass the ONU's model to the driver (§3, D156). Everything else worked unchanged through the SDK. That is the evidence that the abstraction holds.

## 2. What was built

| Part | What it does |
|---|---|
| `packages/drivers/src/zte/parse.ts` | Pure parsers for `show version`, `show card`, `show gpon onu state`, `show gpon onu baseinfo`, `show pon onu uncfg`, `show gpon onu detail-info` (the last cause in the history is the down cause), `show running-config interface gpon-onu_…` (T-CONT, description, service ports become flows), `show gpon profile tcont`, `show onu-type gpon`, `show pon power onu-rx/olt-rx` |
| `packages/drivers/src/zte/plan.ts` | The lifecycle facet. Provision is three steps, each with its compensation and expected state: register the ONU in the PON interface (`onu N type T sn S`), configure T-CONT, GEM ports and service ports in the ONU interface, then ONU services and UNI VLANs in `pon-onu-mng`. Also delete (`no onu N`), enable/disable (`no shutdown`/`shutdown`) and reboot. Factory reset is reported as unsupported. |
| `packages/drivers/src/zte/driver.ts` | Manifest (families C300/C320 and C600/C650/C620, both `experimental`), detection by the ZTE enterprise OID `1.3.6.1.4.1.3902` or the ZXA10/ZXAN banner, inventory, discovery, status, optical readings, profiles (T-CONT profiles and ONU types), configuration backup (the `! Time:` line is ignored, so an unchanged OLT gives an unchanged backup), used ONU ids per PON (D153) |
| `packages/drivers/src/serial.ts` | `vendorSerial`/`hexSerial`, moved out of the Huawei parser so both drivers share them |
| ZTE simulator | A C320 with six cards (one offline), three ONUs (one in LOS), one unconfigured ONU, T-CONT profiles and ONU types; `ZXAN#` prompts, the `--More--` pager, `%Code` errors. A deleted ONU that is still connected returns to the unconfigured list, as on a real OLT. |
| Driver settings | Validated against the driver's `settings_schema` on OLT create and update; `GET /drivers` returns the schema; the OLT page has a **Driver settings** drawer generated from it (D159) |

![Authorizing a ZTE ONU: the three steps with the commands each sent](screens/zte-authorized.png)

![The driver settings drawer refusing an invalid ONU type](screens/zte-driver-settings.png)

The driver's capability table is honest:

- **Partial:** optical readings (ONU Rx and OLT Rx only), health (uptime only), provisioning (SN authentication and tagged flows).
- **Not yet:** password/LOID authentication, ONU factory reset and per-port telemetry counters. Operators see these limits on the OLT page under "What this OLT's driver can do".

## 3. Decisions for approval

| ID | Decision | Alternative | Why |
|---|---|---|---|
| D155 | One ZTE driver for C300/C320 and C600 series, with the family choosing the interface naming (`gpon-olt_1/1/1` and `gpon-onu_1/1/1:1` on C300, `gpon_olt-1/1/1` and `gpon_onu-1/1/1:1` on C600). Locations use the device's own numbering (rack/shelf/slot/port, ONU ids from 1). Both families are `experimental` until checked against output captured from real devices; the formats implemented are the documented ones, kept in pure parsers so a fixture from a real device is a one-file test. | A driver per family; or translating to 0-based numbering like Huawei | The two families share commands and differ in names, so one driver with a naming table avoids duplicated code. Operators read and type the device's numbering; translating it would make every log line and CLI comparison wrong by one. |
| D156 | The ONU type a ZTE OLT needs comes first from the ONU model's `vendor_type_profiles.zte.onu_type`, then from the OLT's `default_onu_type` driver setting. With neither, the job is refused with `invalid_parameter` and a message that says how to fix it. The provisioning engine now matches the model from the discovered equipment id when authorizing from discovery, and passes `onu_type` in the vendor-neutral `ProvisionIntent`. | Guess a type; or a type field on every template | A wrong type makes the OLT apply the wrong port layout. The model catalogue already knows the type for each ZTE ONU (F601, F612, F660, F670L), and the OLT setting covers ONUs not in the catalogue. Templates stay vendor-neutral. |
| D157 | On ZTE, a service template's line profile names the T-CONT (bandwidth) profile. The service profile is not used: the ONU's ports come from its type. | Separate ZTE-only template fields | Templates stay one shape for every vendor. The line profile is the bandwidth contract on both vendors, so the meaning carries over. The profile picker lists the OLT's T-CONT profiles as line profiles. |
| D158 | The simulator server is vendor-neutral (`serve()` takes a device and its prompts); `fibercore simulate-olt --vendor huawei\|zte` starts either. | A second copy of the SSH/Telnet server for ZTE | No duplicated code. Every future driver gets SSH and Telnet simulation, host key persistence (D154) and chaos mode for free. |
| D159 | A driver's settings are validated against its `settings_schema` (JSON Schema, ajv) when an OLT is created or its settings or driver change; errors carry JSON-pointer paths under `/driver_settings`. `GET /drivers` returns the schema, and the web UI builds the driver settings form from it. | Free-form settings checked only when a job runs | A wrong setting is reported where it is typed, not as a failed job later. Generating the form from the schema means a new driver's settings appear in the UI without UI code. |

Also in this step:

- **The template hint pointed nowhere.** On the unconfigured ONUs page, the hint "no template" now links to **Service templates**.
- **Browser check `--zte host:port`.** It adds a ZTE OLT through the wizard and checks that the driver is detected. It checks that the settings drawer refuses an invalid ONU type and saves a valid one, creates a T-CONT template, and runs discovery. It then authorizes the unconfigured ZTE ONU, checking the preview's `onu N type ZTE-F660 sn …` line, and removes the OLT.
- **The simulator's ready line** reads `simulated OLT ready (ZTE C320): …`; the start of the line is unchanged for scripts that wait for it.

## 4. Verification

| Check | Result |
|---|---|
| `packages/drivers` (Huawei 10, ZTE 11) | 21/21 |
| `packages/driver-sdk`, `packages/sdk`, `apps/web` | 37/37, 6/6, 35/35 |
| Server suite, including `zte.test.ts`: detection over SSH and Telnet, sync of 3 ONUs and 24 PON ports, profiles, authorize from discovery, suspend, resume, reboot, delete, the ONU type rules, settings validation, status, optical, backup and change detection | 165/165 |
| `npm run typecheck` (five packages), OpenAPI lint | clean, valid |
| `verify.sh` against the built artefact | 14/14 end-to-end checks; Docker part skipped (no Docker here) |
| Every browser flow in one run, with two Huawei simulators and one ZTE simulator | 162/162 |

## 5. What this does not claim

The ZTE command formats come from ZTE's documentation and common field usage, not from captures of a device in this project. Until a real C320 or C600 has been run against the driver (and its outputs added as fixtures), the families stay `experimental`, and the OLT page says so. FC-P10-015 adds `driver-record`, which makes that recording read-only and anonymised, and the rule that turns two such recordings into `certified`. EPON and XGS-PON ONUs on ZTE are not provisioned yet.
