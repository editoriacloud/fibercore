# FiberCore OSS — Phase 8, Module 7: Telemetry and Faults

| Field     | Value |
|-----------|-------|
| Document  | FC-P8-007 |
| Phase     | 8 — Backend modules (module 7 of 8, FC-P7-001 §15) |
| Status    | **Proposed** (D93–D100), for approval |
| Date      | 2026-12-16 |
| Inputs    | SRS FR-TEL-001…008, FR-FLT-001…010, Appendix A (event catalogue); DB design (`tel.*`, `flt.*`); API design FC-P4-001 (Telemetry, Alarms & incidents, `/thresholds`, `/maintenance-windows`); driver design FC-P5-001 (TelemetryFacet); D51–D92 |
| Code      | [`server/src/modules/telemetry/`](../../server/src/modules/telemetry/) (`poller.ts`, `routes.ts`), [`server/src/modules/faults/`](../../server/src/modules/faults/) (`engine.ts`, `routes.ts`, `traps.ts`); Huawei telemetry in [`packages/drivers/src/huawei/`](../../packages/drivers/src/huawei/); migration [`260_telemetry_faults.sql`](../../server/migrations/260_telemetry_faults.sql); tests [`server/test/telemetry.test.ts`](../../server/test/telemetry.test.ts) |
| Next      | Module 8 — Realtime, webhooks, search, ODN, reports, collector, backup CLI |

---

## 1. Summary

FiberCore now watches the network. Every OLT is polled on a schedule for ONU state and optical levels. State changes update the inventory, raise or clear alarms, and many ONUs failing together on one PON become a single incident with a probable cause. Optical levels are stored as time series and checked against thresholds. An OLT that stops answering raises a critical alarm and an OLT-outage incident. SNMP traps from an OLT trigger an immediate poll.

| Capability | How |
|---|---|
| Status polling (FR-TEL-001) | Job `olt.poll_status` per OLT, every 120 s by default (`driver_settings.status_interval_s`, minimum 30 s). The driver's `readOnuStatus` gives each ONU's state and down cause; `setOnuOperState` records changes and history |
| Optical polling (FR-TEL-002) | Job `olt.poll_optical` every 15 min by default (`optical_interval_s`, minimum 60 s): ONU Rx/Tx, OLT Rx, temperature, voltage, bias, distance into `tel.onu_optical` (daily partitions) and `tel.onu_latest` |
| Signal levels (FR-TEL-004) | `ok`, `warning`, `critical`, `overload`, `unknown` from thresholds with hysteresis. Built-in defaults: below −25 dBm warning, below −27 dBm critical, above −8 dBm overload. `/thresholds` overrides them per tenant, site, OLT, PON port, ONU model or ONU; the most specific wins |
| Time series (FR-TEL-006/007) | `GET /onus/{id}/metrics?family=optical` with `from`, `to`, `resolution` (`auto`/`raw`/`1h`/`1d`) and `max_points`; raw points are averaged into buckets so a chart never gets more than `max_points`. Hourly and daily roll-ups run every 10 min. `GET /olts/{id}/metrics` gives OLT health and ONUs online; `GET /olts/{id}/pon-ports/latest` gives per-PON online counts and bad-signal counts |
| ONU list | `GET /onus` returns `latest` (last optical values and signal level) and filters by `signal_level` |
| Alarms (FR-FLT-002/003) | Deduplicated by family and object: one open alarm per ONU for "down" (`onu.los` major, `onu.dying_gasp` warning, `onu.status.offline` minor) and one for signal (`onu.signal.low`, `onu.signal.critical`, `onu.signal.overload`); a changed cause updates the open alarm. Auto-cleared when the condition ends; manual acknowledge and clear; transitions kept; `GET /alarms/summary` for dashboards |
| Incidents (FR-FLT-005…007) | When at least 4 ONUs and at least half of a PON's enabled ONUs are down, one incident opens: `fiber_fault` if most are LOS, `power_outage` if most are dying gasp, else `pon_outage`. ONUs joining or recovering update it; it resolves when all have recovered. Its ONU alarms are linked and hidden from the default alarm list. The rule is tunable (`flt.correlation_rule` `pon.mass_outage`) |
| OLT outage | A poll that cannot reach the OLT (unreachable, timeout, refused login) sets it unreachable, raises `olt.unreachable` (critical) and opens an `olt_outage` incident with every ONU on it counted. The next successful poll clears both |
| Maintenance (FR-FLT-008) | `/maintenance-windows` on OLTs, PON ports or sites (up to 31 days). Alarms raised inside are recorded but suppressed (`suppressed_reason = maintenance`); incidents are flagged `in_maintenance`. Ending a window early keeps its history |
| SNMP traps (FR-FLT-001) | Receiver in the poller role (`FC_SNMP_TRAP_PORT`, off by default; Docker Compose maps UDP 162). A trap is matched to an OLT by its source address (management host or `driver_settings.trap_source`); others are dropped and logged once a minute. Each trap is recorded as an event and makes the OLT's status poll run now (at most one per 15 s); at most 50 traps per OLT per 10 s are recorded |
| Webhook events | `onu.online`, `onu.offline`, `onu.signal.warning`, `onu.signal.critical`, `onu.signal.overload`, `olt.online`, `olt.offline`, `alarm.created`, `alarm.updated`, `alarm.acknowledged`, `alarm.cleared`, `incident.created`, `incident.updated`, `incident.cleared` (delivered by the webhook module next) |
| Housekeeping | Cleared alarms and resolved incidents close after 24 h. Finished scheduled poll and discovery jobs are deleted after 24 h. Raw telemetry keeps 7 days, hourly 13 months, daily 5 years (partition policy) |

## 2. Huawei SmartAX telemetry

| Data | Command |
|---|---|
| ONU state | `display ont info 0 all` (summary); for ONUs that are down, `display ont info F S P ID` gives the *Last down cause* (LOS, LOFi, dying-gasp), at most 64 per poll |
| Optical | `display ont optical-info P all` in `interface gpon F/S`, once per PON port that has online ONUs |
| OLT | uptime from `display version` |

Capabilities `onu.status.read` and `onu.optical.read` are `full`. The driver stays `experimental` (D83).

## 3. Why polls decide state and traps only trigger them

Vendor trap formats differ by vendor, model and firmware, and a lost UDP trap is never re-sent. FiberCore therefore treats the poll as the source of truth for ONU and OLT state, and a trap as a reason to poll now. Every vendor works the same way with no trap decoder, and a missed trap only delays detection until the next scheduled poll. Drivers can still add trap decoders later (`EventsFacet.decodeTrap`) to enrich the recorded event.

## 4. API added

| Method and path | Permission |
|---|---|
| `GET /onus/{id}/metrics` | `onu:read` |
| `GET /olts/{id}/metrics`, `GET /olts/{id}/pon-ports/latest` | `olt:read` |
| `GET /thresholds` / `POST`, `PATCH /{id}`, `DELETE /{id}` | `alarm:read` / `alarm:clear` (tenant-wide) |
| `GET /alarms`, `GET /alarms/summary`, `GET /alarms/{id}` | `alarm:read` (by OLT scope) |
| `POST /alarms/{id}/acknowledge` · `/clear` | `alarm:ack` · `alarm:clear` |
| `GET /incidents`, `GET /incidents/{id}`, `GET /incidents/{id}/affected-onus` | `alarm:read` |
| `POST /incidents/{id}/acknowledge` (also acknowledges its alarms) | `alarm:ack` |
| `GET /maintenance-windows` / `POST`, `DELETE /{id}` | `alarm:read` / `alarm:clear` (tenant-wide) |

## 5. Verification

| Check | Result |
|---|---|
| Server tests | 133/133, including `telemetry.test.ts` (9): poll states and PON counts, LOS replacing offline then clearing, PON mass-LOS incident with acknowledge and resolution, optical levels with escalation, thresholds and metrics, OLT outage and recovery, maintenance suppression with manual acknowledge and clear, an SNMP trap over UDP triggering a poll, the scheduler |
| Driver tests | 9/9 (status with down causes, optical levels) |
| Driver SDK tests | 37/37 |
| `verify.sh` | passed: type check, build, 20 migrations, end-to-end on the built `server.js`, Docker image and Compose stack |

## 6. Limits of this release

- Traffic counters (`readTraffic`) and OLT CPU, memory and temperature come with drivers that expose them; the endpoints already return those series.
- Correlation is per PON port. Splitter-level fault location needs the ODN map (module 8).
- Maintenance windows are one-off; recurring windows (RRULE) come later.
- Polling runs from the core; the remote collector (module 8) will run the same polls next to the OLTs.

## 7. Decisions

| ID | Decision |
|---|---|
| D93 | Polls are the source of truth for ONU and OLT state; an SNMP trap is recorded and triggers an immediate status poll (at most one per OLT per 15 s). This works for every vendor without trap decoders. |
| D94 | Default intervals: status 120 s (min 30), optical 900 s (min 60), per OLT in `driver_settings`. Scheduled polls are low-priority jobs (priority 8) under the one-job-per-OLT rule, so provisioning goes first. |
| D95 | Alarm deduplication by family per object: `onu.down` (LOS, dying gasp, offline) and `onu.signal` (low, critical, overload) each keep one open alarm that changes type and severity; `olt.down` for OLTs. Disabled ONUs raise no down alarms. |
| D96 | Signal thresholds: built-in −25/−27 dBm low/critical and −8 dBm overload with 0.5 dB hysteresis; overrides by the most specific scope (ONU, PON port, model, OLT, site, tenant). The thresholds API takes `onu.rx_dbm` and `onu.rx_overload_dbm`. |
| D97 | PON mass-outage rule: at least 4 ONUs and at least 50 % of a port's enabled ONUs down opens one incident, typed by the majority cause; linked ONU alarms are suppressed; it resolves when every affected ONU is back. An unreachable OLT opens an `olt_outage` incident. |
| D98 | Scheduled read-only poll commands are not written to the device-command audit (changes and failures still are); finished scheduled jobs are deleted after 24 h. |
| D99 | Permissions: the API design's `telemetry:read` maps to `onu:read` / `olt:read`, and `alarm:acknowledge` to the catalogue's `alarm:ack`; thresholds and maintenance windows need `alarm:clear` tenant-wide. |
| D100 | The trap receiver accepts any community and authenticates by source address (an OLT's management host or `trap_source`). It is off by default (cPanel cannot receive UDP); Docker Compose enables it on UDP 162. |
