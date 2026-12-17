# FiberCore OSS — Phase 10 step 4: whole-system verification and hardening

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-004 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Approved 2026-12-17** (D153–D154) |
| Date      | 2026-12-17 |
| Inputs    | The code at FC-P10-003, every test suite, the browser checks, `verify.sh` |
| Artifacts | [PROGRESS.md](../../PROGRESS.md), fixes listed in §2, guide updates listed in §4 |

---

## 1. Why this step

Before more features, every part of the system was run together the way an operator uses it: all package tests, type checks of every package, the API document lint, the release verification against the built artefact, and **every browser flow in one run** (authorize, changes, add-OLT wizard, administration, webhooks, field, physical plant) against a running server and two simulated OLTs.

Earlier steps ran the browser flows one group at a time, so the combined run found four problems that the separate runs hid. Each was fixed at its cause, with a test that fails without the fix.

## 2. What the combined run found, and the fixes

| # | Symptom | Cause | Fix | Test |
|---|---|---|---|---|
| 1 | After the simulator restarted, every device action on that OLT failed with `host_key_mismatch` | The simulator made a new SSH host key on every start, so it looked like a different device to FiberCore's pinned key (D80). FiberCore behaved correctly. | The simulator keeps its key per port in `<data dir>/simulator/` (mode 0600). `--new-host-key` replaces it on purpose (D154) | `drivers.test.ts`: key kept across restarts, replaced on request, private file |
| 2 | Authorizing an ONU was rolled back: the OLT refused `ont add 3 2` | An ONU configured on the OLT outside FiberCore held id 2 on that PON. The Huawei driver reported only service-port indexes as used on the device, not ONU ids, so the allocator offered an id the device already used. | The driver reports ONU ids per PON. Before planning, the provisioning job reads the device at the reserved index; if a different, unmanaged ONU is there, it moves to a free index and says so, or refuses when the operator chose that index (D153) | `provisioning.test.ts`: index skipped with a warning; an explicit index refused with `resource_exhausted`; the foreign ONU untouched |
| 3 | A drawer's **Save** sometimes did nothing (add user, new webhook) | The drawer moves focus to its first field 30 ms after opening. If the user (or the test) was already typing in a later field, focus jumped back mid-typing: the URL went into the Name field, and the browser's own form check then blocked Save. Two runs out of 15 reproduced it. | The drawer moves focus in only when focus is not already inside it | Browser check "drawer: typing straight into a later field keeps focus there": it failed 5 times out of 5 before the fix and passes after it. The original reproduction passed 25 times out of 25 after the fix. |
| 4 | Network page checks failed after a wizard run | The wizard check left its test OLT behind, and the network page opened on it | The wizard check deletes its OLT and imported ONUs through the API | Full run with every flag |

Also fixed along the way:

- **Type checks covered three of five packages.** `packages/driver-sdk` and `packages/drivers` lacked their TypeScript dev dependencies, and the root install skipped them. They now install with `npm install` at the root, and `npm run typecheck` checks all five packages.
- **Browser check failures now carry evidence.** A failed check reports what the page showed (alerts, form errors), recent console errors, and the API requests of that step that failed or never finished, and saves a screenshot with `--shots`. This is how cause 3 was found.

## 3. Decisions for approval

| ID | Decision | Alternative | Why |
|---|---|---|---|
| D153 | Before planning a provisioning job, the core checks the reserved ONU index on the device. If a different ONU that FiberCore does not manage is there: an index chosen by the system moves to the next free one, with a warning on the job (`succeeded_with_warnings`) and the allocation updated; an index the operator chose is refused with `resource_exhausted` and a message that says how to resolve it. Drivers report used ONU ids per PON through `readUsedResources()`. | Let the device reject the command and roll back | A real network always has ONUs configured outside the management system (before migration, by hand during an outage). Rolling back costs a job and tells the operator nothing useful. An index the operator chose is never silently changed. |
| D154 | The OLT simulator keeps a persistent SSH host key per port (`<data dir>/simulator/ssh_host_rsa_<port>.pem`, 0600; `--key-dir`, `--new-host-key`) | A fresh key per start, with tests clearing the pinned key | A simulator stands in for a device, and a real device keeps its key. A changing key teaches operators to clear pins, the habit D80 is there to stop. |

## 4. Documentation updated

- [Operations manual](../guides/operations-manual.md): `simulate-olt --key-dir`, `--new-host-key`.
- [Testing guide](../guides/testing-guide.md): simulator keys, `npm run typecheck`, failure evidence in the browser checks, current results.
- [Developer guide](../guides/developer-guide.md): `npm run typecheck`.
- [Driver SDK guide](../guides/driver-sdk-guide.md): report ONU ids in `readUsedResources()`; what the core does with them (D153).
- [PROGRESS.md](../../PROGRESS.md): where the project stands, with the verification figures below.

## 5. Verification

| Check | Result |
|---|---|
| `npm test` (all packages, with the test database) | Server 160/160, driver SDK 37/37, drivers 10/10, SDK 6/6, web 35/35 |
| `npm run typecheck` | Clean in server, web, SDK, driver SDK, drivers |
| API document lint (Redocly) | Valid (1 rule explicitly ignored, as before) |
| Browser checks, every flag (`--authorize --changes --wizard --admin --hook --field --plant`), three layouts | **157/157, twice in a row** |
| `verify.sh` against the built artefact | ALL CHECKS PASSED: 14/14 end-to-end. Artefact 16 MB, 82 packages, 0 native add-ons. 212 operations served, 145 paths. Idle RSS 117 MiB. Scheduler failover in 335 ms. |
| Container image stage of `verify.sh` | **Not run here** (no Docker in this environment): run `npm run verify` on a machine with Docker to cover it |

## 6. What is next

These are unchanged from FC-P10-003 and are recorded in [PROGRESS.md](../../PROGRESS.md#5-what-is-next): a ZTE driver (goal G1) and load testing at the G6 size come first.
