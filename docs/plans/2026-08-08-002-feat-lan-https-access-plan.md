---
title: "feat: Add optional LAN HTTPS access"
type: feat
status: superseded
date: 2026-08-08
---

# Add Optional LAN HTTPS Access

> Superseded by [Match Cockpit-Style Wildcard LAN HTTPS](2026-08-14-001-fix-cockpit-style-lan-https-plan.md), which keeps the exact-origin and certificate model while moving the gateway to a wildcard IPv4 socket and removing the app host port in HTTPS mode.

## Overview

Let an operator open Worldweaver at `https://192.168.50.7:25555` and use browser APIs
such as `crypto.subtle` for browser uploads, matching the secure-context behavior
already observed in Cockpit. Keep the existing exact-origin allowlist and the
server-side requirement that import capability requests use HTTPS.

The feature is opt-in for production Docker deployments. It uses a small Nginx
HTTPS gateway with an application-generated self-signed certificate containing
the configured IP in its Subject Alternative Name. The certificate is persisted
across restarts. A client does not need a certificate installation to use the
service, but a browser certificate warning/exception remains expected unless a
managed local CA is trusted separately.

---

## Problem Frame

Worldweaver currently serves HTTP on port 25555. A browser opened through a LAN
IP therefore is not a secure context: `crypto.subtle` is unavailable and the
browser upload fails while hashing its first chunk. Adding the IP to
`WORLDWEAVER_ORIGINS` only satisfies request-origin validation; it cannot make
HTTP a secure context. The import capability middleware also intentionally
rejects non-HTTPS bearer requests for non-localhost hosts.

Cockpit demonstrates the desired operational shape: terminate HTTPS locally,
serve a certificate for the host/IP, and let the browser load the page as HTTPS.
The implementation uses OpenSSL already present in the Worldweaver runtime to
create that certificate, avoiding a private-IP failure observed with Caddy's
internal certificate path.
Worldweaver should provide the same path without weakening its HTTP origin or
capability checks.

---

## Requirements Trace

- R1. An operator can opt into an HTTPS endpoint for a configured LAN host, including `192.168.50.7`.
- R2. The browser loads the app as a secure context and exposes `crypto.subtle` for local archive uploads.
- R3. Browser import creation, chunk upload, checksum headers, finalization, and all other authenticated operations work through the HTTPS endpoint.
- R4. `WORLDWEAVER_ORIGIN` and `WORLDWEAVER_ORIGINS` remain the canonical exact-origin configuration for the external HTTPS URL.
- R5. Existing origin validation, authentication, capability scoping, and `Capability requests require HTTPS` behavior remain enforced.
- R6. The terminal WebSocket path continues to work through the HTTPS gateway.
- R7. The generated certificate/key state survives container restarts without storing secrets in the application image.
- R8. The default HTTP-only installation remains unchanged when HTTPS is not enabled.
- R9. Enabling LAN HTTPS does not leave the application HTTP upstream remotely exposed by default.

---

## Scope Boundaries

- Do not bypass secure-context requirements or permit remote HTTP capability requests.
- Do not turn the origin allowlist into a wildcard or hostname suffix rule; the authenticated Settings UI may edit only validated exact origins and remains the security boundary.
- Do not require automatic certificate installation on client devices.
- Do not add public ACME/domain management for private LAN IPs.
- Do not patch generated `build/index.js` or replace the SvelteKit/Bun adapter startup.
- Do not expose the application HTTP port beyond the operator's explicit bind configuration.
- Do not add multi-IP certificate SAN management in the first version; one configured HTTPS host/IP is sufficient.

### Deferred to Follow-Up Work

- A trusted local-CA distribution workflow for managed client devices, which would remove the browser warning.
- Multiple HTTPS hostnames/IPs with certificate SAN generation and corresponding origin-list tooling.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/shared/origins.ts` parses exact comma-separated origins and validates production requests.
- `src/hooks.server.ts` applies origin validation to every non-health request and rejects bearer capability requests over non-HTTPS non-localhost origins.
- `src/lib/client/import-upload.ts` calls `crypto.subtle.digest` before each browser-upload chunk.
- `src/routes/imports/+page.svelte` owns the “From this computer” file-selection flow.
- `compose.yaml` is the production release composition and already separates the application container, persistence root, permissions repair, and healthcheck.
- `compose.dev.yaml` is intentionally separate from production and should remain HTTP/dev-oriented unless a later plan adds a development HTTPS gateway.
- `tests/docker/release-compose.test.ts` validates Compose contracts and is the closest test seam for an optional production service.
- `tests/integration/smoke.test.ts` demonstrates production-server route coverage and confirms that the app's HTTP behavior remains testable without a browser.
- `README.md`, `.env.example`, `install.sh`, and `docs/operations/importing-worlds.md` are the existing operator-facing configuration surfaces.

### Institutional Learnings

- No applicable `docs/solutions/` learning files were found.
- The repository's release Compose contract must remain runnable without a source checkout; the Nginx configuration must therefore be included in the release/install path or embedded in the Compose contract.
- Host paths and persistent state must preserve the existing UID/GID and bind-mount rules documented in `PERMISSIONS.md`.

### External References

- [Bun `Serve` options](https://bun.sh/reference/bun/Serve/Options) — Bun supports TLS certificate/key options, but the installed `svelte-adapter-bun` startup template does not expose a TLS environment contract.
- [Bun WebSockets](https://bun.sh/docs/runtime/http/websockets) — HTTPS reverse proxying must preserve WebSocket upgrade behavior for the terminal.
- [Cockpit HTTPS](https://cockpit-project.org/guide/latest/https) — Cockpit generates a persistent self-signed certificate when no certificate is configured.
- [MDN Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts) — non-local HTTP origins are not secure contexts; HTTPS is the correct browser capability boundary.
- [Nginx reverse proxy](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) — Nginx preserves HTTP/WebSocket proxying when explicitly configured with HTTP/1.1 upgrade headers.

---

## Key Technical Decisions

- **Use an opt-in Nginx gateway rather than changing Bun startup.** The current adapter owns the generated `Bun.serve` entrypoint and has no TLS configuration surface. A sidecar keeps generated build artifacts untouched and preserves WebSocket proxying.
- **Generate a persisted IP-SAN certificate in the app container.** The runtime explicitly installs OpenSSL, so startup can generate the certificate in the persistent state root before Bun starts. This avoids the private-IP handshake failure observed with the candidate Caddy internal-TLS path while retaining the no-client-install warning/exception flow.
- **Keep the existing app HTTP listener as the gateway upstream.** The application still listens on its container port and healthcheck; Nginx owns the public HTTPS port and forwards requests over the Compose network.
- **Keep origin configuration in the deployment environment.** Set the external `ORIGIN`/`WORLDWEAVER_ORIGIN` and matching `WORLDWEAVER_ORIGINS` to the HTTPS origin, e.g. `https://192.168.50.7:25555`, and require an explicit HTTPS-host/profile setting to enable the gateway. The authenticated Settings UI writes a dedicated validated Compose env file and recreates the managed services; it never widens the allowlist or accepts arbitrary deployment paths. The external `ORIGIN` matters because SvelteKit's request URL must also resolve as HTTPS; forwarded headers alone are not sufficient for the capability gate.
- **Keep the default deployment unchanged.** The gateway is behind a Compose profile or equivalent explicit opt-in. Existing localhost HTTP installs do not unexpectedly claim port 25555 or change certificate behavior.
- **Bind the application HTTP port locally by default.** The HTTPS endpoint is the LAN surface; the upstream HTTP port remains localhost-only unless the operator deliberately changes `WORLDWEAVER_BIND`. The gateway host/IP setting controls certificate identity, while the HTTPS bind setting controls the actual listener address; do not conflate them.
- **Keep proxy trust narrow.** The app should not be remotely reachable outside the gateway when it relies on forwarded host/protocol headers. Compose-local Nginx is the only intended forwarding proxy.
- **Do not relax capability security.** `src/hooks.server.ts` continues to reject remote HTTP bearer requests, so the secure transport is required rather than merely advertised by configuration.
- **Treat self-signed HTTPS as encrypted but not trusted.** The no-client-install path protects against passive LAN observation after the browser accepts the certificate, but it does not provide strong active-MITM protection. Document a managed local-CA certificate as the safer option when credentials or capability tokens cross an untrusted network.

---

## Open Questions

### Resolved During Planning

- **Why does Cockpit work?** It serves HTTPS directly and uses a self-signed certificate when no trusted certificate is installed; the browser can proceed after the certificate warning.
- **Should the whitelist be a UI setting?** Yes, with exact-origin validation and a managed Compose restart. The UI writes deployment state rather than widening the runtime policy or accepting wildcard values.
- **Should Worldweaver bypass HTTP restrictions?** No. HTTPS is required for Web Crypto and bearer capability confidentiality.
- **Should TLS be implemented by patching the Bun adapter?** No. Use an Nginx gateway to avoid generated-build changes and adapter coupling; generate the certificate in the existing runtime before the app starts.

### Deferred to Implementation

- Exact Compose profile name and whether the release asset uses a separate override or an opt-in service in `compose.yaml`; choose the form that keeps the downloaded release contract self-contained.
- The final persistent TLS directory location, subject to the existing host-root permission contract. The certificate directory must be writable by the app runtime user and readable by Nginx, while Nginx's temporary/runtime paths must not inherit the application's read-only root assumptions.
- Whether the gateway publishes only 25555 or also an HTTP-to-HTTPS redirect port; HTTPS-only is the default recommendation unless operator usability requires the redirect.
- Whether enabling the HTTPS profile should actively remove the application's host HTTP port mapping or only require `WORLDWEAVER_BIND=127.0.0.1`; resolve this in implementation against Compose merge behavior, preferring no remote cleartext path.

---

## High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review,
> not implementation specification. The implementing agent should treat it as
> context, not code to reproduce.

```mermaid
sequenceDiagram
    participant Browser
    participant Gateway as Nginx HTTPS gateway
    participant App as Worldweaver HTTP upstream
    participant Hooks as Origin/capability middleware

    Browser->>Gateway: https://192.168.50.7:25555/imports
    App->>App: Generate or load persistent IP-SAN certificate before startup
    Gateway->>App: Forward request with TLS termination and trusted proxy headers
    App->>Hooks: Validate external HTTPS origin and session
    Hooks-->>App: Allow authenticated request
    App-->>Gateway: HTML/API/WebSocket response
    Gateway-->>Browser: HTTPS response / wss terminal transport
```

The external origin used by SvelteKit, origin validation, browser fetches, and
capability requests must be the same exact HTTPS origin. The gateway must pass
host/protocol forwarding headers so the app does not reconstruct the upstream
HTTP origin. Nginx must also forward HTTP/1.1 upgrade headers for the terminal
WebSocket.

---

## Implementation Units

- [x] U1. **Add opt-in HTTPS gateway topology**

**Goal:** Add a production Compose path that terminates HTTPS for one configured LAN host/IP and forwards HTTP/WebSocket traffic to Worldweaver.

**Requirements:** R1, R5, R6, R7, R8, R9

**Dependencies:** None

**Files:**
- Modify: `compose.yaml`
- Modify: `Dockerfile`
- Create: `nginx.https.conf`
- Modify: `install.sh`
- Modify: `.github/workflows/release.yml` if the release asset flow publishes gateway files separately
- Test: `tests/docker/release-compose.test.ts`

**Approach:**
- Add an explicit HTTPS profile/override so the current HTTP-only installation is unchanged unless enabled.
- Generate the certificate before Bun starts when `WORLDWEAVER_HTTPS_HOST` is set, using an IP or DNS Subject Alternative Name, atomic file replacement, restrictive key permissions, and a persisted host marker so changing hosts regenerates identity.
- Configure Nginx with the generated certificate/key, the Worldweaver upstream, trusted forwarded headers, and explicit HTTP/1.1 WebSocket upgrade forwarding.
- Keep the release contract self-contained: the installer must download `nginx.https.conf` and the release workflow must publish it alongside `compose.yaml`.
- Publish HTTPS on port 25555 and preserve WebSocket upgrades. Distinguish the certificate host/IP from the interface bind address and validate both explicitly.
- Set the application's external `ORIGIN` through the existing Compose environment mapping so `event.url.protocol` is HTTPS behind the gateway; do not rely only on `X-Forwarded-Proto`.
- Keep the application container's existing healthcheck and internal port contract. Ensure the gateway's upstream target works for the release image and local production Compose override.
- Preserve the current default bind and Docker-socket/read-only/persistence invariants, and ensure an HTTPS-enabled deployment does not expose the upstream HTTP port to the LAN.

**Patterns to follow:** `compose.yaml` service ordering and persistence mounts; `tests/docker/release-compose.test.ts` Compose validation; Nginx's documented `proxy_pass` and WebSocket upgrade behavior.

**Test scenarios:**
- Happy path — Compose config with HTTPS enabled and host `192.168.50.7` resolves a gateway listening on 25555 and an upstream pointing to Worldweaver.
- Edge case — HTTPS is not enabled: the existing HTTP-only Compose config remains valid and does not require port 25555 or TLS state.
- Error path — missing/invalid HTTPS host configuration fails clearly rather than issuing a certificate for an unintended host; changing the configured host regenerates the IP/DNS SAN certificate.
- Integration — the gateway forwards normal HTTP responses and WebSocket upgrade requests to the Worldweaver service.
- Security — the application HTTP port remains localhost-bound by default, the gateway does not weaken the app's bearer capability checks, and an HTTPS-enabled config does not create a remotely reachable cleartext alternate path.
- Security — proxy-forwarded host/protocol headers are only relied on across the Compose-local gateway; direct upstream access is not part of the supported topology.
- Persistence — the app runtime can create and reuse its certificate/key state with restrictive key permissions, and Nginx can read the certificate through the read-only state mount.

**Verification:** A production Compose deployment can be started in HTTP-only or explicit HTTPS mode from both a source checkout and the downloaded release assets, with no generated build-file patching and with certificate state surviving gateway restarts.

---

- [x] U2. **Expose exact HTTPS origin configuration**

**Goal:** Make the HTTPS endpoint and origin allowlist easy to configure consistently.

**Requirements:** R1, R3, R4, R5

**Dependencies:** U1

**Files:**
- Modify: `.env.example`
- Modify: `install.sh`
- Modify: `setup.sh`
- Modify: `README.md`
- Modify: `docs/operations/importing-worlds.md`
- Modify: `src/routes/settings/+page.server.ts`
- Modify: `src/routes/settings/+page.svelte`
- Create: `src/lib/shared/https-settings.ts`
- Create: `src/lib/server/adapters/runtime/https-settings.ts`
- Test: `tests/unit/shared/https-settings.test.ts`
- Test: `tests/unit/adapters/https-settings.test.ts`
- Test: `tests/unit/shared/origins.test.ts` if existing origin tests need expansion; otherwise add the smallest focused origin configuration test

**Approach:**
- Document the required configuration: external `ORIGIN`/`WORLDWEAVER_ORIGIN=https://192.168.50.7:25555` and matching `WORLDWEAVER_ORIGINS=https://192.168.50.7:25555`. Explain that the existing Compose mapping supplies `ORIGIN` to SvelteKit, whose HTTPS URL is required by the capability middleware.
- Expose the HTTPS opt-in/profile, certificate host, bind address, canonical origin, and exact allowlist in the authenticated Settings page. Validate them before writing a dedicated deployment env file and recreating the managed Compose services.
- Keep origin values exact, scheme-aware, and path-free; list additional exact origins comma-separated when needed.
- Explain that the client may proceed past a self-signed certificate warning and that installing a managed local CA certificate is optional for removing the warning and strengthening server identity.
- Make installer/setup output preserve existing `.env` values and avoid overwriting a configured HTTPS/origin setup during upgrades.

**Patterns to follow:** `src/lib/shared/origins.ts`, `.env.example`, existing installer environment generation, and the HTTPS caveat already present in `docs/operations/importing-worlds.md`.

**Test scenarios:**
- Happy path — an HTTPS origin is parsed and accepted exactly, including the IP origin without a path.
- Edge case — multiple comma-separated HTTPS origins remain deduplicated and preserve exact ports when configured.
- Error path — an HTTP origin is not presented as a solution for remote browser imports; invalid URL/path/query values remain rejected.
- Regression — existing localhost defaults and upgrade/install environment preservation remain unchanged.

**Verification:** Operators can configure one coherent external HTTPS origin without accidentally leaving `ORIGIN`, `WORLDWEAVER_ORIGINS`, and the gateway host out of sync.

---

- [x] U3. **Prove secure browser import flow**

**Goal:** Verify that the original failure is resolved through the real HTTPS endpoint without changing import authorization semantics.

**Requirements:** R2, R3, R5, R6

**Dependencies:** U1, U2

**Files:**
- Modify: `tests/docker/release-compose.test.ts` if gateway checks belong there
- Modify: `tests/integration/smoke.test.ts`
- Test: `tests/docker/release-compose.test.ts`
- Test: `tests/unit/shared/origins.test.ts`
- Manual QA: browser secure-context and Settings UI verification through the HTTPS gateway

**Approach:**
- Build and start the production server/gateway with an isolated temporary root and configured HTTPS IP/host.
- Verify the browser page reports `window.isSecureContext === true` and `!!window.crypto?.subtle === true` after the certificate warning is handled.
- Exercise login/session creation and a small real browser-upload archive through the HTTPS endpoint; assert chunk checksum and finalization. The browser probe used a real capability session because this repository has no browser test harness.
- Preserve and statically validate the terminal WebSocket upgrade path through the HTTPS gateway; full terminal attachment remains covered by the existing terminal tests.
- Verify a remote HTTP capability request remains rejected; this is a security regression test, not a compatibility failure.

**Execution note:** Characterize the current HTTP-only production flow first, then add the HTTPS path and browser proof; do not rely only on unit tests or mocked `crypto` objects. The repository has no browser test harness, so the secure-context/upload proof is a bounded manual browser check alongside real production HTTP and Docker checks.

**Patterns to follow:** `tests/integration/smoke.test.ts` production-server setup, `tests/unit/client/import-upload.test.ts`, and the existing import integration contracts.

**Test scenarios:**
- Happy path — browser upload over HTTPS hashes chunks, sends `Upload-Checksum`, finalizes, and reaches the import review state.
- Edge case — an accepted self-signed certificate still yields a secure browser context and does not require a client certificate installation.
- Error path — a mismatched origin remains 403; a remote HTTP bearer capability request remains rejected; invalid certificate host configuration fails closed.
- Integration — HTTPS login/session cookies and import capability headers survive the gateway; Nginx's terminal WebSocket upgrade headers are validated in the release contract.
- Regression — the original `http://localhost:25555` development/local flow remains available when HTTPS is disabled.

**Verification:** The reported `crypto.subtle is undefined` error is absent at `https://192.168.50.7:25555`, and no authorization or transport security check was removed.

---

- [x] U4. **Document rollout and recovery**

**Goal:** Give operators a reliable enable/disable path and explain certificate trust without implying that origin whitelisting replaces HTTPS.

**Requirements:** R1, R4, R5, R7, R8

**Dependencies:** U1, U2, U3

**Files:**
- Modify: `README.md`
- Modify: `docs/operations/importing-worlds.md`
- Modify: `install.sh` only if enablement prompts/output are changed
- Test: `tests/docker/release-compose.test.ts` for the documented release asset/config contract

**Approach:**
- Document the exact LAN setup for `192.168.50.7`, including HTTPS profile enablement, Settings UI fields, origin variables, port 25555 availability, certificate warning behavior, and browser checks.
- Explain that deleting the persistent TLS directory regenerates the certificate and may require accepting a new browser exception.
- Include rollback to HTTP-only mode by disabling the profile while keeping the existing localhost origin configuration.
- Keep the Docker socket and LAN exposure trust boundary explicit.

**Test scenarios:**
- Happy path — documented enablement values produce a valid Compose configuration and an HTTPS endpoint.
- Recovery — disabling HTTPS returns to the existing HTTP-only startup without deleting Worldweaver application state.
- Operational edge case — a port-25555 conflict is reported by Compose and does not silently expose the app on another port.
- Security — documentation distinguishes origin allowlisting, TLS encryption, and certificate trust.

**Verification:** A fresh operator can enable LAN HTTPS, understand the expected browser warning, verify the secure context, and roll back without losing Worldweaver data. This was verified against the requested IP with a generated IP-SAN certificate and a browser `isSecureContext`/`crypto.subtle` probe.

---

## System-Wide Impact

- **Interaction graph:** Browser page → HTTPS gateway → SvelteKit/Bun app → origin/session middleware → import routes and terminal WebSocket. The gateway adds no application API surface.
- **Trust boundary:** Nginx is the only trusted source of forwarded host/protocol headers; the app upstream must remain unreachable from remote clients, or those headers and cleartext capability traffic become an alternate attack path.
- **Error propagation:** Certificate/gateway startup failures occur before application requests; origin and capability failures remain the app's existing safe 403/400 responses.
- **State lifecycle risks:** Generated certificate/key state must persist independently of application database/shard state; deleting only the TLS directory causes certificate regeneration, not data loss.
- **API surface parity:** Browser imports, normal authenticated routes, capability-scoped import endpoints, and terminal WebSockets must all use the same external HTTPS origin.
- **Integration coverage:** Compose validation proves topology; only production + browser verification proves secure-context APIs, cookies, bearer headers, and WebSocket behavior together.
- **Unchanged invariants:** No database migration, import protocol redesign, capability-token relaxation, origin wildcard, generated-child-Compose change, or Docker-socket permission change is part of this plan.

---

## Risks & Dependencies

| Risk | Mitigation |
|---|---|
| Self-signed certificate warning confuses operators | Document the expected warning and provide the browser secure-context checks; optional CA trust is deferred. State clearly that an accepted self-signed certificate is not equivalent to a trusted identity. |
| Gateway host does not match the certificate/origin | Require one explicit HTTPS host/IP and use the same value in the gateway, external `ORIGIN`, and `WORLDWEAVER_ORIGINS`; test the certificate SAN. |
| Port 25555 is already occupied | Fail at Compose startup with a clear operator-facing conflict; do not auto-select another public port. |
| HTTP remains exposed on a non-local bind | Keep localhost as the default, remove/disable the upstream host mapping when the profile allows it, and document that remote access must use the HTTPS gateway. |
| Certificate state is deleted or unwritable | Persist the TLS directory, verify runtime-user write access and Nginx read access, and document that deletion regenerates the certificate only. |
| Reverse-proxy headers are spoofed | Only trust forwarding headers from the Compose-local gateway; do not expose the app's upstream port remotely. |
| Self-signed TLS is used on an untrusted network | Recommend using a managed local-CA certificate or another trusted certificate for any network where active MITM is in scope. |
| Release assets omit the gateway configuration | Test the release Compose contract and ensure the optional gateway configuration is included in the release/install path. |
| Browser policy rejects self-signed exceptions | Treat self-signed mode as a convenience for trusted LANs only; document trusted internal-CA installation as required where browser policy blocks exceptions. |

---

## Documentation / Operational Notes

- The recommended user-facing URL is `https://192.168.50.7:25555`, not the HTTP upstream port.
- The browser may require one certificate-warning exception; no client certificate installation is required for the Cockpit-like path.
- An accepted self-signed certificate is encrypted transport, not authenticated server identity; use a managed local-CA certificate when the LAN is not fully trusted.
- A managed local CA is the follow-up path for removing warnings across clients.
- This plan should be implemented and verified as a production deployment change; the normal HTTP development server remains unchanged unless execution reveals a need for a separate dev gateway.

---

## Sources & References

- Related code: `src/lib/shared/origins.ts`, `src/hooks.server.ts`, `src/lib/client/import-upload.ts`, `compose.yaml`
- Related tests: `tests/docker/release-compose.test.ts`, `tests/integration/smoke.test.ts`, `tests/unit/client/import-upload.test.ts`
- External docs: [Bun Serve TLS](https://bun.sh/reference/bun/Serve/Options), [Bun WebSockets](https://bun.sh/docs/runtime/http/websockets), [Cockpit HTTPS](https://cockpit-project.org/guide/latest/https), [MDN Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts), [Nginx proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
