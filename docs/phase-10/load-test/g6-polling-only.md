# FiberCore load test report

> Run of FC-P10-006 with no API readers: the cost of polling the G6 fleet alone. The OLTs were onboarded by the split-roles run.

Run 2026-12-17T17:55:42.379Z → 2026-12-17T18:02:43.602Z. Server 0.9.0-dev (roles api), Node v22.23.5, host 4 vCPU / 15.7 GiB.

## Targets

| Requirement | Target | Measured | Verdict |
|---|---|---|---|
| NFR-SCAL-001 / G6 | ≥ 500 OLTs and ≥ 100,000 ONUs in one installation | 500 OLTs, 100005 ONUs; 500 of 500 fleet OLTs polled in the soak | **met** |
| NFR-PERF-001 | p95 ≤ 200 ms, p99 ≤ 500 ms (reads, nominal load) | no readers in this run | not measured |
| NFR-PERF-002 | ≥ 1,000 req/s mixed reads per api instance (4 vCPU, separate PostgreSQL) | skipped | not measured |
| NFR-PERF-004 | poll-only change detected within 1 interval + 30 s | longest gap between status polls of one OLT: 122.0 s (target 150 s); 0 OLTs over | **met** |
| NFR-PERF-006 | ≥ 20,000 samples/s sustained ingestion capacity | 883 samples/s were offered by this fleet's schedule; see the step write-up for capacity | see write-up |

## Fleet

|  |  |
|---|---|
| load_olts | 500 |
| load_onus | 100005 |
| installation_olts | 500 |
| installation_onus | 100005 |

## Warm-up (first status poll of every OLT)

{"seconds":120,"olts_polled":500,"cpu":{"seconds":120,"host_cores_busy":0.77,"server_cores":0.17,"postgres_and_other_cores":0.55,"simulator_cores":0.06,"harness_cores":0}}


## Polling during the soak (5 min)

| Job | Jobs | OK | Failed | Unfinished | Run p50 s | Run p95 s | Run max s | Wait p50 s | Wait p95 s | Wait max s |
|---|---|---|---|---|---|---|---|---|---|---|
| olt.discover | 1157 | 1157 | 0 | 0 | 0.45 | 0.51 | 0.56 | 2.33 | 5.13 | 5.43 |
| olt.poll_status | 1305 | 1305 | 0 | 0 | 1.09 | 1.42 | 1.75 | 0.81 | 2.99 | 5.37 |

No failed polls.

Detection: {"status_interval_s":120,"target_gap_s":150,"olts_polled":500,"gap_s_max":"122.0","gap_s_p95":"121.1","olts_over_target":0,"olts_in_fleet":500}

Ingestion: {"soak_seconds":300,"status_samples":264915,"optical_rows":0,"samples_per_second":883,"onu_state_changes":9960}

## API reads

Soak: 0 requests, 0 req/s at 0 readers. CPU (cores): {"seconds":300,"host_cores_busy":0.47,"server_cores":0.1,"postgres_and_other_cores":0.34,"simulator_cores":0.03,"harness_cores":0}.

| Endpoint | PERF-001 class | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|---|
| GET /onus/{id} | yes | 0 | 0 |  |  |  |
| GET /onus?olt_id&limit=100 | yes | 0 | 0 |  |  |  |
| GET /onus?oper_state=los&limit=50 | yes | 0 | 0 |  |  |  |
| GET /onus?limit=50 | yes | 0 | 0 |  |  |  |
| GET /olts/{id} | yes | 0 | 0 |  |  |  |
| GET /olts?limit=100 | yes | 0 | 0 |  |  |  |
| GET /alarms?limit=50 | yes | 0 | 0 |  |  |  |
| GET /onus/{id}/metrics |  | 0 | 0 |  |  |  |
| GET /search?q=serial |  | 0 | 0 |  |  |  |
| GET /alarms/summary |  | 0 | 0 |  |  |  |
| GET /reports/onu-status |  | 0 | 0 |  |  |  |



## Server and database

Server: [{"metrics":"http://127.0.0.1:3100/metrics","samples":42,"rss_mib_max":118,"rss_mib_last":118,"db_pool_waiting_max":0},{"metrics":"http://127.0.0.1:3101/metrics","samples":42,"rss_mib_max":237,"rss_mib_last":237,"db_pool_waiting_max":0}]. Database: {"database":"879 MB","optical_partitions":"55 MB","onu_table":"72 MB"}.
