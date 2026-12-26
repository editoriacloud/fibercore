# FiberCore collector Helm chart

Installs one FiberCore remote collector ([FC-P10-009](../../../../docs/phase-10/09-remote-collector-polling.md)) in a cluster next to the OLTs. It connects out to the core over HTTPS, relays device sessions for OLTs set to "Reach it through" this collector, and forwards SNMP traps.

```sh
# Register the collector in the core (Administration -> Collectors); the token is shown once.
kubectl -n edge create secret generic collector --from-literal=FC_COLLECTOR_TOKEN='fcc_...'
# Its keys (FC-P10-012): the core pins them at the first connection. Note the fingerprint printed.
docker run --rm <registry>/fibercore node server.js collector-keygen > key.json
kubectl -n edge create secret generic collector-key --from-file=FC_COLLECTOR_KEY=key.json && shred -u key.json
helm install edge . -n edge --set image.repository=<registry>/fibercore \
  --set coreUrl=https://noc.example.net --set token.existingSecret=collector --set collectorKey.existingSecret=collector-key
kubectl -n edge get svc edge-fibercore-collector-traps   # point the OLTs' trap target here
```

One release is one collector: exactly one pod (`Recreate`), because the core relays device sessions to the one process that holds the enrolled key. For more sites, install more releases with their own tokens. Keep the image at the core's version.

| Values | What |
|---|---|
| `coreUrl` | The core's address (required) |
| `token.existingSecret`, `token.key` / `token.value` | The collector token, mounted as `FC_COLLECTOR_TOKEN_FILE` |
| `traps.*` | UDP Service for traps, on by default (162 → 1162, `externalTrafficPolicy: Local`) |
| `collectorKey.existingSecret`, `collectorKey.key` / `collectorKey.value` | The collector's keys from `collector-keygen`, mounted as `FC_COLLECTOR_KEY_FILE` (recommended) |
| `persistence.*` | Without `collectorKey`: a 16 MiB volume for `FC_DATA_DIR`, where the collector keeps the keys it made (kept on uninstall). Rendering fails if neither is set, because a new key at every restart would be refused |
| `env`, `resources`, scheduling, `networkPolicy` | As in the core chart |

Compare the fingerprint in Administration → Collectors with the one `collector-keygen` printed (or the collector's first log line). To move the collector to new keys, issue a new token in the core; the next collector to start with it enrolls its keys.

Design: [FC-P10-010](../../../../docs/phase-10/10-helm-chart.md) §7 and [FC-P10-012](../../../../docs/phase-10/12-collector-keys.md).
