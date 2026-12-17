# FiberCore load test report

> First run at the G6 size, before the fixes of FC-P10-006 §3, with everything in one process (kept for comparison). It ran a harness without the warm-up, so its soak includes the first-poll catch-up.

Run 2026-12-17T15:17:15.836Z → 2026-12-17T15:34:32.038Z. Server 0.9.0-dev (roles api, worker, poller, scheduler), Node v22.23.5, host 4 vCPU / 15.7 GiB.

## Targets

| Requirement | Target | Measured | Verdict |
|---|---|---|---|
| NFR-SCAL-001 / G6 | ≥ 500 OLTs and ≥ 100,000 ONUs in one installation | 500 OLTs, 100005 ONUs; 500 of 500 fleet OLTs polled in the soak | **met** |
| NFR-PERF-001 | p95 ≤ 200 ms, p99 ≤ 500 ms (reads, nominal load) | p95 423 ms, p99 631 ms at 8 readers during polling | **not met** |
| NFR-PERF-002 | ≥ 1,000 req/s mixed reads per api instance (4 vCPU, separate PostgreSQL) | 82 req/s at 64 readers, PostgreSQL and the simulators on the same host | **not met** |
| NFR-PERF-004 | poll-only change detected within 1 interval + 30 s | longest gap between status polls of one OLT: 330.7 s (target 150 s); 387 OLTs over | **not met** |
| NFR-PERF-006 | ≥ 20,000 samples/s sustained ingestion capacity | 842.2 samples/s were offered by this fleet's schedule; see the step write-up for capacity | see write-up |

## Fleet

|  |  |
|---|---|
| load_olts | 500 |
| load_onus | 100005 |
| installation_olts | 500 |
| installation_onus | 100005 |

## Onboarding

|  |  |
|---|---|
| olts_created | 500 |
| syncs_succeeded | 500 |
| syncs_failed | 0 |
| sync_seconds_p50 | 5.2 |
| sync_seconds_p95 | 6.5 |
| sync_seconds_max | 8.1 |
| onus_imported | 100005 |
| seconds | 83 |
| onus_per_second | 1204 |

## Polling during the soak (15 min)

| Job | Jobs | OK | Failed | Unfinished | Run p50 s | Run p95 s | Run max s | Wait p50 s | Wait p95 s | Wait max s |
|---|---|---|---|---|---|---|---|---|---|---|
| olt.discover | 3772 | 3772 | 0 | 0 | 0.79 | 1.02 | 1.30 | 10.56 | 20.26 | 26.05 |
| olt.poll_optical | 500 | 209 | 0 | 291 | 6.66 | 9.60 | 29.06 | 41.02 | 332.33 | 334.20 |
| olt.poll_status | 2968 | 2741 | 0 | 227 | 3.20 | 5.20 | 23.57 | 13.16 | 277.90 | 319.74 |

No failed polls.

Detection: {"status_interval_s":120,"target_gap_s":150,"olts_polled":500,"gap_s_max":"330.7","gap_s_p95":"265.6","olts_over_target":387,"olts_in_fleet":500}

Ingestion: {"soak_seconds":900,"status_samples":646149,"optical_rows":112235,"samples_per_second":842.2,"onu_state_changes":120387}

## API reads

Soak: 69388 requests, 77 req/s at 8 readers.

| Endpoint | PERF-001 class | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|---|
| GET /onus/{id} | yes | 6895 | 0 | 35 | 76 | 101 |
| GET /onus?olt_id&limit=100 | yes | 6888 | 0 | 44 | 88 | 114 |
| GET /onus?oper_state=los&limit=50 | yes | 6898 | 0 | 43 | 86 | 111 |
| GET /onus?limit=50 | yes | 6758 | 0 | 38 | 80 | 107 |
| GET /olts/{id} | yes | 7070 | 0 | 34 | 75 | 104 |
| GET /olts?limit=100 | yes | 7007 | 0 | 68 | 121 | 151 |
| GET /alarms?limit=50 | yes | 6993 | 0 | 348 | 671 | 827 |
| GET /onus/{id}/metrics |  | 0 | 6908 |  |  |  |
| GET /search?q=serial |  | 6906 | 0 | 118 | 238 | 1097 |
| GET /alarms/summary |  | 7089 | 0 | 93 | 204 | 262 |
| GET /reports/onu-status |  | 6884 | 0 | 154 | 238 | 282 |

Burst: 2448 requests, **82 req/s** at 64 readers; p95 1442 ms, p99 1884 ms.

| Endpoint | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
| GET /onus/{id} | 333 | 0 | 681 | 951 | 1219 |
| GET /onus?olt_id&limit=100 | 358 | 0 | 680 | 991 | 1124 |
| GET /onus?oper_state=los&limit=50 | 335 | 0 | 673 | 992 | 1329 |
| GET /onus?limit=50 | 345 | 0 | 676 | 975 | 1320 |
| GET /olts/{id} | 335 | 0 | 668 | 1016 | 1161 |
| GET /olts?limit=100 | 383 | 0 | 716 | 1052 | 1236 |
| GET /alarms?limit=50 | 359 | 0 | 1301 | 2050 | 2476 |

## Server and database

Server: {"metric_samples":101,"rss_mib_max":353,"rss_mib_last":244,"db_pool_waiting_max":49}. Database: {"database":"582 MB","optical_partitions":"30 MB","onu_table":"66 MB"}.
