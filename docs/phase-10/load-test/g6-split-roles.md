# FiberCore load test report

> Run of FC-P10-006 after the fixes (API and worker+scheduler as separate processes). This run predates two harness fixes: its warm-up CPU line sums PostgreSQL per process, which undercounts (read PostgreSQL as host busy minus server and simulators), and its PERF-002 line is the burst with polling running; see the step write-up §4 for the API-alone figures.

Run 2026-12-17T17:24:45.824Z → 2026-12-17T17:43:49.097Z. Server 0.9.0-dev (roles api), Node v22.23.5, host 4 vCPU / 15.7 GiB.

## Targets

| Requirement | Target | Measured | Verdict |
|---|---|---|---|
| NFR-SCAL-001 / G6 | ≥ 500 OLTs and ≥ 100,000 ONUs in one installation | 500 OLTs, 100005 ONUs; 500 of 500 fleet OLTs polled in the soak | **met** |
| NFR-PERF-001 | p95 ≤ 200 ms, p99 ≤ 500 ms (reads, nominal load) | p95 60 ms, p99 83 ms at 8 readers during polling | **met** |
| NFR-PERF-002 | ≥ 1,000 req/s mixed reads per api instance (4 vCPU, separate PostgreSQL) | 464 req/s at 64 readers, PostgreSQL and the simulators on the same host | **not met** |
| NFR-PERF-004 | poll-only change detected within 1 interval + 30 s | longest gap between status polls of one OLT: 129.3 s (target 150 s); 0 OLTs over | **met** |
| NFR-PERF-006 | ≥ 20,000 samples/s sustained ingestion capacity | 885.8 samples/s were offered by this fleet's schedule; see the step write-up for capacity | see write-up |

## Fleet

|  |  |
|---|---|
| load_olts | 500 |
| load_onus | 100005 |
| installation_olts | 500 |
| installation_onus | 100005 |

## Warm-up (first status poll of every OLT)

{"seconds":110,"olts_polled":500,"cpu":{"seconds":110,"host_cores_busy":2.66,"server_cores":0.53,"postgres_cores":-0.94,"simulator_cores":0.12,"harness_cores":0}}

## Onboarding

|  |  |
|---|---|
| olts_created | 500 |
| syncs_succeeded | 500 |
| syncs_failed | 0 |
| sync_seconds_p50 | 5.1 |
| sync_seconds_p95 | 6.1 |
| sync_seconds_max | 7.7 |
| onus_imported | 100005 |
| seconds | 82 |
| onus_per_second | 1220 |

## Polling during the soak (15 min)

| Job | Jobs | OK | Failed | Unfinished | Run p50 s | Run p95 s | Run max s | Wait p50 s | Wait p95 s | Wait max s |
|---|---|---|---|---|---|---|---|---|---|---|
| olt.discover | 3775 | 3775 | 0 | 0 | 0.70 | 0.91 | 1.14 | 3.98 | 7.38 | 8.80 |
| olt.poll_optical | 500 | 500 | 0 | 0 | 3.90 | 4.13 | 4.61 | 7.25 | 12.92 | 13.39 |
| olt.poll_status | 3632 | 3632 | 0 | 0 | 2.49 | 3.47 | 4.21 | 1.05 | 6.00 | 9.45 |

No failed polls.

Detection: {"status_interval_s":120,"target_gap_s":150,"olts_polled":500,"gap_s_max":"129.3","gap_s_p95":"124.6","olts_over_target":0,"olts_in_fleet":500}

Ingestion: {"soak_seconds":900,"status_samples":724101,"optical_rows":73318,"samples_per_second":885.8,"onu_state_changes":26288}

## API reads

Soak: 153517 requests, 171 req/s at 8 readers. CPU (cores): {"seconds":900,"host_cores_busy":3.94,"server_cores":0.29,"postgres_cores":0.84,"simulator_cores":0.04,"harness_cores":0.1}.

| Endpoint | PERF-001 class | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|---|
| GET /onus/{id} | yes | 14027 | 0 | 16 | 44 | 62 |
| GET /onus?olt_id&limit=100 | yes | 14095 | 0 | 23 | 52 | 72 |
| GET /onus?oper_state=los&limit=50 | yes | 14024 | 0 | 21 | 50 | 70 |
| GET /onus?limit=50 | yes | 13858 | 0 | 20 | 48 | 67 |
| GET /olts/{id} | yes | 13993 | 0 | 16 | 43 | 61 |
| GET /olts?limit=100 | yes | 14026 | 0 | 47 | 85 | 107 |
| GET /alarms?limit=50 | yes | 13893 | 0 | 18 | 46 | 65 |
| GET /onus/{id}/metrics |  | 13887 | 0 | 21 | 55 | 78 |
| GET /search?q=serial |  | 13712 | 0 | 88 | 168 | 471 |
| GET /alarms/summary |  | 14043 | 0 | 76 | 128 | 159 |
| GET /reports/onu-status |  | 13959 | 0 | 126 | 185 | 224 |

Burst: 13922 requests, **464 req/s** at 64 readers; p95 240 ms, p99 296 ms. CPU (cores): {"seconds":30,"host_cores_busy":3.32,"server_cores":0.72,"postgres_cores":2.32,"simulator_cores":0.06,"harness_cores":0.21}.

| Endpoint | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
| GET /onus/{id} | 2005 | 0 | 120 | 230 | 303 |
| GET /onus?olt_id&limit=100 | 2026 | 0 | 125 | 243 | 295 |
| GET /onus?oper_state=los&limit=50 | 2001 | 0 | 124 | 242 | 297 |
| GET /onus?limit=50 | 1941 | 0 | 124 | 235 | 302 |
| GET /olts/{id} | 2024 | 0 | 120 | 231 | 287 |
| GET /olts?limit=100 | 1962 | 0 | 133 | 260 | 306 |
| GET /alarms?limit=50 | 1963 | 0 | 121 | 238 | 285 |

## Server and database

Server: [{"metrics":"http://127.0.0.1:3100/metrics","samples":112,"rss_mib_max":261,"rss_mib_last":261,"db_pool_waiting_max":12},{"metrics":"http://127.0.0.1:3101/metrics","samples":112,"rss_mib_max":248,"rss_mib_last":248,"db_pool_waiting_max":0}]. Database: {"database":"651 MB","optical_partitions":"42 MB","onu_table":"72 MB"}.
