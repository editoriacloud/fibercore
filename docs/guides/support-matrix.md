# FiberCore OSS — Support matrix

Generated from the driver manifests and the recordings in [`packages/drivers/recordings/`](../../packages/drivers/recordings/) by `npm run support-matrix`; a test fails when this file is out of date. How levels are earned: [FC-P10-015](../phase-10/15-field-recordings.md).

| Level | Meaning |
|---|---|
| `certified` | Every read operation replays correctly from recordings of at least two real devices or firmware versions |
| `community` | Contributed or standard-based; checked by its own tests |
| `experimental` | Built from vendor documentation; not yet recorded from a real device. Use **Test** on the OLT page and report what it shows |

| Driver | Family | Models | PON | Level | Real devices recorded | Firmware recorded | Inventory | Discovery | ONU status | Optical | Traffic | OLT health | Provision | Backup |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Huawei (`@fibercore/driver-huawei` 0.5.0) | Huawei MA5800 series | `^MA58\d\d` | gpon, xgpon, xgspon | `experimental` | 0 | — | yes | yes | yes | yes | — | partial | partial | yes |
| Huawei (`@fibercore/driver-huawei` 0.5.0) | Huawei MA5600T/MA5608T/MA5683T | `^MA56\d\d` | gpon | `experimental` | 0 | — | yes | yes | yes | yes | — | partial | partial | yes |
| ZTE (`@fibercore/driver-zte` 0.1.0) | ZTE ZXA10 C300/C320 | `^C3[02]0` | gpon | `experimental` | 0 | — | yes | yes | yes | partial | — | partial | partial | yes |
| ZTE (`@fibercore/driver-zte` 0.1.0) | ZTE ZXA10 C600/C650/C620 | `^C6\d0` | gpon, xgspon | `experimental` | 0 | — | yes | yes | yes | partial | — | partial | partial | yes |
| Generic (`@fibercore/driver-generic-snmp` 0.5.0) | Any SNMP device (identity and uptime only) | `.*` | — | `community` | 0 | — | — | — | — | — | — | partial | — | — |

## Recordings

| File | Source | Driver | Model | Firmware | Operations |
|---|---|---|---|---|---|
| [`huawei/simulator-ma5800-x7.json`](../../packages/drivers/recordings/huawei/simulator-ma5800-x7.json) | simulator (FiberCore Huawei simulator) | `@fibercore/driver-huawei` 0.5.0 | MA5800-X7 | MA5800V100R019C10 | 15/15 |
| [`zte/simulator-c320.json`](../../packages/drivers/recordings/zte/simulator-c320.json) | simulator (FiberCore ZTE simulator) | `@fibercore/driver-zte` 0.1.0 | C320 | V2.1.0 | 15/15 |

Simulator recordings (2) test the recording pipeline and the replay; they never count towards a level.
