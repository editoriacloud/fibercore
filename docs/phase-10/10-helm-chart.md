# FiberCore OSS — Phase 10 step 10: Helm charts for Kubernetes

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-010 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed** (D184–D192) |
| Date      | 2026-12-18 |
| Inputs    | FC-P7-001 §7.5 (Kubernetes design), D50 (container image), FC-P10-008 (multi-process API), FC-P10-009 (remote collectors), NFR-PORT-001 |
| Artifacts | [`server/deploy/helm/fibercore/`](../../server/deploy/helm/fibercore/) (core chart), [`server/deploy/helm/fibercore-collector/`](../../server/deploy/helm/fibercore-collector/) (collector chart), [`verify-chart.mjs`](../../server/deploy/helm/verify-chart.mjs), the waiting start in [`main.ts`](../../server/src/main.ts) and [`platform/migrate.ts`](../../server/src/platform/migrate.ts), test in [`migrate.test.ts`](../../server/test/migrate.test.ts), step 4 of [`verify.sh`](../../server/verify.sh) |

---

## 1. Why this step

The brief says FiberCore runs on cPanel, plain Linux, Docker **and Kubernetes**. Until now Kubernetes had only rules in the deployment guide. Everyone who wanted a cluster install had to write the manifests themselves, and get the hard parts right alone:

- migrations before the rollout;
- secrets as files;
- graceful shutdown;
- UDP traps that keep the OLT's address;
- one scheduler leader.

This step ships two Helm charts that encode those rules:

- `fibercore`, the core;
- `fibercore-collector`, a remote collector for a cluster next to the OLTs.

It also closes one gap in the server itself (§3).

## 2. The core chart (D184)

```
helm install fc server/deploy/helm/fibercore --set secrets.existingSecret=fibercore --set publicUrl=https://noc.example.net
```

**Workloads.** Each entry under `workloads` becomes one Deployment, with its roles in `FC_ROLE`. There are two by default:

| Workload | Roles | Replicas | Why |
|---|---|---|---|
| `api` | `api` | 2 | HTTP API, UI, realtime. Scales with traffic; `apiProcesses` sets `FC_API_PROCESSES` per pod (FC-P10-008) |
| `jobs` | `worker`, `poller`, `scheduler` | 2 | Device jobs, polls, traps, the leader-elected scheduler |

FC-P7-001 §7.5 planned one Deployment per role. Two are the better default for most ISPs:

- The worker, poller and scheduler share one connection pool and almost no memory.
- Four Deployments double the pods and pools for no gain below the `large` tier.
- A large install adds entries (for example a separate `poller` that receives traps) without forking the chart.

Roles are checked when the chart renders. `collector` is refused here, because it has its own chart (D191).

**Image.** The Docker image of D50, unchanged. The chart runs `node server.js` exactly as on every other target, so Kubernetes is not a special build.

## 3. Migrations (D185)

The default is `migrations.mode: job`:

- A Helm hook Job runs `node server.js migrate` before install and before every upgrade.
- The pods run with `FC_MIGRATE_ON_START=false`.

Before this step the server, with `FC_MIGRATE_ON_START=false`, did not migrate and did not check either. A pod that started before the Job finished, or after a Job that failed, served the API on an older schema than its code expects. Requests then failed one by one at random.

**Change in the server.** With `FC_MIGRATE_ON_START=false` the server now:

1. runs the preflight checks;
2. compares the migrations bundled in its release with `fc_schema_migrations` (`pendingMigrations()` in `platform/migrate.ts`);
3. waits until none are missing, checking every 2 s and logging once that it waits;
4. exits with code 1 after 10 minutes, naming the missing migrations.

Readiness then reports `migrations: ok (applied elsewhere)`. The startup probe allows 10 minutes for this wait.

This holds on every target, not only Kubernetes: a systemd unit or a CI pipeline with split roles gets the same protection (operations manual §5).

The hook order is:

1. the chart's Secret, weight −10;
2. the Job, weight 0;
3. the new pods.

In the new pods, the old Deployment keeps serving: migrations only add (expand/contract), and the old version runs on the new schema.

`migrations.mode: start` renders no Job. Every pod then migrates at start under the advisory lock, as on a single server. It is for GitOps tools that skip Helm hooks.

## 4. Secrets (D186)

Secrets reach the pods only as **files**. They are mounted from one Secret at `/var/run/secrets/fibercore`, with `*_FILE` variables pointing at them:

- `DATABASE_URL`;
- `FC_MASTER_KEY`;
- optionally `DATABASE_SESSION_URL` (PgBouncer in transaction mode);
- optionally `FC_METRICS_TOKEN`.

| Source | When |
|---|---|
| `secrets.existingSecret` + `secrets.keys.*` | Recommended: created by the operator, External Secrets, Vault. Nothing secret is in Helm values or release history |
| `secrets.databaseUrl`, `secrets.masterKey` … | Quick start. The chart creates the Secret as a pre-install hook (so the migration Job can read it), marked `helm.sh/resource-policy: keep` so `helm uninstall` never deletes the key that decrypts the OLT credentials |

**The chart never generates `FC_MASTER_KEY`.** A generated key would live only in the cluster, and the first `helm uninstall` or lost namespace would lose every stored credential.

These mistakes fail at `helm install` with a message saying what to set, never later in a crash-looping pod:

- no secrets given;
- a missing key name;
- a key in `env` that must be a secret (`DATABASE_URL`, `FC_MASTER_KEY`, `FC_ROLE` …).

## 5. Hardening, health and availability (D187, D188)

**Hardening (D187)**

| Setting | Value |
|---|---|
| User | uid/gid 1000 (`node` in the image), `runAsNonRoot` |
| File system | Read-only root. `FC_DATA_DIR` is an `emptyDir` (or any volume via `dataVolume`); `/tmp` is a 64 MiB memory `emptyDir` |
| Privileges | `allowPrivilegeEscalation: false`, all capabilities dropped, seccomp `RuntimeDefault` |
| API access | `automountServiceAccountToken: false`. FiberCore never calls the Kubernetes API. `enableServiceLinks: false` keeps the environment clean |
| Secret files | Mode 0440, group 1000 (`fsGroup`), readable by the process only |

Traps arrive on container port 1162, so no capability is needed to bind 162. The Service maps 162 to 1162.

**Health (D188)**

| Probe or setting | Value |
|---|---|
| Startup | `/health/live`, every 5 s, up to 10 minutes (the migration wait) |
| Readiness | `/health/ready` (database, migrations, not draining) |
| Liveness | `/health/live` |
| Shutdown | `preStop` sleeps 5 s, so the endpoint leaves the Service before SIGTERM. `terminationGracePeriodSeconds: 45` exceeds `FC_SHUTDOWN_TIMEOUT_MS` (30 s) plus the pause |

**Availability (D188)**

- Rolling updates add a pod before removing one (`maxUnavailable: 0`).
- A PodDisruptionBudget per workload (`maxUnavailable: 1`).
- Pods are spread over nodes by default (`ScheduleAnyway`).
- An optional HorizontalPodAutoscaler for `api` on CPU. With it enabled the Deployment has no `replicas`, so the autoscaler owns the count.
- Scaling workers on queue depth (KEDA) stays a per-install choice. The chart does not ship a KEDA object, because KEDA is not on most clusters.

## 6. Networking and metrics (D189, D190)

**Networking (D189)**

- **Service.** ClusterIP on port 80, pointing at pods labelled `fibercore.io/role-api`.
- **Ingress.** Optional. With more than one `api` pod, clients that fall back to Socket.IO long-polling need affinity at the ingress. A pod with several API processes does not need it inside (D172), but two pods do. `values.yaml` gives the ingress-nginx annotations.
- **Traps.** `traps.enabled` adds a UDP Service (LoadBalancer by default) to the workload with the `poller` role, with `externalTrafficPolicy: Local`. FiberCore matches a trap to its OLT by source address, and SNAT would hide it. The chart refuses to point traps at a workload without the poller role.
- **NetworkPolicy.** Optional:
  - `api` pods accept port 3000 from `networkPolicy.apiFrom` (for example the ingress controller's namespace);
  - the other pods accept nothing but traps;
  - egress is not restricted, because OLTs, webhooks and the database differ per site.

**Metrics (D190).** `serviceMonitor.enabled` adds a ServiceMonitor for the Prometheus Operator over every workload. Each workload gets a headless metrics Service. When `secrets.keys.metricsToken` is set, the ServiceMonitor sends the bearer token from the same Secret.

**Day one.** `helm test` runs a pod that checks `/health/ready` through the Service. `NOTES.txt` shows how to print the first-run setup token: `kubectl exec deploy/<release>-fibercore-api -- node server.js setup-token`.

## 7. The collector chart (D191)

`fibercore-collector` installs one remote collector (FC-P10-009) in a cluster next to the OLTs:

```
helm install edge server/deploy/helm/fibercore-collector --set coreUrl=https://noc.example.net --set token.existingSecret=collector
```

- **Exactly one pod per token, with the `Recreate` strategy.** The core seals each device session to the key the collector registered, and hands calls to whichever process long-polls. Two pods with one token would replace each other's key and take each other's calls. `Recreate` stops the old pod before the new one starts, so there are never two, even during an upgrade.
- **The token** comes as `FC_COLLECTOR_TOKEN_FILE`, from `token.existingSecret` or from `token.value`. In the second case the chart's Secret is kept on uninstall.
- **Data.** `FC_DATA_DIR` holds the session key. An `emptyDir` is enough: a new pod creates a new key and announces it with its first heartbeat.
- **Traps.** A UDP LoadBalancer for traps (162 → 1162, `Local`) is on by default, since receiving traps is half of a collector's job.
- **Same hardening, probes and shutdown as the core.** The collector needs no database and no master key.

The collector chart has its own copies of the four standard name and label helpers. A shared library chart would remove about twenty lines of boilerplate, but every install would then need a chart dependency and a `helm dependency build`. Each chart stays installable from a plain clone.

## 8. How it was verified (D192)

There is no Kubernetes cluster and no Docker in the build environment. The charts were verified in three layers, all repeatable by `verify.sh` step 4 wherever `helm` is installed:

1. **`helm lint`** on both charts. The values schemas reject unknown tiers and roles, secrets placed in `env`, and bad URLs.
2. **`kubeconform -strict`** against the Kubernetes 1.29 schemas, for every resource both charts can render (all options on). The ServiceMonitor is checked against the Prometheus Operator schema from the CRD catalog: 15 resources from the core chart and 3 from the collector chart, all valid. The guard failures were checked one by one: no secrets, no master key, bad tier, collector role, traps on a non-poller workload, a secret in `env`, a missing core URL or token.
3. **Render-and-run** ([`verify-chart.mjs`](../../server/deploy/helm/verify-chart.mjs)). It does what a kubelet would do with the rendered output, without the cluster:
   - turns the Secret's items into files;
   - runs each container's own command with its own environment, against the built release and a real PostgreSQL as a non-superuser;
   - **job mode:** both pods start before the Job, refuse readiness and log that they wait. The Secret's hook weight precedes the Job's. The Job's command migrates, and the pods then pass startup, readiness and liveness with `ok (applied elsewhere)`. Each pod runs the roles its Deployment names. The `helm test` pod's script passes against the api pod. SIGTERM ends every pod with exit 0 inside its grace period;
   - **start mode:** the same, with the pods migrating themselves (one applies 27, the other 0);
   - **collector:** a collector row and token are seeded as Administration → Collectors would. The collector chart's pod passes its probes, the core records it `connected` with its session key, and it stops cleanly.

**Not verified here, and needed before calling the charts production-proven:**

- an install on a real cluster: image pull, the actual hook ordering by Helm, PDB and HPA behaviour, a LoadBalancer for UDP on the target cloud or MetalLB;
- the ingress affinity with real clients.

The PROGRESS known-limits list says so.

## 9. Decisions

| ID | Decision |
|---|---|
| D184 | Kubernetes ships as a Helm chart in `server/deploy/helm/fibercore`, running the D50 image with `node server.js`. Workloads are a map of Deployments with validated roles; the default is `api` (2) and `jobs` (worker, poller, scheduler; 2). |
| D185 | Migrations run in a pre-install/pre-upgrade hook Job by default (`migrations.mode: start` for tools without hooks). A server with `FC_MIGRATE_ON_START=false` waits, up to 10 minutes, until every bundled migration is applied before it serves, on every target. |
| D186 | Secrets reach pods only as `*_FILE` files, from `secrets.existingSecret` or a chart Secret that is a pre-install hook and kept on uninstall. The chart never generates the master key. Missing or misplaced secrets fail at render time. |
| D187 | Pods run non-root (uid 1000) with a read-only root, no capabilities, seccomp `RuntimeDefault`, no service-account token, `emptyDir` data and memory `/tmp`, and 0440 secret files. |
| D188 | Startup probe up to 10 minutes, readiness and liveness on `/health/*`, 5 s `preStop` pause, 45 s grace, surge-first rolling updates, a PDB per workload, spread over nodes, optional CPU HPA for `api`. |
| D189 | A ClusterIP Service for `api`; optional Ingress with documented affinity; traps through a UDP Service with `externalTrafficPolicy: Local` only to a poller workload; optional NetworkPolicy for inbound traffic. |
| D190 | Optional ServiceMonitor over every workload, using the metrics token from the same Secret. |
| D191 | Remote collectors have their own chart `fibercore-collector`: one pod per token with the `Recreate` strategy, the token as a file, `emptyDir` key storage, a traps UDP Service, the same hardening. |
| D192 | Charts are verified without a cluster by `helm lint`, `kubeconform -strict` (Kubernetes 1.29 and the CRD catalog) and render-and-run of the rendered commands against the release and PostgreSQL (`verify.sh` step 4). A real-cluster install remains a release-time check. |
