# FiberCore Helm chart

Installs the FiberCore core (API, UI, workers, pollers, scheduler) on Kubernetes 1.29+. PostgreSQL 15+ stays outside the chart; its app role must not be a superuser.

```sh
kubectl create namespace fibercore
kubectl -n fibercore create secret generic fibercore \
  --from-literal=DATABASE_URL='postgres://fibercore:<password>@db:5432/fibercore' \
  --from-literal=FC_MASTER_KEY="$(docker run --rm <registry>/fibercore:<tag> node server.js keygen)"
helm install fc . -n fibercore --set image.repository=<registry>/fibercore \
  --set secrets.existingSecret=fibercore --set publicUrl=https://noc.example.net
helm test fc -n fibercore
kubectl -n fibercore exec deploy/fc-fibercore-api -- node server.js setup-token
```

Back up `FC_MASTER_KEY` outside the cluster: the chart never generates it.

| Values | What |
|---|---|
| `image.*` | The FiberCore image (`server/deploy/Dockerfile`); the tag defaults to the chart's appVersion |
| `publicUrl`, `tier`, `trustProxy`, `logLevel`, `env` | Configuration (deployment guide §3); secrets are refused in `env` |
| `secrets.existingSecret` + `secrets.keys.*` | Your Secret and its key names; or `secrets.databaseUrl`, `secrets.masterKey`, … for a Secret the chart creates and keeps on uninstall. `masterKeyPrevious` only while rotating the master key (operations manual §4.5) |
| `serviceAccount.*`, `secrets.kms` | An external key store for the master key (deployment guide §10): annotations for EKS IRSA, GKE or AKS Workload Identity, `automountToken` for Vault's Kubernetes sign-in, and the Vault or Azure credential files when there is no workload identity. Defaults: the namespace's default account, no token |
| `migrations.mode` | `job` (a hook Job before install and upgrade; pods wait for the schema) or `start` (pods migrate themselves; for tools without Helm hooks) |
| `workloads.<name>` | One Deployment each: `roles`, `replicas`, `apiProcesses`, `workerConcurrency`, `resources`, `env`, scheduling, `dataVolume` |
| `service`, `ingress` | HTTP; see the affinity note in `values.yaml` for several api pods |
| `traps` | UDP Service for SNMP traps to the poller workload (`externalTrafficPolicy: Local`) |
| `networkPolicy`, `podDisruptionBudget`, `autoscaling.api`, `serviceMonitor` | Optional hardening, availability, autoscaling, Prometheus Operator |

Design and decisions: [FC-P10-010](../../../../docs/phase-10/10-helm-chart.md). Guide: [deployment guide §8](../../../../docs/guides/deployment-guide.md#8-kubernetes-helm). Remote collectors: [`../fibercore-collector`](../fibercore-collector/).
