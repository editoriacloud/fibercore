# FiberCore collector Helm chart

Installs one FiberCore remote collector ([FC-P10-009](../../../../docs/phase-10/09-remote-collector-polling.md)) in a cluster next to the OLTs. It connects out to the core over HTTPS, relays device sessions for OLTs set to "Reach it through" this collector, and forwards SNMP traps.

```sh
# Register the collector in the core (Administration -> Collectors); the token is shown once.
kubectl -n edge create secret generic collector --from-literal=FC_COLLECTOR_TOKEN='fcc_...'
helm install edge . -n edge --set image.repository=<registry>/fibercore \
  --set coreUrl=https://noc.example.net --set token.existingSecret=collector
kubectl -n edge get svc edge-fibercore-collector-traps   # point the OLTs' trap target here
```

One release is one collector: exactly one pod (`Recreate`), because the core seals device sessions to the key of the one process that registered it. For more sites, install more releases with their own tokens. Keep the image at the core's version.

| Values | What |
|---|---|
| `coreUrl` | The core's address (required) |
| `token.existingSecret`, `token.key` / `token.value` | The collector token, mounted as `FC_COLLECTOR_TOKEN_FILE` |
| `traps.*` | UDP Service for traps, on by default (162 → 1162, `externalTrafficPolicy: Local`) |
| `dataVolume` | Where the session key lives; an `emptyDir` by default (a new pod announces a new key) |
| `env`, `resources`, scheduling, `networkPolicy` | As in the core chart |

Design: [FC-P10-010](../../../../docs/phase-10/10-helm-chart.md) §7.
