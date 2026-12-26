# FiberCore OSS — Deployment Guide

| Field | Value |
|---|---|
| Document | FC-GUIDE-DEP |
| Applies to | 0.9.0-dev |
| Design background | [FC-P7-001 Deployment design](../phase-7/01-deployment-design.md) (why things are the way they are) |
| Files | [`server/deploy/`](../../server/deploy/): `env.example`, `fibercore.service`, `Dockerfile`, `compose.yaml`, `initdb/`, `Caddyfile`, `nginx.conf` |

This guide is the "how". It covers four targets: cPanel, a Linux server with systemd, Docker Compose, and Kubernetes. All four run the **same release**: one folder with `server.js`, `migrations/`, `public/` (the web UI) and `apidocs/`. Nothing is installed with npm on the target, and the release contains no native modules.

---

## 1. What you need

| Item | Requirement |
|---|---|
| Node.js | **22.18 or newer** (`node -v`) |
| PostgreSQL | **15 or newer** (16 or 17 recommended), UTF-8. MySQL/MariaDB are not supported |
| Database role | A normal role that **owns** the database. A superuser is refused in production, because superusers bypass row-level security (tenant isolation) |
| Memory | 512 MB for the app on the `small` tier; 1–2 GB on `standard` |
| Network | Outbound SSH (22), Telnet (23, only if an OLT needs it) and SNMP (UDP 161) to the OLTs. Inbound UDP 162 for SNMP traps, if wanted (not possible on cPanel: use a collector) |
| TLS | A reverse proxy in front (cPanel AutoSSL, Caddy, nginx or an ingress). FiberCore itself speaks plain HTTP |

Choose a tier with `FC_TIER`:

| `FC_TIER` | Target | Size |
|---|---|---|
| `small` | cPanel or a 1 vCPU VPS | up to about 20 OLTs / 5,000 ONUs |
| `standard` | one VM (systemd or Compose) | up to about 100 OLTs / 25,000 ONUs |
| `large` | several VMs or Kubernetes, roles split | 500+ OLTs / 100,000+ ONUs |

Measured at 500 OLTs and 100,005 ONUs ([FC-P10-006](../phase-10/06-load-test.md)): polling the whole fleet with the default intervals took about half a CPU core on a 4 vCPU host. API reads stayed at a p95 of 60 ms while polling. At that size, run the API and the workers as separate processes (`FC_ROLE=api` and `FC_ROLE=worker,scheduler`), so API requests never wait behind job transactions for a database connection, and give PostgreSQL its own node. `FC_WORKER_CONCURRENCY` (default 2 / 8 / 32 by tier) sets how many jobs a worker runs at once. Raise it when real OLTs answer slowly and jobs wait; it costs little CPU, because the jobs are waiting on the devices.

Read throughput ([FC-P10-007](../phase-10/07-read-throughput.md)): repeated queries run as named prepared statements, so PostgreSQL plans them once per connection. That is on by default with a direct connection. With `DATABASE_SESSION_URL` set, FiberCore assumes a transaction pooler and turns it off, because PgBouncer before 1.21 cannot carry prepared statements. With PgBouncer 1.21 or later and `max_prepared_statements` set (100 or more), set `DATABASE_PREPARE=true`. One API process uses one CPU core for JavaScript, and at about 700 mixed list requests a second it is that core, not PostgreSQL, that limits it. For more read throughput on one server, set `FC_API_PROCESSES` ([FC-P10-008](../phase-10/08-multi-process-api.md)): a number, or `auto` for one per core. `node server.js` then becomes a small supervisor:

- it runs that many API processes on the one port, plus one process for the other roles;
- it restarts a process that dies;
- it keeps the login limits for the whole set and serves `/metrics` for all of them, with a `process` label.

No sticky sessions are needed in front of it: a long-polling request reaches the process that holds its session. Across servers, add replicas behind the load balancer as before (Docker, Kubernetes). There, use sticky sessions for clients that fall back to long-polling. In a container with a CPU limit, set a number rather than `auto`, because `auto` counts the host's cores.

## 2. Get a release

Either download the release zip (`fibercore-<version>-release.zip`), or build it from a clone:

```sh
git clone https://github.com/editoriacloud/fibercore.git && cd fibercore
npm install          # installs server, web UI and SDK dependencies (build machine only)
npm run build        # web UI → server/dist/public, server → server/dist/server.js
ls server/dist       # server.js  migrations/  public/  apidocs/  BUNDLED_PACKAGES.txt …
```

`server/dist/` **is** the release. Copy that folder to the target.

## 3. Configure

Copy [`env.example`](../../server/deploy/env.example) to `.env` next to `server.js` (or set the variables in the platform). Variables set by the platform override the file. Every secret can be given as `NAME_FILE=/path` instead.

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://user:password@host:5432/db` |
| `FC_MASTER_KEY` | yes | 32 random bytes, base64. Create with `node server.js keygen`. **Back it up separately from the database**: without it, stored OLT passwords and webhook secrets cannot be read |
| `FC_KMS`, `FC_KMS_KEY` | no | An external key store that wraps the master key: then `FC_MASTER_KEY` is `kms:…` from `node server.js kms-wrap` (§10) |
| `FC_MASTER_KEY_PREVIOUS` | no | Only while rotating the master key: the old key(s), comma separated. They open stored values but never seal new ones ([operations manual](operations-manual.md) §4.5). Helm: `secrets.masterKeyPrevious` |
| `FC_PUBLIC_URL` | production | The https address users open. `http://` is refused in production except for localhost. Single sign-on needs it: the callback to register at the identity provider is `<FC_PUBLIC_URL>/api/v1/auth/sso/callback` |
| `PORT`, `HOST` | no | Default `3000`, `0.0.0.0`. `PORT` may be a socket path |
| `FC_ROLE` | no | `all` (default), or a comma list of `api`, `worker`, `poller`, `scheduler`; or `collector` alone |
| `FC_TIER` | no | `small` (default), `standard`, `large` |
| `FC_MIGRATE_ON_START` | no | `true` by default. Safe with several processes (advisory lock). With `false`, the server waits (up to 10 minutes) until `node server.js migrate` has applied every migration it ships with, then starts |
| `FC_TRUST_PROXY` | no | `true` behind a reverse proxy |
| `FC_METRICS_TOKEN` | no | Bearer token for `/metrics` |
| `FC_DATA_DIR` | no | `data` (relative to `server.js`): database backups; on a collector, its keys (`collector-key.json`, mode 0600) unless `FC_COLLECTOR_KEY` gives them |
| `FC_COLLECTOR_KEY`, `FC_COLLECTOR_KEY_FILE` | no | Collector only: its keys as made by `node server.js collector-keygen`, for example from a Kubernetes Secret. Without it the collector makes its own in `FC_DATA_DIR` |
| `FC_SNMP_TRAP_PORT`, `FC_SNMP_TRAP_HOST` | no | SNMP trap receiver; `0` = off |
| `FC_CONFIG_BACKUP_HOURS` | no | OLT configuration backup interval, default 24; `0` = off |
| `FC_DB_BACKUP_HOURS`, `FC_DB_BACKUP_KEEP` | no | Scheduled encrypted database dumps (needs `pg_dump`); default off / keep 14 |
| `FC_PG_BIN` | no | Folder with `pg_dump`/`pg_restore` if not on `PATH` |
| `FC_MAP_TILE_URL`, `FC_MAP_ATTRIBUTION` | no | Map tiles for the web UI map. Without them the map draws markers on a plain canvas |
| `DATABASE_SESSION_URL`, `DATABASE_POOL_MAX`, `DATABASE_PREPARE`, `FC_WORKER_CONCURRENCY`, `FC_REPORT_CACHE_SECONDS`, `FC_API_PROCESSES`, `REDIS_URL`, `FC_SHUTDOWN_TIMEOUT_MS`, `LOG_LEVEL` | no | See `env.example` |

Check the configuration without starting anything:

```sh
node server.js config     # validates and prints the configuration with secrets redacted
node server.js selftest   # checks the bundled SSH/SNMP transports and the encryption
```

A configuration problem is listed in plain words and the process exits with code **78**. Fix the configuration; do not restart in a loop.

## 4. First start (every target)

1. Start the app. Migrations run automatically (`FC_MIGRATE_ON_START=true`).
2. The log shows a line *"FiberCore has no users yet … setup token"*. You can also print it with `node server.js setup-token`.
3. Open `FC_PUBLIC_URL`. The setup page asks for the setup token, the organisation (tenant) name and the first administrator. Passwords need at least 12 characters.
4. Sign in. Then follow the [Administrator manual](administrator-manual.md) §2 (first steps).

Health endpoints, for proxies and monitors: `GET /health/live` (the process answers) and `GET /health/ready` (database reachable, migrations done, not shutting down).

---

## 5. cPanel (Passenger)

1. **PostgreSQL Databases:** create a database and a user and give the user all privileges on the database. The host must offer PostgreSQL 15+. If it does not, use an external PostgreSQL service in `DATABASE_URL`.
2. **File Manager:** upload the release zip to e.g. `~/fibercore` and extract it there, so `~/fibercore/server.js` exists.
3. **Setup Node.js App → Create application:**
   - Node.js version 22 or newer
   - Application mode: Production
   - Application root: `fibercore`
   - Application URL: your (sub)domain
   - Application startup file: `server.js`
4. Set the environment variables in the same page, or create `~/fibercore/.env`. Generate the key from the app's terminal (the page shows the command to enter the app's environment): `node server.js keygen`.
5. **Do not press "Run NPM Install".** There is nothing to install.
6. Start the app and open the URL (§4).
7. **Cron Jobs:** add a keep-alive every 5 minutes, because Passenger stops idle apps and polling would stop with them:
   ```
   */5 * * * * curl -fsS https://noc.example.net/health/live > /dev/null
   ```
8. SNMP traps cannot reach a cPanel host (no inbound UDP). Use a remote collector (§9) if you need traps.
9. Passenger starts and balances the app's processes itself, so `FC_API_PROCESSES` is ignored here. One process serves about 700 mixed API reads a second ([FC-P10-007](../phase-10/07-read-throughput.md)).

**Upgrade:** extract the new release over the old folder and restart the app in Setup Node.js App (or `touch ~/fibercore/tmp/restart.txt`). Migrations run on start.

## 6. Linux server with systemd

```sh
sudo useradd --system --home /opt/fibercore --shell /usr/sbin/nologin fibercore
sudo install -d -o fibercore -g fibercore /opt/fibercore /var/lib/fibercore
sudo install -d -m 0750 -o root -g fibercore /etc/fibercore
sudo cp -r server/dist/. /opt/fibercore/            # or unzip the release there
node /opt/fibercore/server.js keygen                # put the output in the env file
sudo install -m 0640 -o root -g fibercore .env /etc/fibercore/fibercore.env
sudo cp server/deploy/fibercore.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now fibercore
journalctl -u fibercore -f                          # logs (JSON lines)
```

Create the database as the PostgreSQL superuser, with the app as a non-superuser owner:

```sql
CREATE ROLE fibercore LOGIN PASSWORD 'change-me';
CREATE DATABASE fibercore OWNER fibercore ENCODING 'UTF8';
```

The unit is hardened (no new privileges, read-only system, only `/var/lib/fibercore` writable) and does not restart on exit code 78. To receive traps on UDP 162 directly, either redirect 162 to `FC_SNMP_TRAP_PORT` (e.g. 1162) with the firewall, or add the `CAP_NET_BIND_SERVICE` lines shown in the unit.

Put Caddy ([`Caddyfile`](../../server/deploy/Caddyfile)) or nginx ([`nginx.conf`](../../server/deploy/nginx.conf)) in front for TLS. Both pass WebSocket upgrades, keep `X-Forwarded-*` and keep `/metrics` internal.

**Upgrade:** replace `/opt/fibercore` with the new release and `systemctl restart fibercore`.

**Split roles** (larger installs): copy the unit to `fibercore-api.service`, `fibercore-worker.service` and so on, and set `FC_ROLE` in each. Run `node server.js migrate` once before starting them, with `FC_MIGRATE_ON_START=false`.

## 7. Docker Compose

```sh
cd server/deploy
docker build -t fibercore:dev -f Dockerfile ../..      # from a clone
cat > .env <<'EOF'
FC_MASTER_KEY=<output of: docker run --rm fibercore:dev node server.js keygen>
POSTGRES_PASSWORD=<database superuser password, used only by the init script>
FC_DB_PASSWORD=<password of the app's own non-superuser role>
FC_PUBLIC_URL=https://noc.example.net
EOF
docker compose -f compose.yaml up -d
docker compose logs -f app
```

The Compose file runs PostgreSQL 16 (not published to the host) and the app (port 3000, UDP 162 → 1162 for traps). The init script [`initdb/10-fibercore-owner.sh`](../../server/deploy/initdb/10-fibercore-owner.sh) creates the non-superuser owner. The image runs as user `node`, has a `HEALTHCHECK` (`node server.js health`) and contains no npm.

**Upgrade:** build or pull the new image, then `docker compose up -d`. **Backups:** `docker compose exec app node server.js backup` (the image includes `pg_dump` unless built with `PG_CLIENT=` empty).

## 8. Kubernetes (Helm)

The Helm charts are in [`server/deploy/helm/`](../../server/deploy/helm/) ([FC-P10-010](../phase-10/10-helm-chart.md)); the full list of values is in each chart's README and `values.yaml`. You need Kubernetes 1.29+, Helm 3, the Docker image from §7 in a registry your cluster can pull from, and PostgreSQL 15+ outside the chart (CloudNativePG, a managed service or a VM; the app role must **not** be a superuser).

```sh
# 1. The image (from a clone)
docker build -f server/deploy/Dockerfile -t registry.example.net/fibercore:0.9.0-dev .
docker push registry.example.net/fibercore:0.9.0-dev

# 2. The secrets (or create the Secret with External Secrets, Vault ...)
kubectl create namespace fibercore
kubectl -n fibercore create secret generic fibercore \
  --from-literal=DATABASE_URL='postgres://fibercore:<password>@db.example.net:5432/fibercore' \
  --from-literal=FC_MASTER_KEY="$(docker run --rm registry.example.net/fibercore:0.9.0-dev node server.js keygen)"

# 3. Install
helm install fc server/deploy/helm/fibercore -n fibercore \
  --set image.repository=registry.example.net/fibercore \
  --set secrets.existingSecret=fibercore \
  --set publicUrl=https://noc.example.net \
  --set ingress.enabled=true --set ingress.className=nginx \
  --set 'ingress.hosts[0].host=noc.example.net' --set 'ingress.hosts[0].paths[0].path=/' --set 'ingress.hosts[0].paths[0].pathType=Prefix'
helm test fc -n fibercore
kubectl -n fibercore exec deploy/fc-fibercore-api -- node server.js setup-token
```

**Keep a copy of `FC_MASTER_KEY` outside the cluster.** The chart never generates it: without it the stored OLT credentials cannot be read.

| What the chart does | Detail |
|---|---|
| Workloads | `api` (2 pods, the HTTP API, UI and realtime) and `jobs` (2 pods: worker, poller, scheduler). Add entries under `workloads` to split further; the scheduler elects one leader in PostgreSQL, so replicas are safe |
| Migrations | A pre-install/pre-upgrade hook Job runs `node server.js migrate`; pods run with `FC_MIGRATE_ON_START=false` and wait for the schema. With tools that skip Helm hooks (some GitOps set-ups), set `migrations.mode=start` |
| Secrets | Mounted as files (`DATABASE_URL_FILE`, `FC_MASTER_KEY_FILE`, optional `DATABASE_SESSION_URL_FILE`, `FC_METRICS_TOKEN_FILE`) from `secrets.existingSecret`, or from a Secret the chart creates from values and keeps on uninstall |
| Security | Non-root (uid 1000), read-only root file system, all capabilities dropped, `RuntimeDefault` seccomp, no service-account token unless an external key store needs it (`serviceAccount`, §10) |
| Health | Startup probe (up to 10 minutes, for the migration Job), readiness `/health/ready`, liveness `/health/live`; 5 s pause before SIGTERM, 45 s grace |
| Availability | PodDisruptionBudget per workload, pods spread over nodes, optional HorizontalPodAutoscaler for `api` |
| Ingress | Optional. With several `api` pods, enable cookie affinity at the ingress for clients that fall back to long-polling (`values.yaml` shows the ingress-nginx annotations) |
| SNMP traps | `traps.enabled=true`: a UDP LoadBalancer (162 → 1162) to the `jobs` pods, `externalTrafficPolicy: Local` so the OLT's address is kept. OLTs on another network: use a collector (below) |
| Metrics | `serviceMonitor.enabled=true` for the Prometheus Operator, with the metrics token when set |
| Network policy | Optional: the api pods open to `networkPolicy.apiFrom`, the others closed to inbound traffic except traps |

**Upgrade:** `helm upgrade fc server/deploy/helm/fibercore -n fibercore --reuse-values --set image.tag=<new>`. The Job migrates first; the old pods keep running on the new schema (migrations only add, or drop columns no released code reads), and the new ones roll out one at a time. **Rollback** means deploying the previous image (`helm rollback`); the schema is not rolled back.

**A remote collector in Kubernetes** (a cluster next to the OLTs): register it in the core (§9 step 1), then

```sh
kubectl -n edge create secret generic collector --from-literal=FC_COLLECTOR_TOKEN='fcc_...'
docker run --rm registry.example.net/fibercore node server.js collector-keygen > key.json   # prints the fingerprint
kubectl -n edge create secret generic collector-key --from-file=FC_COLLECTOR_KEY=key.json && shred -u key.json
helm install edge server/deploy/helm/fibercore-collector -n edge \
  --set image.repository=registry.example.net/fibercore --set coreUrl=https://noc.example.net \
  --set token.existingSecret=collector --set collectorKey.existingSecret=collector-key
```

It runs exactly one pod per token (the `Recreate` strategy, so never two at once) and a UDP LoadBalancer for traps. The core pins the collector's key at its first connection, so the key must outlive the pod: give it as a Secret as above, or leave out `collectorKey` and the chart keeps `FC_DATA_DIR` on a small volume (`persistence.*`).

**Upgrading to the release with pinned collector keys (FC-P10-012):** upgrade the collectors together with the core. A collector of an earlier release is refused until upgraded, and its OLTs' jobs fail with that reason. Each upgraded collector enrolls on its first start; compare the fingerprints in Administration → Collectors. A collector chart installed with an earlier release had an `emptyDir` for its key: on upgrade it gets the default volume, and its first new pod enrolls the key it makes there.

## 9. Remote collector (OLTs and traps on a private network)

When the core cannot reach the OLTs (they are on a private management network) or cannot receive traps (cPanel, cloud hosting), run a collector inside the ISP network. It is the same release with `FC_ROLE=collector`, needs no database and connects **outbound only** (HTTPS to the core); nothing has to reach it.

1. Register a collector in **Administration → Collectors** (or `POST /api/v1/collectors`, permission `collector:manage`). The token is shown **once**.
2. On a small Linux box in the network:
   ```sh
   FC_ROLE=collector FC_COLLECTOR_CORE_URL=https://noc.example.net \
   FC_COLLECTOR_TOKEN_FILE=/etc/fibercore/collector.token node server.js
   ```
   It applies the same address guard as the core (private addresses are fine; loopback, link-local and multicast are refused unless listed in `FC_DEVICE_HOST_ALLOW`). On its first connection it enrolls its key with the token and logs the key's fingerprint; compare it with Administration → Collectors. Keep `FC_DATA_DIR` (or give `FC_COLLECTOR_KEY_FILE`): the core refuses a collector that comes back with another key. If the core uses a certificate from a private CA, give it with `NODE_EXTRA_CA_CERTS`.
3. Point the OLTs' trap destination at the box (UDP 1162 by default; redirect 162 to it).
4. For each OLT the core cannot reach, choose the collector under **Reach it through** (Add OLT wizard, or the **Collector** button on the OLT's page; API: `collector_id`). Every poll, sync, backup, discovery and provisioning command of that OLT then runs through the collector.

What stays in the core: the drivers' logic, the decision which commands to run, and the device-command audit. What the collector does: opens SNMP and SSH/Telnet to the OLT and runs the commands it is sent, over a long poll it keeps open to the core ([FC-P10-009](../phase-10/09-remote-collector-polling.md)). The OLT's credentials are sent for each session sealed to the collector's own key, which it creates on first start in `FC_DATA_DIR` and enrolls with the core; it never stores them. Every request it makes is signed with its enrolled signing key as well as carrying the token, so a copied token alone gets nothing ([FC-P10-012](../phase-10/12-collector-keys.md)). Keep the collector on the same release as the core: it runs its own copy of the drivers' CLI rules. A collector that is offline for 3 minutes, revoked, not enrolled or too old to poll makes the OLT's jobs fail at once with that reason.

## 10. External key store (Vault, AWS KMS, Google Cloud KMS, Azure Key Vault)

Instead of keeping `FC_MASTER_KEY` in plain text, let a key management service hold a key that wraps it (FC-P10-014). The value in the environment, file or Secret is then useless without access to the service, the service logs every use, and revoking that access stops new starts. FiberCore asks the service once per process start; device work never waits on it.

1. Create a key in the service and give FiberCore's identity permission to encrypt and decrypt with it (Vault: `update` on `transit/encrypt/<key>` and `transit/decrypt/<key>`; AWS: `kms:Encrypt` and `kms:Decrypt`; Google: `roles/cloudkms.cryptoKeyEncrypterDecrypter`; Azure: the *Key Vault Crypto User* role, or `wrapKey` and `unwrapKey`; the Azure key must be RSA).
2. Set `FC_KMS`, `FC_KMS_KEY` and the service's credentials (table below), then wrap the key you already have: `node server.js kms-wrap < master-key.txt`. It prints `kms:…`.
3. Set that as `FC_MASTER_KEY`, restart, and check the log for `master key unwrapped`. Remove the plain key from the host; keep one offline copy if your policy wants a break-glass key.

| `FC_KMS` | `FC_KMS_KEY` | Credentials (first found is used) |
|---|---|---|
| `vault-transit` | `<key>` or `<mount>/<key>` | `VAULT_ADDR` and one of: `VAULT_TOKEN` or `FC_VAULT_TOKEN_FILE` (e.g. from Vault Agent); `FC_VAULT_ROLE_ID` + `FC_VAULT_SECRET_ID[_FILE]` (AppRole); `FC_VAULT_KUBERNETES_ROLE` (Kubernetes sign-in). Optional `VAULT_NAMESPACE`, `FC_VAULT_AUTH_MOUNT` |
| `aws-kms` | key ARN, key id or `alias/<name>` | `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`; EKS IRSA (`AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`); ECS task role or EKS Pod Identity; EC2 instance role. `AWS_REGION` unless the key is an ARN |
| `gcp-kms` | `projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>` | `GOOGLE_APPLICATION_CREDENTIALS` (a service-account key file), else the metadata server (GKE Workload Identity, Compute Engine, Cloud Run) |
| `azure-keyvault` | `https://<vault>.vault.azure.net/keys/<name>` | `AZURE_TENANT_ID` + `AZURE_CLIENT_ID` + `AZURE_CLIENT_SECRET[_FILE]`; AKS Workload Identity (`AZURE_FEDERATED_TOKEN_FILE`); a managed identity |

Prefer the platform's own identity (IRSA or Pod Identity, GKE or AKS Workload Identity, Vault's Kubernetes sign-in): then FiberCore stores no credential at all. With Helm, annotate the pods' service account (`serviceAccount.create`, `serviceAccount.annotations`; `serviceAccount.automountToken=true` for Vault's Kubernetes sign-in) and put the `FC_KMS…` settings in `env`; the three credentials that can be files go in `secrets.kms` (or `secrets.keys.kms`).

If the service cannot be reached at start, FiberCore retries for about 15 seconds, then exits **69**; if it refuses, FiberCore exits **78** with the service's reason. Running processes are not affected by an outage. `node server.js config` performs the unwrap, so run it once after setting up; `migrate` never needs the service. To rotate FiberCore's key with a key store, `kms-wrap` the new key and follow the [operations manual](operations-manual.md) §4.5 with wrapped values.

## 11. After deployment

- Run through the [Operations manual](operations-manual.md): backups, monitoring, upgrades.
- Read the [Security guide](security-guide.md) checklist before exposing the service.
