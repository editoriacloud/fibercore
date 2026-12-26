# FiberCore OSS — Phase 10 step 12: pinned collector keys

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-012 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed** (D202–D209) |
| Date      | 2026-12-18 |
| Inputs    | FC-P7-001 §8 (collectors: outbound only, credentials encrypted to the collector), FC-P10-009 §4 (the token is the root of trust; mutual authentication left open), P3 (`ops.collector`), FC-P10-010 §7 (collector chart) |
| Artifacts | [`identity.ts`](../../server/src/modules/collector/identity.ts) (key file, signing format), signing helpers in [`crypto.ts`](../../server/src/platform/crypto.ts), changes in the collector [module](../../server/src/modules/collector/index.ts), [agent](../../server/src/modules/collector/agent.ts) and [relay](../../server/src/modules/collector/relay.ts), migration [`350_collector_keys.sql`](../../server/migrations/350_collector_keys.sql), the page [`admin-collectors.tsx`](../../apps/web/src/routes/admin-collectors.tsx), the [collector chart](../../server/deploy/helm/fibercore-collector/), tests in [`module8.test.ts`](../../server/test/module8.test.ts) and [`crypto.test.ts`](../../server/test/crypto.test.ts), the release check in [`verify/e2e.mjs`](../../server/verify/e2e.mjs), the chart check in [`verify-chart.mjs`](../../server/deploy/helm/verify-chart.mjs) and the browser check in [`apps/web/test/e2e.mjs`](../../apps/web/test/e2e.mjs) |

---

## 1. Why this step

A remote collector holds the device credentials of the OLTs it reaches, for the length of each session (FC-P10-009). Until this step, the collector token was its only proof of identity. Whoever held the token could:

- report a key of their own in a heartbeat;
- then receive the credentials of that collector's OLTs, sealed to that key;
- and answer device calls in the collector's place.

FC-P10-009 §4 named the gap: "a stolen collector token alone" should not be enough. This step closes it.

**After this step:**

- A collector enrolls a signing key once. The core pins it, and every later request must be signed with it.
- A copied token, with no key file, gets 401 on every request.
- The holder of a copied token cannot enroll a key of their own. The attempt is refused, shown on the Collectors page and audited.

## 2. Signed requests, not TLS client certificates (D202)

The roadmap called this "mutual TLS". TLS client certificates were weighed first, and rejected because of where FiberCore runs.

**FiberCore never terminates TLS itself** (FC-P7-001):
- on cPanel, Apache ends TLS;
- on a plain server, nginx or Caddy ends it;
- in Kubernetes, the ingress ends it.

A client certificate is checked by whoever ends TLS. To use one, each operator would have to configure that proxy to request it, verify it and forward it in a trusted header. On shared cPanel hosting, that is not possible at all.

**Proof of possession at the application layer** gives the same guarantee through any proxy:

- **The key.** The collector has an Ed25519 private key that never leaves it.
- **The pin.** The core holds the matching public key, pinned at enrollment.
- **The signature.** Every request carries a signature over the endpoint, a timestamp and the exact body. A captured or copied token without the key cannot produce one.
- **The other direction.** The collector authenticates the core through ordinary server TLS. A core with a private CA is trusted through `NODE_EXTRA_CA_CERTS` on the collector.

The token stays as the first factor. A request must pass both checks.

The certificate columns in the Phase 3 table (`cert_fingerprint`, `cert_expires_at`) were never used, and are dropped. So is `enrollment_expires_at`.

**Defence in depth.** Where an operator controls the proxy, it can also require client certificates on `/api/v1/collector/`. The security guide describes this. FiberCore does not depend on it.

## 3. Enrollment (D203)

At every start, the collector calls `POST /collector/enroll` with:
- its token;
- its Ed25519 signing key and its X25519 sealing key;
- a signature by the signing key being enrolled. That proves it holds the private key: a copied public key cannot be enrolled.

The core locks the collector row and decides:

| The core has | Outcome |
|---|---|
| No key | Both keys are pinned, with their fingerprint and `enrolled_at`, together with the collector's capabilities, so the relay never sees an enrolled collector that does not yet say it can poll. The collector is connected. Audited as `collector.enroll` (success). |
| The same keys | Accepted as is. This is every restart. |
| Another key | **409** with `reason: another_key`. The pinned keys stay. The time and fingerprint of the refused key are stored, and the Collectors page shows *Another key refused*. Audited as `collector.enroll` (denied), at most every 10 minutes per collector, since a misconfigured collector retries. |

Further rules:
- Every other collector endpoint answers **401 `not_enrolled`** until a key is pinned.
- The heartbeat no longer carries a key.
- The relay seals device credentials only to the pinned sealing key. A collector that has not enrolled fails a job at once, with "has not enrolled its key". It does not leave the job waiting (D180).

**The fingerprint** is `SHA256:` followed by the base64 SHA-256 of the signing key. The collector logs it at start, `collector-keygen` prints it, and the Collectors page shows it. The administrator compares them once.

## 4. The signature (D204)

```
FC-Signature: t=<unix ms>, s=<base64url Ed25519 signature>

signed text:  fibercore-collector-v1 \n <collector id> \n <endpoint> \n <t> \n <hex SHA-256 of the body bytes>
```

- **The endpoint** is the path after `/api/v1/collector/`, for example `calls/next`. This keeps the signature independent of any path prefix a proxy adds. A signature for one endpoint does not work on another.
- **The body.** The collector module's routes use their own JSON parser, which keeps the raw bytes. The digest is over exactly what was sent, so a proxy or attacker that changes one byte breaks the signature. Prototype-poisoning protection is Fastify's own, unchanged.
- **The time window.** `t` must be within 5 minutes of the core's clock. The core answers a skew with `server_time`. The collector learns its offset from that and from every enrollment and heartbeat answer, so a collector with a wrong clock still works.
- **Replays.** Each process accepts a signature once, from a bounded cache for the 5-minute window.
  - What remains: a request captured off the wire (which needs broken TLS) could be replayed once to another API process within those 5 minutes.
  - Why that gains nothing:
    - results are idempotent;
    - traps are only duplicated;
    - a replayed `calls/next` takes calls whose credentials only the collector's private key opens. The cost is a delay of those calls until they time out, not a leak.
- **Failures** are 401 with one of the reasons `no_signature`, `not_enrolled`, `clock_skew`, `bad_signature` or `replayed`. They are counted in `fc_collector_auth_failures_total`. They are not audited one by one: noise from a misconfigured collector must not fill the audit log. A refused enrollment is audited (§3).

## 5. Replacing a collector, and leaked tokens (D205)

**New token** on the Collectors page (`POST /collectors/{id}/rotate-token`) now also forgets the pinned keys. The collector returns to *Not yet connected*, and the next collector to start with the new token enrolls its keys.

This single action covers both cases:

- **A token may have leaked.** The old token stops working. The real collector, restarted with the new token, enrolls again; usually it re-pins the same key from its file.
- **The machine was replaced.** The new machine starts with the new token and pins its new key.

No separate "re-enroll" endpoint is needed.

The window between issuing a token and the first start is trust on first use, as with any enrollment. The administrator closes it by comparing the fingerprint.

**Revoke** is unchanged: the token is deleted and every request is refused.

## 6. Where the keys live (D206)

| Source | When |
|---|---|
| `FC_COLLECTOR_KEY` or `FC_COLLECTOR_KEY_FILE` | The keys are given, for example as a Kubernetes Secret. Validated when the configuration loads: a bad key makes FiberCore exit 78 and name `collector-keygen`. Nothing is written to disk. |
| `FC_DATA_DIR/collector-key.json` | Otherwise. Created on first start with mode 0600, written to a temporary file and renamed into place. |

- `node server.js collector-keygen` prints a new key as JSON on standard output and its fingerprint on standard error. It needs no configuration.
- A key file from before this step holds only the X25519 pair. It gains a signing pair and keeps its X25519 key.

## 7. Upgrading (D207)

The migration does three things:
- adds the key columns;
- drops the unused certificate columns;
- clears the sealing key that collectors from before this step reported, so no credentials are sealed to a key that was never enrolled.

On the first start after the upgrade, each collector enrolls with its existing token. This is the same trust on first use as for a new collector, and the Collectors page shows the fingerprints to check.

Collectors still on an older version get **401 `no_signature`**. Their OLTs fail fast until the collector is upgraded. Upgrade collectors together with the core; the release notes say so.

## 8. Kubernetes (D208)

In the collector chart, a new pod used to make a new key, which the core accepted. With pinned keys, a new key would be refused, so the key must outlive the pod:

| Values | Effect |
|---|---|
| `collectorKey.existingSecret`, or `collectorKey.value` (the chart then keeps its own Secret) | Recommended. The `collector-keygen` JSON is mounted as `FC_COLLECTOR_KEY_FILE`, and `FC_DATA_DIR` is an `emptyDir`. |
| `persistence.*` (the default) | A 16 MiB `ReadWriteOnce` PVC for `FC_DATA_DIR`, kept on uninstall, so a reinstall with the same token keeps its key. |
| Neither | `helm template` fails and names both options. |

`dataVolume` is removed.

## 9. Web UI and API

- **Collectors page.** A new *Key* column shows the enrolled fingerprint, or *Not enrolled yet*. After a refusal it adds the warning *Another key refused*, with the time and the refused fingerprint, and the advice to issue a new token.
- **Dialogs.** The token dialog asks the administrator to compare fingerprints. The *New token* dialog says that the key is forgotten.
- **API.** New `POST /collector/enroll`, and a documented `FC-Signature` header parameter on the four collector endpoints. `GET /collectors` returns the key fields. The API now serves 225 operations on 155 paths.

## 10. How it was verified (D209)

| Check | What it proves |
|---|---|
| Integration test *keys are pinned at enrollment…* | Every other endpoint is refused before enrollment. Enrolling with a signature by another key is refused. The first enrollment pins and audits; a repeat is accepted. Another key gets 409; the pinned keys and sealing key stay; the refusal is shown and audited once. Refused: a signature by the wrong key, a stale timestamp (with `server_time`), a replay, a changed body, another endpoint's signature. *New token* forgets the keys, kills the old token and lets a new key enroll. |
| Integration test *registration, an agent forwarding a trap* | A real agent enrolls and forwards a trap. The same token without a signature (a stolen token) gets 401 `no_signature`, and the agent's own key signs successfully. |
| Integration test *OLTs … polled through it* | A sync, a queued poll across an agent restart (same key, accepted again) and a connection test, all through an enrolled collector. |
| Unit tests | Ed25519 sign and verify; wrong key, wrong data and wrong key type all fail. The signed text binds the collector, endpoint, time and body. Key-file validation; the file mode is 0600; upgrading an old key file; configured keys are not written. A bad `FC_COLLECTOR_KEY` is a configuration error. |
| Release check (`verify.sh`) | `collector-keygen` from the artefact makes a key, given as `FC_COLLECTOR_KEY_FILE`. The core pins exactly that fingerprint, nothing is written to the data directory, a token-only request gets 401 and is counted in the metric, and the sync runs through the collector. |
| Chart check (`verify.sh` step 4) | The default renders a PVC. Rendering without a key store fails. A key Secret is mounted as `FC_COLLECTOR_KEY_FILE`. The rendered collector pod enrolls, and its key is on the data volume. |
| Browser check `--admin` | A collector enrolls and calls in. Another key with the same token is refused, and the row shows both fingerprints and the warning. *New token* returns it to *Not enrolled yet*, kills the old token and lets a new key enroll. Then revoke. |

**Not covered:** a collector host that is itself compromised. Whoever holds both the token and the key file is the collector. In that case, revoke it and change the passwords of its OLTs, as before (security guide).

### Also fixed in this step: two shutdown races

The release check failed twice in eleven full runs, in checks that stop the server with SIGTERM. Neither failure came from collector code. A loop that started three API processes and sent SIGTERM at varied moments after they reported ready reproduced both: a crash in 1 run of 10, and once a 32-second hang.

1. **The supervisor of several API processes** (`FC_API_PROCESSES`, FC-P10-008):
   - **The bug.** When one API child exited during shutdown, the supervisor sent the new port list to the others, which were exiting too. That IPC write could fail with `EPIPE`, and with no error listener on the worker the supervisor crashed and exited 1.
   - **The fix.** No port broadcast while stopping, and an IPC error now logs a warning.
2. **Every process:**
   - **The bug.** `/health/ready` answered before the SIGTERM handler was registered: services and start-up notices ran in between. A SIGTERM in that window got the default kill instead of a graceful stop.
   - **The fix.** The graceful shutdown is registered as soon as the server listens. Start-up stops starting further services once draining, and shutdown ends with `process.exit`, so a half-started service cannot hold the process open.

After the fixes, the loop exited 0 in 40 of 40 runs (the slowest stop took 45 ms). The release check now also sends SIGTERM to three API processes the moment they are ready, five times, and requires exit 0 each time.

## 11. Decisions

| ID | Decision |
|---|---|
| D202 | A collector proves its identity with an Ed25519 key pinned by the core and a signature on every request, in addition to its token; not with TLS client certificates, which end at the TLS-terminating proxy FiberCore always runs behind (cPanel, nginx, Caddy, an ingress). The unused certificate columns are dropped. Proxy-level client certificates remain an optional extra. |
| D203 | A collector enrolls its signing and sealing keys at every start with its token, signed by the key being enrolled. The first enrollment pins both; the same keys are accepted again; another key is refused (409), recorded on the collector, shown and audited at most every 10 minutes. Other endpoints answer `not_enrolled` until a key is pinned, credentials are sealed only to a pinned key, and the heartbeat no longer carries a key. |
| D204 | The `FC-Signature` header signs `fibercore-collector-v1`, the collector ID, the endpoint name, a millisecond timestamp and the SHA-256 of the exact body bytes (kept by a JSON parser scoped to the collector routes). It must be within 5 minutes, and is accepted once per process. Failures are 401 with a reason, counted in `fc_collector_auth_failures_total`; the collector learns the core's clock from its answers. |
| D205 | *New token* also forgets the pinned keys, so the next collector to start with it enrolls its own. That is the one action for a leaked token and for a replaced machine. Fingerprints are shown at start, by `collector-keygen` and on the Collectors page for comparison. |
| D206 | Keys come from `FC_COLLECTOR_KEY[_FILE]` (validated at configuration load, exit 78) or `FC_DATA_DIR/collector-key.json` (0600, atomic write). `collector-keygen` makes a key and prints its fingerprint. An older key file keeps its X25519 key and gains a signing key. |
| D207 | On upgrade, the sealing keys reported by older collectors are cleared and each collector enrolls on its first start of this version. Older collectors are refused (`no_signature`) and their OLTs fail fast until upgraded. |
| D208 | The collector chart keeps the key across restarts: `collectorKey` (a Secret from `collector-keygen`, recommended) or `persistence` (a 16 MiB PVC, the default, kept on uninstall). Rendering fails with neither. `dataVolume` is removed. |
| D209 | Pinned keys are verified by integration tests of every refusal, unit tests, the release check with a key from `collector-keygen` and a token-only request, the chart check, and the browser check. A compromised collector host remains out of scope: revoke it and change its OLTs' passwords. |
