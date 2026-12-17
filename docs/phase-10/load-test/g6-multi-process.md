# FiberCore load test report

> Run of FC-P10-008: one `node server.js` with `FC_ROLE=all` and `FC_API_PROCESSES=2`, so the supervisor ran 2 API processes and one process with the worker, poller and scheduler roles ("roles api" below is what the API process that answered reported). It used `--skip-onboard`: the fleet was onboarded by the run before, in 92 s (1,092 ONUs/s, 500 of 500 syncs succeeded). That run ended in the measurement step, when PostgreSQL ran out of connections; the pool split in the step write-up §4.2 fixed it. The PERF-002 line is the burst while polling 500 simulated OLTs on the same 4 vCPU host; see the step write-up §5 for the API alone.

Run 2026-12-17T19:25:08.696Z → 2026-12-17T19:32:40.058Z. Server 0.9.0-dev (roles api), Node v22.23.5, host 4 vCPU / 15.7 GiB.

## Targets

| Requirement | Target | Measured | Verdict |
|---|---|---|---|
| NFR-SCAL-001 / G6 | ≥ 500 OLTs and ≥ 100,000 ONUs in one installation | 500 OLTs, 100005 ONUs; 500 of 500 fleet OLTs polled in the soak | **met** |
| NFR-PERF-001 | p95 ≤ 200 ms, p99 ≤ 500 ms (reads, nominal load) | p95 49 ms, p99 74 ms at 8 readers during polling | **met** |
| NFR-PERF-002 | ≥ 1,000 req/s mixed reads per api instance (4 vCPU, separate PostgreSQL) | 630 req/s at 64 readers, PostgreSQL and the simulators on the same host | **not met** |
| NFR-PERF-004 | poll-only change detected within 1 interval + 30 s | longest gap between status polls of one OLT: 129.9 s (target 150 s); 0 OLTs over | **met** |
| NFR-PERF-006 | ≥ 20,000 samples/s sustained ingestion capacity | 1131.4 samples/s were offered by this fleet's schedule; see the step write-up for capacity | see write-up |

## Fleet

|  |  |
|---|---|
| load_olts | 500 |
| load_onus | 100005 |
| installation_olts | 500 |
| installation_onus | 100005 |

## Warm-up (first status poll of every OLT)

{"seconds":120,"olts_polled":500,"cpu":{"seconds":120,"host_cores_busy":0.59,"server_cores":0.17,"postgres_and_other_cores":0.39,"simulator_cores":0.04,"harness_cores":0}}


## Polling during the soak (5 min)

| Job | Jobs | OK | Failed | Unfinished | Run p50 s | Run p95 s | Run max s | Wait p50 s | Wait p95 s | Wait max s |
|---|---|---|---|---|---|---|---|---|---|---|
| olt.discover | 1500 | 1500 | 0 | 0 | 0.58 | 0.69 | 0.87 | 5.85 | 10.32 | 11.62 |
| olt.poll_optical | 500 | 500 | 0 | 0 | 3.27 | 3.50 | 3.75 | 2.78 | 8.19 | 11.57 |
| olt.poll_status | 1327 | 1327 | 0 | 0 | 1.56 | 2.34 | 2.77 | 0.79 | 10.50 | 11.64 |

No failed polls.

Detection: {"status_interval_s":120,"target_gap_s":150,"olts_polled":500,"gap_s_max":"129.9","gap_s_p95":"127.5","olts_over_target":0,"olts_in_fleet":500}

Ingestion: {"soak_seconds":300,"status_samples":254765,"optical_rows":84827,"samples_per_second":1131.4,"onu_state_changes":9636}

## API reads

Soak: 117949 requests, 393 req/s at 8 readers. CPU (cores): {"seconds":300,"host_cores_busy":3.79,"server_cores":0.57,"postgres_and_other_cores":2.96,"simulator_cores":0.05,"harness_cores":0.21}.

| Endpoint | PERF-001 class | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|---|
| GET /onus/{id} | yes | 10653 | 0 | 7 | 22 | 32 |
| GET /onus?olt_id&limit=100 | yes | 10772 | 0 | 39 | 78 | 97 |
| GET /onus?oper_state=los&limit=50 | yes | 10699 | 0 | 13 | 28 | 40 |
| GET /onus?limit=50 | yes | 10828 | 0 | 11 | 27 | 37 |
| GET /olts/{id} | yes | 10944 | 0 | 7 | 21 | 33 |
| GET /olts?limit=100 | yes | 10592 | 0 | 12 | 29 | 41 |
| GET /alarms?limit=50 | yes | 10651 | 0 | 11 | 26 | 37 |
| GET /onus/{id}/metrics |  | 10811 | 0 | 10 | 27 | 38 |
| GET /search?q=serial |  | 10658 | 0 | 55 | 94 | 126 |
| GET /alarms/summary |  | 10855 | 0 | 31 | 64 | 81 |
| GET /reports/onu-status |  | 10486 | 0 | 3 | 14 | 72 |

Burst: 18892 requests, **630 req/s** at 64 readers; p95 187 ms, p99 231 ms. CPU (cores): {"seconds":30,"host_cores_busy":3.81,"server_cores":0.91,"postgres_and_other_cores":2.63,"simulator_cores":0.04,"harness_cores":0.23}.

| Endpoint | Requests | Errors | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
| GET /onus/{id} | 2699 | 0 | 91 | 175 | 209 |
| GET /onus?olt_id&limit=100 | 2651 | 0 | 122 | 225 | 263 |
| GET /onus?oper_state=los&limit=50 | 2718 | 0 | 95 | 182 | 221 |
| GET /onus?limit=50 | 2686 | 0 | 95 | 179 | 219 |
| GET /olts/{id} | 2621 | 0 | 87 | 174 | 209 |
| GET /olts?limit=100 | 2822 | 0 | 95 | 182 | 217 |
| GET /alarms?limit=50 | 2695 | 0 | 93 | 183 | 216 |

## Server and database

Server: [{"metrics":"http://127.0.0.1:3100/metrics","samples":45,"rss_mib_max":null,"rss_mib_last":null,"db_pool_waiting_max":0}]. Database: {"database":"633 MB","optical_partitions":"45 MB","onu_table":"74 MB"}.
