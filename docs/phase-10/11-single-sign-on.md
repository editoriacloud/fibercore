# FiberCore OSS — Phase 10 step 11: single sign-on through OpenID Connect

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-011 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Proposed** (D193–D201) |
| Date      | 2026-12-18 |
| Inputs    | FR-IAM-009 (SSO through OIDC with IdP groups mapped to roles), P3 (`iam.user.external_idp_subject`), P4 §4 (sign-in, tokens, cookies), FC-P8-002 (IAM module), D40 (escalation rule) |
| Artifacts | [`oidc.ts`](../../server/src/modules/iam/oidc.ts) (relying party), [`sso.ts`](../../server/src/modules/iam/sso.ts) (flow, linking, roles), [`routes-sso.ts`](../../server/src/modules/iam/routes-sso.ts), [`assignments.ts`](../../server/src/modules/iam/assignments.ts), changes in [`auth.ts`](../../server/src/modules/iam/auth.ts), migration [`340_sso.sql`](../../server/migrations/340_sso.sql), the web pages [`auth.tsx`](../../apps/web/src/routes/auth.tsx) and [`admin-sso.tsx`](../../apps/web/src/routes/admin-sso.tsx), the test provider [`oidc-idp.mjs`](../../server/test/helpers/oidc-idp.mjs), tests in [`sso.test.ts`](../../server/test/sso.test.ts), the release check in [`verify/e2e.mjs`](../../server/verify/e2e.mjs) and the browser check `--sso` in [`apps/web/test/e2e.mjs`](../../apps/web/test/e2e.mjs) |

---

## 1. Why this step

ISPs with more than a handful of staff already manage identities in one place, for example:

- Microsoft Entra ID with Microsoft 365;
- Google Workspace;
- Keycloak in front of their LDAP.

A separate FiberCore password per engineer has costs:

- one more password to forget;
- one more account to remember to close when someone leaves;
- a second-factor policy that the security team does not control.

FR-IAM-009 asks for single sign-on through OIDC, with the IdP's groups mapped to FiberCore roles. This step delivers it: people sign in at their provider, and their groups decide what they can do.

## 2. Protocol and scope (D193)

**OpenID Connect only, as a confidential client.** FiberCore uses the authorization-code flow with PKCE (S256), `state` and `nonce`. It is the flow every current provider supports, and it is what OAuth 2.0 Security BCP (RFC 9700) recommends.

**Not built: SAML.** The SRS asks for OIDC. Every provider an ISP is likely to use speaks OIDC: Entra ID, Google, Okta, Keycloak, Authentik, ADFS 2019+, JumpCloud. SAML would need XML canonicalisation and signature checking, the source of most SSO vulnerabilities of the last decade, for no extra reach. A provider that speaks only SAML connects through a broker such as Keycloak, which turns SAML into OIDC.

**No new dependency.** The relying party is about 200 lines on `node:crypto` ([`oidc.ts`](../../server/src/modules/iam/oidc.ts)). It covers:

- discovery and the JWKS;
- the code exchange (`client_secret_basic`, `client_secret_post`, or a public client with PKCE alone);
- userinfo;
- ID-token verification.

The single-file artefact stays free of native add-ons, and the code a security review has to read is small.

**ID tokens.** These signature algorithms are accepted: RS256/384/512, PS256/384/512, ES256/384/512 and EdDSA. `none` and the HMAC algorithms are refused: with HMAC the client secret would be the key, which proves nothing about the provider. The checks follow OIDC Core §3.1.3.7:

- issuer equal to the discovered issuer;
- audience contains the client ID, and `azp` when there are several audiences;
- `exp`, `iat` and `nbf` with 2 minutes of clock skew;
- the nonce of this sign-in;
- a non-empty subject.

**Fetching from the provider.**
- Discovery and keys are cached for 10 minutes.
- An unknown key ID triggers one refetch, at most once a minute, so a key rotation is picked up and forged tokens cannot make FiberCore hammer the provider.
- Fetches time out after 10 s, refuse redirects, and are capped at 512 KiB.
- Provider URLs must be `https://`; `http://` is allowed only to localhost, for a development Keycloak.

## 3. Providers and the flow (D194, D195)

**Providers are per tenant** (`iam.identity_provider`, row-level security like every tenant table):
- Each has a **key** that is unique across tenants, because it appears in the sign-in URL `/api/v1/auth/sso/<key>/start`.
- The client secret is sealed with the master key, bound to the row (AES-256-GCM, as for OLT credentials), and is never returned.

**One callback URL for all providers:** `<FC_PUBLIC_URL>/api/v1/auth/sso/callback`. FiberCore finds the provider from the sign-in's `state`. The administrator registers one address, and it never changes when a provider is renamed. Without `FC_PUBLIC_URL`, single sign-on refuses to start and says why. Deriving the address from request headers would let a misconfigured proxy decide where codes are sent.

**The flow (D195)**

```
GET /auth/sso/<key>/start?return_to=/alarms
   → a row in iam.sso_login: SHA-256 of state, browser secret, nonce, PKCE verifier, return_to; expires in 10 minutes
   → Set-Cookie fc_sso=<browser secret>; Path=/api/v1/auth/sso; HttpOnly; SameSite=Lax; Max-Age=600
   → 302 to the provider (client_id, redirect_uri, scope, state, nonce, code_challenge, login_hint)
GET /auth/sso/callback?code&state
   → the row is DELETEd (single use); it must not be expired, and the cookie must match it
   → code exchange with the verifier; ID token verified; userinfo if email or groups are missing
   → user found, linked or created (§4); roles synced (§5); second factor decided (§6)
   → 302 to return_to with the refresh cookie, or to /#sso_mfa=<challenge>, or to /?sso_error=<code>
```

The sign-in state is kept server-side, in PostgreSQL, rather than in a signed cookie. Any API process can then finish a sign-in that another one started: the `FC_API_PROCESSES` supervisor, several pods. The row is also gone after one use, which a cookie cannot promise.

The **browser binding** stops login CSRF: someone who sends a victim the attacker's own `code` and `state` cannot sign the victim into the attacker's account, because the victim's browser lacks the matching `fc_sso` cookie. `SameSite=Lax` is needed for the cookie to come back on the provider's top-level redirect. `return_to` accepts only a path inside FiberCore, never `//host` or a URL, so the flow cannot be used as an open redirect.

An hourly `iam.purge` task deletes sign-ins that were never finished, and second-factor steps more than a day old. Until now the latter were never cleaned up.

## 4. Who the person is (D196)

In this order:

1. **The provider's subject.** `iam.user.idp_id` plus `external_idp_subject` (unique together) is the link. This column existed since Phase 3 for this purpose. An email can change at the provider; the subject does not.
2. **A verified email, once.** If no user is linked yet and a user with that email exists, the user is linked, if all of these hold:
   - the user is in the provider's tenant;
   - the user is not linked to another provider;
   - the provider says `email_verified: true`, or the administrator turned on *Trust the provider's email addresses*. Entra ID does not send `email_verified`.

   Emails are unique across tenants, so the check runs over all tenants first. An email in another tenant is refused (`email_conflict`), never linked: one tenant's provider can never sign anyone into another tenant.
3. **Just-in-time creation**, when the provider allows it (`auto_create`). The user has no password and the provider's display name. The user is created in the same transaction as the role assignment, so a person who would get no role is not left behind as an empty account.
4. Otherwise `no_account`.

**Disabled users are refused.** An `invited` user becomes `active` at their first SSO sign-in.

## 5. Roles from groups (D197)

A provider may map **groups to roles**: each mapping is a group name, a role, and optionally a site or OLT scope, as for any assignment. The groups come from a configurable claim with a dotted path (`groups`; `realm_access.roles` for Keycloak). When the ID token has none, userinfo is used: Entra ID leaves out large group lists.

| Mappings | At sign-in |
|---|---|
| Some | **The provider decides.** The user's assignments become exactly the mapped roles of the groups they are in, written only when they change. No matching group: the sign-in is refused (`no_role`) and the roles are left as they were |
| None | FiberCore decides. A created user gets the **default role**; an existing user keeps the roles given in FiberCore |

Mappings are checked when they are saved, with the same escalation rule as assigning roles by hand: an administrator cannot map a group to a role with permissions they do not hold themselves. Role keys are stored as IDs. A role deleted later simply drops out of the mapping.

The role helpers moved from the user-administration routes to [`assignments.ts`](../../server/src/modules/iam/assignments.ts), so the routes and single sign-on share one implementation.

## 6. Second factor and passwords (D198)

**Second factor.** The provider owns the second factor for its users. FiberCore reads `amr` (RFC 8176): if it contains `mfa`, or two methods or more, the session is marked as multi-factor, and the token carries `amr: ["sso", "mfa"]`. Otherwise:
- a user who has set up FiberCore's own authenticator app gets the usual TOTP step;
- *Must use two-step sign-in* applies as for passwords: the session is restricted to enrolment.

Single sign-on never weakens an account that had a second factor.

**First factor recorded.** Tokens record how the first factor was proven:
- `iam.session.first_factor` and `iam.mfa_challenge.first_factor`, `pwd` or `sso`;
- refreshed tokens keep the right `amr`. Until now they always said `pwd`.

**Enforcement.** A provider can **enforce** single sign-on: while it is enabled, its linked users cannot sign in with a password. The refusal is explained only after a correct password, so the setting does not reveal which accounts exist. There are two break-glass paths when the provider itself breaks:
- an administrator disables the provider;
- the server operator runs `node server.js sso-disable <key>` (audited), and passwords work again.

## 7. The sign-in page and administration (D199, D200)

**Errors (D199).** The browser flow reports errors as a short code (`/?sso_error=no_role`). The sign-in page turns it into a sentence and removes it from the address bar. The details (which claim, which group, the provider's error text) go to the audit log as `auth.sso.login`, outcome `denied` or `failure`, never to the browser. A second-factor challenge travels in the URL **fragment** (`/#sso_mfa=…`), which browsers never send to servers or proxies, so it does not end up in access logs.

**Sign-in page (D200)**

- A **Sign in with …** button for each enabled provider marked *show on the sign-in page*.
- **Use single sign-on**, which asks for an email and finds the provider by its domain (home-realm discovery). Domains are unique across providers, so the answer is never ambiguous. Installations with many tenants can hide the buttons and rely on this.
- After sign-in the person lands on the page they were opening.

**Administration (D200).** *Administration → Single sign-on*, under a new permission `sso:manage` that tenant administrators hold:

- the callback address to register at the provider;
- the providers, with their linked-user count;
- add and edit: name, short name, issuer, client ID, a write-only secret, domains, scopes, the switches, default role, groups claim and the group-to-role mappings;
- **Test**, which fetches discovery and keys live;
- **Delete**, which needs the short name typed. Linked users keep their accounts and roles but are unlinked.

The page is translated into French, Arabic and Swahili like the rest of the navigation.

## 8. API

| Operation | Permission |
|---|---|
| `GET /auth/sso/providers`, `POST /auth/sso/discover` | public (sign-in page; discovery is rate-limited) |
| `GET /auth/sso/{key}/start`, `GET /auth/sso/callback` | public (browser navigation; 302 only) |
| `GET/POST /identity-providers`, `GET/PATCH/DELETE /identity-providers/{id}` (If-Match), `POST /identity-providers/{id}/test` | `sso:manage` |

All of these are in the OpenAPI document; the typed SDK is regenerated. The API now serves 224 operations on 154 paths.

## 9. How it was verified (D201)

**A real OpenID Connect provider in the tests** ([`oidc-idp.mjs`](../../server/test/helpers/oidc-idp.mjs)): it serves discovery and the JWKS, signs real RS256 or ES256 ID tokens, checks the client secret, the redirect URI and the PKCE verifier at its token endpoint, serves userinfo, and can rotate its key. The same provider is used by all three layers:

- **Integration tests** ([`sso.test.ts`](../../server/test/sso.test.ts), 7 tests on PostgreSQL, through the whole HTTP flow):
  - administration: the sealed secret is never shown; key, domain, issuer and role guards; the Test button;
  - just-in-time creation with roles from groups, re-sync, `no_role`, groups only in userinfo;
  - linking by a verified email only; `email_conflict` for a second identity and for another tenant's email, audited in the provider's tenant;
  - enforcement, and its reversal by disabling the provider;
  - fail-closed cases: tampered signature, wrong audience, wrong nonce, expired token, missing browser cookie, replayed state, the provider's `access_denied`, open-redirect attempts, and key rotation picked up;
  - the TOTP step after SSO and its skip when `amr` reports multi-factor, with `amr` kept across refresh;
  - deletion unlinking users.
- **Unit tests** of ID-token verification (7 tests):
  - RS256, PS256, ES256, ES384 and EdDSA signatures, each also with a changed payload;
  - `none` and `HS256` refused;
  - issuer, `azp`, `iat`, `nbf`, subject and the clock skew;
  - the claim and `amr` helpers.
- **Release check** against the built artefact: a provider created through the API; a browser-like round trip to `return_to` with the role from the group; then `sso-disable` from the command line.
- **Browser check** (`--sso`):
  - add the provider on the admin page and Test it;
  - sign in with its button from a deep link, where a new user is created and lands on that page, with axe clean on the sign-in page;
  - sign in by email;
  - a refused sign-in explained, with a clean address;
  - delete the provider.

**Not verified here:** sign-in against the real Entra ID, Google, Okta or Keycloak services; the network allows none of them. The code follows the specifications those services implement, and the test provider holds FiberCore to them (PKCE, client authentication, exact redirect URI, real signatures). A first sign-in against the organisation's own provider is part of setting it up, and **Test** checks discovery and keys before anyone tries.

## 10. Decisions

| ID | Decision |
|---|---|
| D193 | Single sign-on is OpenID Connect only: the authorization-code flow with PKCE S256, `state` and `nonce`, as a confidential (or PKCE-only public) client, on `node:crypto` without a new dependency. ID tokens are RS/PS/ES 256–512 or EdDSA, never `none` or HMAC, verified per OIDC Core §3.1.3.7 with 2 minutes of skew. SAML-only providers connect through a broker such as Keycloak. |
| D194 | Identity providers are per tenant (`iam.identity_provider`, RLS), with a key unique across tenants, the client secret sealed with the master key, `https://` issuers (`http://` only for localhost), discovery and JWKS cached 10 minutes with one refetch a minute for unknown key IDs. There is one callback, `<FC_PUBLIC_URL>/api/v1/auth/sso/callback`, and SSO needs `FC_PUBLIC_URL`. |
| D195 | A sign-in in progress is a single-use row (`iam.sso_login`, 10 minutes) holding hashes of the state and of a browser secret that is sent as an HttpOnly `SameSite=Lax` cookie, plus the nonce, the PKCE verifier and a path-only `return_to`. The callback deletes the row and requires the cookie. An hourly purge removes stale sign-ins and second-factor steps. |
| D196 | A person is found by (provider, subject); else an existing user with the same email is linked once, only in the provider's tenant, only if not linked elsewhere, and only with `email_verified` or the provider's *trust email* setting; else created when `auto_create` is on, in the same transaction as their roles. Disabled users are refused. |
| D197 | With group mappings, the provider sets the user's role assignments at every sign-in (mapped roles of the user's groups, from a dotted-path claim or userinfo), and no matching group refuses the sign-in. Without mappings, created users get the default role and existing users keep theirs. Mappings and the default role follow the escalation rule when saved. The role helpers are shared in `assignments.ts`. |
| D198 | An `amr` with `mfa`, or two methods or more, makes the SSO session multi-factor. Otherwise a FiberCore authenticator app is still asked for, and *must use two-step sign-in* still applies. Sessions and challenges record their first factor, so `amr` is right after refresh. *Enforce* blocks passwords for linked users while the provider is enabled, explained only after a correct password. `sso-disable <key>` is the break-glass command. |
| D199 | The browser flow ends in a redirect: to `return_to` with the refresh cookie, to `/#sso_mfa=<challenge>` (a fragment, so it stays out of logs), or to `/?sso_error=<code>` with one of 11 codes. Details go only to the audit log (`auth.sso.login`). |
| D200 | The sign-in page shows buttons for providers marked *show on the sign-in page*, and *Use single sign-on* finds the provider by email domain (domains unique across providers). Administration → Single sign-on, under the new permission `sso:manage`, lists, edits, tests and deletes providers; deleting unlinks users and keeps their accounts. |
| D201 | SSO is verified against a test OpenID Connect provider that signs real tokens and checks client, redirect URI and PKCE, in integration tests, the release check and the browser check. Sign-in against commercial providers is checked at set-up with **Test** and a first sign-in. |
