# FiberCore OSS — Administrator Manual

| Field | Value |
|---|---|
| Document | FC-GUIDE-ADM |
| Applies to | 0.9.0-dev |
| Audience | Tenant administrators: the people who set FiberCore up for their organisation |
| See also | [User manual](user-manual.md), [Operations manual](operations-manual.md) (the server side), [Security guide](security-guide.md) |

Administration happens in the web UI (Administration group in the sidebar) or through the API with the same permissions. Every change described here is written to the **audit log**.

---

## 1. Concepts

| Term | Meaning |
|---|---|
| Tenant | Your organisation. All data is isolated per tenant in the database (row-level security). A FiberCore server can hold several tenants |
| Site | A place: a central office, a POP, a cabinet. OLTs belong to sites |
| Role | A named set of permissions. Built-in roles are kept up to date by FiberCore; you can add custom roles |
| Scope | A role is given organisation-wide or limited to a site or an OLT |
| Job | Any action on a device. Runs in the background with steps, rollback and an audit trail |
| Driver | The vendor-specific part that speaks to an OLT. It declares what it can do (capabilities) |

## 2. First steps after installation

1. **Complete setup** (the first page after installation): setup token from the server log, organisation name, first administrator. See the [Deployment guide](deployment-guide.md) §4.
2. **Turn on two-step sign-in** for yourself (My account).
3. **Add an OLT:** OLTs → **Add OLT**. Four steps:
   1. *Connection:* name, address, SSH or Telnet and port, credentials (new, or a saved credential set).
   2. *Detect:* FiberCore connects and shows the driver, model, firmware, how sure it is, and the OLT's SSH host key. You cannot continue until a driver recognises the OLT.
   3. *Capabilities:* what this driver can and cannot do on this OLT.
   4. *Create:* saves the OLT, then syncs and **imports the ONUs already on it**. Then run discovery or go to Unconfigured ONUs.

   Nothing is saved before step 4. An OLT that only answers SNMP can still be added with the generic driver (identity and uptime only).
   **Driver settings** (OLT page → Driver settings) holds options the driver declares; the form shows only what the OLT's driver offers and refuses invalid values. On ZTE, `default_onu_type` (e.g. `ZTE-F660`) is the ONU type used when an ONU's model does not name one; ZTE refuses to register an ONU without a type.
4. **Create service templates** (Service templates → New): OLT line and service profiles (suggested from the OLT's own profiles), VLANs and services. On ZTE OLTs the line profile is the T-CONT (bandwidth) profile, and the service profile is not used: the ONU type sets the ports.
5. **Optional: auto-authorization rules** (Service templates → Rules): match serial prefixes (e.g. `HWTC`), model globs (e.g. `EG8145*`) and OLTs to a template. Lowest priority number first; first match wins. The live test shows which of the last 50 discovered ONUs a rule would match before you save it.
6. **Add users** (§3) and, if you integrate other systems, **API keys** (§4) and **webhooks** (§5).
7. **Check alarm thresholds** (§6).
8. **Document the fibre network** as you go (Fibre network, Map) and set up **Stock** warehouses and technicians.

## 3. Users and roles

**Administration → Users and roles.**

- **Add user:** name, email, temporary password, "must change password at first sign-in" (on by default), "must set up two-step sign-in", roles. Give the temporary password to the person by a separate channel.
- **Manage** a user: roles, two-step requirement, **Reset password**, **Sign out everywhere**, **Remove two-step sign-in** (lost phone: they set it up again at next sign-in), **Disable/Enable**. Disabling signs the user out at once; their API keys keep working until revoked.
- You cannot change your own roles or disable yourself.

Built-in roles:

| Role | For |
|---|---|
| Platform administrator | Everything, including platform operations (driver management) |
| Tenant administrator | Everything within the tenant |
| Network engineer | OLTs, templates, configuration, ODN, stock and the whole ONU lifecycle, raw CLI |
| NOC operator | Read everything; acknowledge and clear alarms; diagnostics, ONU reboot, OLT sync |
| Provisioning agent | Discover, authorize and manage ONUs |
| Field technician | ONU read, diagnostics, reboot and authorize; ODN edit; stock read |
| Storekeeper | Warehouses, technicians and stock movements |
| Planner | ODN/GIS editing, reports, stock read |
| Auditor | Read-only, plus the audit log |
| Reseller | ONU lifecycle within delegated resources |
| Integration | A template for API keys: ONU lifecycle, reads and webhooks |

**Custom roles** (Roles tab): permissions are grouped by area with a description each. You can only grant permissions you hold. A role still assigned cannot be deleted. Scoped assignments (a role for one site or one OLT) are made through the API (`roles: [{ role_key, scope_type, scope_id }]`) and shown in the UI.

Principle: give each person the smallest role that lets them work. Raw CLI (`olt:cli`) and configuration restore are powerful; keep them to network engineers.

## 4. API keys

**Administration → API keys → New API key.**

- **Name** it after the system that uses it ("Billing", "Grafana").
- **Scopes:** start from a preset ("Billing / CRM", "Monitoring (read-only)") or pick areas or single permissions. An area box grants `area:*`, including permissions added in later versions.
- **Allowed addresses:** IP or CIDR blocks the key may be used from. Use them.
- **Expiry date**, and **live** or **test**.
- The secret (`fc_live_…`) is **shown once**. Store it in the other system's secret store.
- **Revoke** (type the key's name) the moment a key leaks or a system is retired.

## 5. Webhooks

Webhooks push events (ONU online/offline, signal low, provisioning finished, alarms, incidents, stock moved …) to other systems.

**Administration → Webhooks → New webhook:** name, https URL, events (by family; `onu.*` means all ONU events including future ones), optional OLT filter, timeout. "Allow http" and "allow private address" exist for internal receivers and need `tenant:update`.

- The **signing secret** is shown once. Receivers must check the `fibercore-signature` header (see the [Plugin and integration guide](plugin-guide.md) §3).
- **Deliveries:** every attempt with status, headers and a body excerpt; **Send test event**; **Redeliver**.
- Failed deliveries are retried with back-off for 24 hours; then the endpoint is **disabled** and a `webhook.disabled` event is sent. Fix the receiver and **Resume**.
- **Rotate signing secret** keeps the old one valid for 24 hours so receivers can switch without losing events.

## 6. Remote collectors

**Administration → Collectors** lists the collectors: small FiberCore installations inside your network that forward SNMP traps and reach OLTs the server cannot (they connect out to the server; nothing needs to reach them). It shows whether each is connected, its **key** (the fingerprint of the key it enrolled), what it can do (traps, polling), its host and version, and when it was last heard from.

- **New collector:** a name (where it runs). The **token** is shown once, with how to start the collector; the server operator installs it ([Deployment guide](deployment-guide.md) §9).
- **The key.** On its first connection the collector enrolls a key, and from then on every request it makes is signed with it, so its token alone is not enough ([FC-P10-012](../phase-10/12-collector-keys.md)). Check once that the fingerprint shown matches the one in the collector's log (or the one `collector-keygen` printed).
- **Another key refused** means something started with this collector's token but a different key. It was refused, and the audit log has a `collector.enroll` entry. If you did not just replace the collector's machine, treat the token as leaked: issue a new one.
- **New token** replaces the token (the old one stops at once) and forgets the enrolled key: the next collector to start with the new token enrolls its own. Use it when a token may have leaked or the collector moved to a new machine. On a revoked collector the same button is **Enable** and issues a token. **Revoke** stops it at once.
- To manage an OLT through a collector, choose it under **Reach it through** when adding the OLT, or with **Collector** on the OLT's page. Polls, syncs, backups and provisioning of that OLT then run through it; the commands still appear in the audit log. If the collector is offline or revoked, that OLT's jobs fail at once and say why.

## 7. Single sign-on

**Administration → Single sign-on** (permission *Configure single sign-on*, held by tenant administrators) connects FiberCore to your organisation's identity provider through **OpenID Connect**: Microsoft Entra ID (Azure AD), Google Workspace, Keycloak, Okta, Authentik and others. People then sign in there, with the provider's own password rules and second factor.

1. At the provider, register a **web application** (confidential client) with the redirect URI shown at the top of the page: `https://<your FiberCore address>/api/v1/auth/sso/callback`. The server needs `FC_PUBLIC_URL` for it ([Deployment guide](deployment-guide.md) §3).
2. **Add provider:** a name (on the sign-in button), a short name, the **issuer URL**, the client ID and secret. Examples of issuers: `https://login.microsoftonline.com/<tenant id>/v2.0`, `https://accounts.google.com`, `https://sso.example.net/realms/<realm>` (Keycloak), `https://<org>.okta.com`.
3. **Test** fetches the provider's settings and signing keys and says what is wrong if it cannot.

How people get in:

| Setting | Effect |
|---|---|
| **Email domains** | Someone who chooses *Use single sign-on* and enters an email in these domains is sent to this provider. A domain belongs to one provider |
| **Show a button on the sign-in page** | A *Sign in with …* button |
| An existing user | Linked at the first sign-in when the provider says the email is **verified**. Microsoft Entra ID does not say so: turn on **Trust the provider's email addresses** for it. An email that belongs to another organisation in FiberCore is never linked |
| **Create a user at the first sign-in** | New people get an account; they need a role, from the **default role** or the group mappings |
| **Group mappings** | Each group at the provider gives a role. With mappings, **the provider decides the roles at every sign-in**: a change of group takes effect at the next sign-in, and people in none of the groups are refused. Without mappings, roles are managed in FiberCore. The groups come from the claim named in **Groups claim** (`groups` for Entra ID and Okta; `realm_access.roles` for Keycloak realm roles) |
| **Linked users cannot sign in with a password** | While the provider is enabled, its users must use it. If the provider breaks, disable it here, or run `node server.js sso-disable <short name>` on the server: passwords work again |

Two-step sign-in: if the provider reports that the person used a second factor, FiberCore does not ask again. Otherwise a user who has set up an authenticator app in FiberCore is asked for its code, and **Must use two-step sign-in** applies as for passwords.

A refused sign-in shows the person a short reason; the details (which claim, which group) are in the audit log as `auth.sso.login`. **Delete** keeps the linked users and their roles, but they can then only sign in with a password: reset it for those who never had one.

## 8. Alarm settings and maintenance

**Administration → Alarm settings.**

- **Optical thresholds:** built-in defaults, your network-wide values, and per-OLT overrides, each with warning, critical and hysteresis (so an ONU at the edge does not flap). The page explains the order of precedence.
- **Maintenance windows:** choose OLTs and a time range, optionally silence notifications and webhooks. Cancel a planned window or end a running one early.

## 9. Audit log

**Administration → Audit log.** Every change and every device command, with who, when, from where and what changed. Filter by action (`onu.*`), outcome, actor type and dates. Each entry shows its place in a **hash chain**: **Verify chain** proves nothing was altered or removed. **Export CSV/JSON** exports exactly what the filters show. Auditors can read it but not change anything.

## 10. Configuration backups of OLTs

FiberCore backs up each OLT's running configuration every 24 hours by default (the server operator sets the interval) and whenever you press **Back up config**. OLT → **Config backups** compares snapshots and shows what changed and when. Restoring a configuration to the device is not offered in this release; use the downloaded `.cfg` with the vendor's tools if needed.

## 11. When something goes wrong

| Problem | Where to look |
|---|---|
| An action failed | Jobs → open the job: each step, the command and the device's answer, and the rollback |
| An OLT is unreachable | Alarms; Jobs (the last sync). After a board or controller swap the SSH host key changes and FiberCore refuses to connect until the stored key is cleared (`DELETE /api/v1/olts/{id}/ssh-host-key`) |
| A user cannot sign in | Users → Manage: reset password, remove two-step sign-in. Server side: `node server.js reset-password <email>` |
| A webhook stopped | Webhooks → Deliveries |
| Someone changed something | Audit log |
