# FiberCore OSS — Security Guide

| Field | Value |
|---|---|
| Document | FC-GUIDE-SEC |
| Applies to | 0.9.0-dev |
| Audience | Operators who deploy FiberCore, administrators, security reviewers |
| Design background | SRS NFR-SEC-* ([FC-P2-001](../phase-2/01-software-requirements-specification.md)), [FC-P7-001 §11, §13](../phase-7/01-deployment-design.md), [FC-P8-002 IAM](../phase-8/02-iam.md), [FC-P8-003 Audit](../phase-8/03-audit.md) |

FiberCore holds the keys to your access network: OLT credentials and the power to disconnect every customer. This guide describes what protects them, what you must do yourself, and how to report a problem.

---

## 1. Deployment checklist

| # | Do this | Why |
|---|---|---|
| 1 | Serve only over **HTTPS** through a reverse proxy; set `FC_PUBLIC_URL=https://…` and `FC_TRUST_PROXY=true` | Tokens and passwords travel in requests. HSTS is sent when the proxy reports https; `http://` public URLs are refused in production |
| 2 | Connect to PostgreSQL as a **non-superuser owner** | Superusers bypass row-level security. FiberCore refuses a superuser in production |
| 3 | Keep `FC_MASTER_KEY` in a file readable only by the service (`FC_MASTER_KEY_FILE`, mode 0400/0440) and **back it up offline**, apart from database backups | It encrypts OLT credentials, webhook secrets, TOTP seeds, signing keys and database backups |
| 4 | Put secrets in `*_FILE` variables or the platform's secret store, never in the repository | `.env` files get copied around |
| 5 | Protect `/metrics` with `FC_METRICS_TOKEN` or keep it off the public proxy | It reveals internal counters |
| 6 | Keep OLT management interfaces off the internet. Reach them from the FiberCore host or a collector inside the network | OLT CLIs are rarely hardened |
| 7 | Prefer **SSH** to Telnet. Telnet is only used for OLTs that list it and is shown as insecure | Telnet sends passwords in clear text |
| 8 | Require **two-step sign-in** for administrators and engineers (Users → Must use two-step sign-in) | Passwords leak |
| 9 | Give API keys **minimal scopes, allowed addresses and an expiry** | A leaked key is limited to what it can do and where from |
| 10 | Run `node server.js audit-verify` on a schedule and alert on failure | Detects tampering with the audit log |
| 11 | Back up, and practise restores ([Operations manual](operations-manual.md) §3–4) | Ransomware and mistakes |
| 12 | Update FiberCore and Node.js regularly | Bundled dependencies are fixed by new releases |
| 13 | On Kubernetes, keep the Helm chart's defaults: non-root, read-only root file system, no capabilities, no service-account token, secrets as files. Give the master key through `secrets.existingSecret` (External Secrets, Vault), and enable `networkPolicy` | A compromised pod then has little to use, and the master key never sits in Helm values or release history |

## 2. How FiberCore protects data

### 2.1 Tenant isolation

Every tenant-owned table has PostgreSQL **row-level security, forced**, keyed on a per-transaction tenant setting. Application code runs every request inside `db.tenant(tenantId, …)`. A missing `WHERE tenant_id` cannot leak another tenant's rows, because the database itself filters them. The test suite checks this.

### 2.2 Secrets at rest

- **Envelope encryption:** each secret has its own data key (AES-256-GCM), wrapped by the master key. The ciphertext is bound to its owner (e.g. `olt:<id>:password`), so a value copied into another row does not decrypt. Only `node:crypto` is used.
- **User passwords:** scrypt (N = 2¹⁷, r = 8, p = 1), parameters stored in each hash so they can be raised later. Password rules: 12–1024 characters, not a common password, not containing the email name.
- **API keys:** `fc_live_<id>_<secret>`; only a hash of the secret is stored. The full key is shown once.
- **Database backups:** encrypted with AES-256-GCM under a key sealed by the master key.
- **Master-key rotation:** `FC_MASTER_KEY_PREVIOUS` plus `node server.js rotate-key` re-wraps every stored secret and backup header under a new key while FiberCore runs; `key-status --check` confirms nothing is left before the old key is removed ([Operations manual](operations-manual.md) §4.5, FC-P10-013).
- **External key stores:** with `FC_KMS` (HashiCorp Vault Transit, AWS KMS, Google Cloud KMS or Azure Key Vault), `FC_MASTER_KEY` holds the master key wrapped by the service (`kms:…`), useless without access to it. FiberCore unwraps it once per process start, using workload identity where the platform has it, so no credential needs storing; the service logs every unwrap, and revoking access stops new starts ([Deployment guide](deployment-guide.md) §10, FC-P10-014).

### 2.3 Authentication and sessions

| Control | Value |
|---|---|
| Access tokens | EdDSA (Ed25519) JWTs, **15 minutes**. Signing keys rotate every 90 days; public keys at the JWKS endpoint |
| Refresh | An HttpOnly cookie (`fc_refresh`), 14 days, rotated on every use. Reuse of an old refresh token (theft) ends the whole session family |
| Two-step sign-in | TOTP (RFC 6238, 6 digits, 30 s), recovery codes shown once; at most 5 code attempts per sign-in |
| Single sign-on | OpenID Connect, authorization code with PKCE (S256), `state` and `nonce`; the sign-in is single use, expires in 10 minutes and is bound to the browser that started it. ID tokens are verified (RS/PS/ES 256–512 or EdDSA; never `none` or HMAC), with issuer, audience, expiry and nonce checks. The client secret is sealed with the master key. Users are linked by the provider's subject, or once by a verified email in the same organisation. Tokens carry `amr: ["sso"]`, plus `mfa` after a second factor |
| Lockout | After 5 wrong passwords: 1 minute, doubling up to 60 minutes |
| Rate limits | Sign-in per IP and per account; refresh per IP; a bounded queue for password hashing (answers `429` with `Retry-After`) |
| API keys | Scopes, allowed CIDR blocks, expiry, revocation; usage recorded |
| Session control | Users see and end their sessions; administrators can sign a user out everywhere |
| Remote collectors | A token **and** an Ed25519 key pinned at the collector's first connection: every request is signed over the endpoint, a timestamp (±5 minutes) and the body's SHA-256, and a signature is accepted once. Another key with the same token is refused, shown on the Collectors page and audited. Device credentials are sealed to the collector's enrolled X25519 key. Where you control the proxy, you can also require TLS client certificates on `/api/v1/collector/` (nginx `ssl_verify_client`); FiberCore does not depend on it (FC-P10-012) |

### 2.4 Authorization

Every API route declares exactly one permission (or `public`/`authenticated`); the contract test fails a route without one. Roles are sets of permissions, assignable per tenant, site or OLT. Built-in roles are rebuilt from code at every start, so upgrades never leave them stale. A user can only grant permissions they hold.

### 2.5 Device safety

- **No command injection:** every value that reaches an OLT command passes a typed validator (`vlan()`, `serial()`, `ident()` …) and becomes a `SafeToken`. The `cmd` template accepts nothing else, so string concatenation into a command does not compile (driver SDK, D32).
- **Plans, not scripts:** device changes are planned, previewed, executed one writer per OLT, verified by reading back, and rolled back on failure.
- **SSH host keys:** trusted on first use, then strict. A changed key stops the job (`host_key_mismatch`) until an administrator clears it.
- **Raw CLI** (`olt:cli`) is a separate permission and every command is audited.
- Device secrets are redacted from job logs and the audit log.

### 2.6 Web and API hardening

- Strict **Content-Security-Policy** on the UI (no inline script or style), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, HSTS over https.
- JSON schemas on every request with `additionalProperties: false`; unknown fields are rejected.
- Errors are RFC 9457 problem documents; stack traces are never returned.
- Optimistic concurrency (`If-Match`) prevents lost updates.
- Logs redact `authorization`, cookies and API keys.

### 2.7 Webhooks

- Signed with HMAC-SHA256: `fibercore-signature: t=<unix>,v1=<hex>` over `"<t>.<body>"`; during a secret rotation two `v1` values are sent.
- **SSRF guard:** the target host is resolved on every attempt and each address is checked. Link-local (including cloud metadata `169.254.0.0/16`), multicast and unspecified addresses are always refused; private ranges (10/8, 172.16/12, 192.168/16, loopback, CGNAT 100.64/10) only with "allow private address". URLs must not contain credentials; plain http only when allowed.

### 2.8 Audit

Every change and device action is written in the same transaction as the change. Entries form a per-tenant **hash chain** that is sealed periodically; `audit-verify` and the UI's **Verify chain** detect any altered or deleted entry. The audit tables are append-only (updates and deletes are refused by triggers). Stock movements are immutable in the same way.

## 3. Driver trust

Drivers run inside the FiberCore process with full trust. This release only loads the **bundled** drivers, which are built and tested with the release. There is no downloading of code at runtime. Installing third-party drivers with integrity pinning is designed (D36) but not built; see the [Plugin guide](plugin-guide.md).

## 4. Known limits

| Limit | Mitigation |
|---|---|
| The master key is in each running process's memory, also with an external key store (it is unwrapped once at start, FC-P10-014 §2) | Treat a compromised host as a compromised key: revoke its access in the key store and rotate. Rotate on a schedule too, and when someone who could read the key leaves ([Operations manual](operations-manual.md) §4.5). After a suspected leak, rotate and also change the OLT passwords and webhook secrets |
| Single sign-on is OpenID Connect only; there is no SAML | Providers that speak only SAML connect through a broker such as Keycloak (FC-P10-011 §2) |
| Signing out of FiberCore does not sign out of the identity provider | Ending the provider session is the provider's job; disabling a user in FiberCore ends their FiberCore sessions at once |
| A collector is as trusted as the machine it runs on: whoever holds both its token and its key file (the whole host) is the collector, and receives the credentials of its OLTs. A token alone is refused (FC-P10-012) | Keep it in a file readable only by the collector; if a collector is lost, revoke it in the core (Administration → Collectors) and change the passwords of its OLTs |
| SNMP v2c communities are clear text on the wire | Use SNMPv3 where the OLT supports it; keep management traffic in a management VLAN |

## 5. Reporting a vulnerability

Do not open a public issue. Contact the maintainers privately through the repository's security advisory feature ("Report a vulnerability" on GitHub), with the version, the steps to reproduce and the impact.
