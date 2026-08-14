---
title: "fix: Match Cockpit-style wildcard LAN HTTPS"
type: fix
status: active
date: 2026-08-14
---

# Match Cockpit-Style Wildcard LAN HTTPS

## Problem Frame

Worldweaver's current LAN HTTPS path binds Nginx to one configured LAN IP while
the application still publishes HTTP on `127.0.0.1:25555`. That is a workable
single-address workaround, but it is not the Cockpit model: Cockpit owns the
public IPv4 socket on a wildcard address, so every IPv4 host interface can
reach the same HTTPS port.

The target behavior is:

- `worldweaver-https` owns `0.0.0.0:25555` and terminates TLS.
- The Worldweaver HTTP upstream is reachable only inside the Compose network
  when HTTPS is enabled; it is not host-published.
- Any IPv4 host interface can reach `https://<lan-ip>:25555`; IPv6 wildcard binding is out of scope for this change.
- Exact origin validation remains strict. Wildcard network reachability must not
  become wildcard browser trust.
- Operators explicitly list every browser origin they intend to use in
  `WORLDWEAVER_ORIGINS`.
- The persistent self-signed certificate remains a convenience certificate;
  other IPs may show a warning or name mismatch, which is documented rather
  than silently treated as authenticated identity.

## Requirements Trace

- **R1.** HTTPS accepts connections on every IPv4 host interface at port `25555`; IPv6 behavior is explicitly unchanged.
- **R2.** HTTPS-enabled deployments do not expose the application's cleartext
  upstream port to the host or LAN.
- **R3.** `https://<lan-ip>:25555` reaches the same authenticated application and
  terminal WebSocket path for every intended interface IP.
- **R4.** Exact `WORLDWEAVER_ORIGIN` and `WORLDWEAVER_ORIGINS` validation remains
  the browser trust boundary; no wildcard or suffix matching is added.
- **R5.** Existing capability HTTPS enforcement, session handling, and
  forwarded-host/protocol behavior remain unchanged.
- **R6.** HTTP-only deployments keep the existing `localhost:25555` behavior.
- **R7.** Release installs, setup, in-app settings, and updates all use the same
  HTTPS Compose topology.
- **R8.** Persistent TLS state, UID/GID handling, Docker socket access,
  healthchecks, and rollback to HTTP-only remain intact.

## Scope Boundaries

- Do not enumerate host interfaces or automatically add every LAN IP to the
  certificate SAN or origin allowlist.
- Do not add wildcard origins, hostname suffix rules, or an origin bypass.
- Do not change `compose.dev.yaml`; development remains HTTP-only.
- Do not add a database migration or a new proxy dependency.
- Do not patch generated `build/index.js` or move TLS into Bun startup.
- Do not remove the self-signed warning without a trusted local CA workflow.

## Research and Existing Patterns

- `compose.yaml` is the production release contract and already owns the
  permissions repair service, application healthcheck, persistent root, and
  optional Nginx gateway.
- `nginx.https.conf` already forwards HTTP/1.1 upgrade headers for the terminal
  WebSocket and can remain unchanged unless verification exposes a proxy issue.
- `src/lib/shared/origins.ts` and `src/hooks.server.ts` are the existing exact
  origin and capability-security boundaries.
- `src/lib/server/adapters/runtime/https-settings.ts` is the deployment
  composition root for authenticated Settings changes.
- `install.sh`, `setup.sh`, `run.sh`, and
  `src/lib/server/adapters/runtime/worldweaver-update.ts` are separate release,
  bootstrap, readiness, and update paths that must agree on Compose files.
- `PERMISSIONS.md` requires identical absolute host/container roots; the
  override must preserve that contract.
- No applicable `docs/solutions/` learning exists. The adjacent HTTPS and
  release plans reinforce exact origins, persisted TLS state, release asset
  self-containment, and localhost-safe defaults.

Cockpit's documented model uses a wildcard systemd socket and a persistent
certificate under `/etc/cockpit/ws-certs.d`. Its default self-signed certificate
is not automatically valid for every LAN IP; accepting a browser warning is
separate from certificate identity. References:

- https://cockpit-project.org/guide/latest/listen
- https://cockpit-project.org/guide/latest/https
- https://github.com/cockpit-project/cockpit/blob/main/src/tls/cockpit-certificate-helper.in

## Key Technical Decisions

- **Use a production-only Compose override to remove the app host mapping.**
  Compose's `!reset []` merge tag is the smallest way to preserve the existing
  HTTP-only base file while removing `worldweaver.ports` only for HTTPS mode.
  Setup and Settings must validate the merged config and fail clearly if the
  installed Compose plugin does not support this merge tag; do not silently
  fall back to a topology that leaves the app port published.
- **Make the gateway binding fixed and wildcard.** The gateway publishes
  `0.0.0.0:25555:443`; `WORLDWEAVER_HTTPS_BIND` is no longer an interface
  selector. Keep the old variable readable for upgrade compatibility, but do
  not let it reintroduce single-IP or cleartext exposure behavior.
- **Keep one certificate identity and explicit origins.**
  `WORLDWEAVER_HTTPS_HOST` continues to identify the generated certificate and
  canonical origin. Additional IP URLs are allowed only when explicitly listed
  in `WORLDWEAVER_ORIGINS`; certificate warnings remain expected where SANs do
  not match. Operators must verify the certificate fingerprint out of band
  before entering credentials on a warning page, or use a trusted local CA.
- **Keep release assets self-contained.** The new override must be published
  beside `compose.yaml` and `nginx.https.conf`, copied into the persistent root,
  and included by every HTTPS Compose invocation.
- **Use an internal upstream, not a second host port.** Nginx proxies to
  `worldweaver:3000` over the Compose network; the app's existing healthcheck
  still probes `127.0.0.1:3000` inside its container. Wildcard publishing is
  intentionally broad, so deployment verification must require a host/Docker
  firewall policy appropriate for the trusted LAN; the application must not
  mutate firewall rules.

## High-Level Technical Design

This illustrates the intended approach and is directional guidance for review,
not implementation specification. The implementing agent should treat it as
context, not code to reproduce.

```mermaid
sequenceDiagram
    participant Browser
    participant Host as Any host interface
    participant Gateway as Nginx HTTPS :25555
    participant App as Worldweaver :3000 internal
    participant Hooks as Origin/capability middleware

    Browser->>Host: https://192.168.1.20:25555
    Host->>Gateway: wildcard socket accepts connection
    Gateway->>App: HTTP + forwarded HTTPS headers
    App->>Hooks: validate exact configured origin/session
    Hooks-->>App: allow authenticated request
    App-->>Gateway: HTML/API/WebSocket response
    Gateway-->>Browser: HTTPS response / wss terminal transport
```

The same path applies to every interface IP. Network reachability is wildcard;
origin trust and certificate identity are not.

## Implementation Units

- [ ] U1. **Add the HTTPS-only Compose topology override**

**Goal:** Make Nginx the only host-published service on `0.0.0.0:25555` when
HTTPS is enabled.

**Requirements:** R1, R2, R6, R8

**Dependencies:** None; U3 owns release-asset propagation before this topology is enabled outside a source checkout.

**Files:**

- Create: `compose.https.yaml`
- Modify: `compose.yaml`
- Modify: `.github/workflows/release.yml`
- Test: `tests/docker/release-compose.test.ts`

**Approach:**

- Keep the base application's `127.0.0.1:25555:3000` mapping for HTTP-only
  deployments.
- Add a release-safe override that resets `worldweaver.ports` to an empty
  list when HTTPS is active.
- Change the gateway's host mapping to fixed `0.0.0.0:25555:443`.
- Preserve the HTTPS profile, health dependency, persistent TLS mount, Nginx
  WebSocket headers, application healthcheck, and security capabilities.
- Validate the base file alone and the base-plus-override composition separately.
- Publish `compose.https.yaml` with the other release assets.

**Patterns to follow:** Existing `compose.local.yaml` override shape,
`compose.yaml` persistence/permission services, and
`tests/docker/release-compose.test.ts` release contract checks.

**Test scenarios:**

- Happy path — base plus HTTPS override yields gateway `0.0.0.0:25555` and no
  host `ports` entry for `worldweaver`.
- Regression — base HTTP-only config still publishes localhost `25555` and
  does not require the override.
- Integration contract — Nginx certificate paths, forwarded HTTPS headers, and
  WebSocket upgrade directives remain present.

**Verification:** Compose config succeeds in both modes, and only the HTTPS
service owns the public `25555` binding in HTTPS mode.

---

- [ ] U2. **Align runtime HTTPS settings with wildcard binding**

**Goal:** Make authenticated Settings apply the same override and stop treating
an interface-specific bind field as a supported configuration surface.

**Requirements:** R1, R2, R4, R5, R7

**Dependencies:** U1

**Files:**

- Modify: `src/lib/shared/https-settings.ts`
- Modify: `src/lib/server/adapters/runtime/https-settings.ts`
- Modify: `src/routes/settings/+page.server.ts`
- Modify: `src/routes/settings/+page.svelte`
- Modify: `src/lib/shared/origins.ts`
- Test: `tests/unit/shared/https-settings.test.ts`
- Test: `tests/unit/shared/origins.test.ts`
- Test: `tests/unit/adapters/https-settings.test.ts`
- Test: `tests/integration/smoke.test.ts`

**Approach:**

- Normalize enabled HTTPS to wildcard binding and port `25555`; retain the
  `bind` field as a deprecated compatibility value normalized to `0.0.0.0`, so
  old JSON/env state cannot select a single interface.
- Remove the editable listen-address field from the UI and show that HTTPS
  listens on every IPv4 host interface.
- Keep `WORLDWEAVER_HTTPS_HOST` as the certificate/canonical-origin identity.
- Require the canonical origin and every HTTPS allowed origin to include
  `:25555`; reject mixed HTTP/HTTPS origin lists when HTTPS is enabled and keep
  exact-origin parsing/rejection of unlisted origins.
- Make `state/https-settings.json` authoritative when present; otherwise pass
  `COMPOSE_PROFILES` into the app container and use the environment as the
  bootstrap fallback. Never infer active topology from a missing UI state file
  alone.
- Add `compose.https.yaml` to every enabled `config`, `up`, update, and removal
  command generated by the runtime adapter, and fail before persisting settings
  if any required Compose asset is missing.
- When HTTPS is disabled, reset the canonical/allowed origins to the existing
  HTTP defaults unless the submitted values are valid HTTP origins, force the
  topology transition, and restore the loopback-only app mapping.

**Patterns to follow:** `src/lib/shared/origins.ts`, current settings apply
status handling, and existing runtime command-builder tests.

**Test scenarios:**

- Happy path — enabled settings normalize to wildcard binding, a `:25555`
  canonical origin, and multiple explicitly listed IP origins.
- Compatibility — old JSON/env bind values do not alter wildcard behavior or
  cause a settings migration failure.
- Error path — canonical origin without `:25555`, an unlisted origin, a path,
  wildcard, query string, or mixed HTTP origin in enabled mode is rejected.
- Apply integration — authenticated Settings apply validates and recreates
  Compose with the HTTPS override; disabling HTTPS removes it and restores the
  base application mapping.
- Security regression — requests from an origin not listed in
  `WORLDWEAVER_ORIGINS` remain rejected.
- Error disclosure — origin rejection does not return the complete configured
  allowlist to unauthenticated callers.

**Verification:** Settings, manual `.env` deployment, and update-generated
Compose commands resolve to the same wildcard topology.

---

- [ ] U3. **Propagate the override through install and update paths**

**Goal:** Ensure downloaded releases, setup scripts, readiness checks, and
in-app updates do not lose the HTTPS override.

**Requirements:** R6, R7, R8

**Dependencies:** U1, U2

**Files:**

- Modify: `install.sh`
- Modify: `setup.sh`
- Modify: `run.sh`
- Modify: `src/lib/server/adapters/runtime/worldweaver-update.ts`
- Modify: `package.json` if local production scripts need the enabled file set
- Modify: `PERMISSIONS.md` if deployment-file handling is documented there
- Modify: `.env.example`
- Test: `tests/unit/adapters/worldweaver-update.test.ts`
- Test: `tests/integration/smoke.test.ts` where deployment apply behavior is
  covered

**Approach:**

- Download and copy `compose.https.yaml` anywhere the installer/setup currently
  handles `compose.yaml` and `nginx.https.conf`.
- Select the override whenever `COMPOSE_PROFILES` includes `https`; leave the
  default HTTP-only invocation unchanged. Add the explicit file selection to
  documented source-checkout commands and local production scripts.
- Preserve existing `.env` values during upgrades without treating the old bind
  variable as a wildcard-origin or listener control.
- Make `run.sh` use the same active Compose file set and verify readiness through
  the internal `worldweaver` health endpoint (or a pinned container-local
  probe), not an arbitrary configured URL and not browser certificate
  validation. Never let `--no-recreate` preserve a stale HTTP mapping during an
  HTTPS topology transition.
- Ensure in-app image updates preserve the active HTTPS topology and release
  asset set. Existing HTTPS installations must fail closed if the override
  cannot be downloaded or found.

**Patterns to follow:** Existing installer backups, absolute-root copying,
`worldweaver-update.ts` command construction, and release workflow asset upload.

**Test scenarios:**

- Fresh HTTPS install — all required Compose assets are downloaded/copied and
  startup uses the override.
- Upgrade — an existing HTTPS `.env` and persistent TLS state survive without
  reverting to the base HTTP mapping.
- HTTP regression — default install/setup/run paths remain localhost HTTP-only.
- Readiness — container-local health verification succeeds without changing
  browser/API certificate validation or trusting an arbitrary remote URL.
- Update — an active HTTPS deployment restarts with the override still present,
  and refuses to proceed when the override asset is missing.
- Transition — switching between HTTP-only and HTTPS modes forces recreation
  and proves the merged config before starting services.

**Verification:** A downloaded release and an in-app update produce identical
Compose topology and preserve persistent application/TLS state.

---

- [ ] U4. **Document wildcard reachability and exact trust**

**Goal:** Explain the Cockpit-style behavior without implying that every LAN IP
is automatically trusted.

**Requirements:** R3, R4, R5, R8

**Dependencies:** U1, U2, U3

**Files:**

- Modify: `README.md`
- Modify: `docs/operations/importing-worlds.md`
- Modify: `.env.example`
- Modify: `docs/plans/2026-08-08-002-feat-lan-https-access-plan.md` to mark it superseded and link this topology plan

**Approach:**

- Document `https://<lan-ip>:25555` for every IPv4 host interface; IPv6 is
  explicitly out of scope.
- Show explicit multi-origin configuration, for example
  `https://192.168.50.7:25555,https://192.168.50.8:25555`.
- State that wildcard socket binding provides reachability only; each browser
  origin must be listed exactly.
- Explain self-signed certificate persistence, expected warnings/name mismatch,
  encrypted transport versus authenticated identity, and managed local-CA
  follow-up. Require fingerprint/out-of-band verification before credentials
  are entered when the certificate is not trusted.
- Document rollback by disabling HTTPS and removing the HTTPS override.
- Document firewall exposure because wildcard binding covers every host
  interface, including non-LAN interfaces; provide the operator verification
  point without attempting to mutate host firewall rules.

**Test scenarios:**

- Documentation example matches Compose port, canonical origin, and exact
  allowlist requirements.
- Rollback instructions describe a valid HTTP-only deployment without data
  deletion.

**Verification:** A fresh operator can configure two LAN IPs, understand which
checks are network reachability versus origin/certificate trust, and safely
return to HTTP-only mode.

---

- [ ] U5. **Verify multi-interface production behavior**

**Goal:** Prove the wildcard listener solves the reported Cockpit comparison
without weakening security or WebSocket behavior.

**Requirements:** R1, R2, R3, R4, R5, R8

**Dependencies:** U1, U2, U3, U4

**Files:**

- Modify: `tests/docker/release-compose.test.ts` if additional topology
  assertions are needed
- Modify: `tests/integration/smoke.test.ts` if HTTPS apply assertions need
  expansion
- Manual QA notes: `docs/operations/importing-worlds.md`

**Approach:**

- Use a production deployment host with at least two LAN IPv4 addresses and a
  documented firewall policy that blocks untrusted/WAN interfaces.
- Confirm Docker publishes `0.0.0.0:25555` for Nginx and no host port for the
  Worldweaver app; prove the blocked interface cannot connect.
- Open each explicitly configured IP URL, verify the certificate fingerprint
  out of band or install a trusted local CA, and then verify secure browser
  APIs.
- Exercise login/session cookies, browser archive upload, exact-origin rejection,
  and terminal WebSocket upgrades through more than one interface IP.
- Confirm an unlisted origin is still rejected even though its interface is
  network-reachable.
- Verify HTTP-only mode still serves `http://localhost:25555` after rollback.

**Test scenarios:**

- Happy path — two listed LAN IPs reach the same login and authenticated app.
- Secure-context path — after certificate fingerprint verification or trusted
  CA installation, each configured IP exposes `window.isSecureContext` and
  `crypto.subtle`.
- Security path — a reachable but unlisted origin receives the existing safe
  origin rejection.
- Cleartext path — the app's host port is absent in HTTPS mode and direct LAN
  HTTP cannot bypass the gateway.
- WebSocket path — terminal upgrades work through both listed IP URLs.
- Recovery path — disabling HTTPS force-recreates the base topology, restores
  loopback-only HTTP, and does not delete application or TLS data.
- Firewall path — a non-LAN/WAN interface is blocked according to the documented
  host/Docker firewall policy.

**Verification:** The reported Cockpit-style requirement is demonstrated on
multiple host interfaces, with exact trust controls and no cleartext alternate
path.

## System-Wide Impact

- **Deployment:** Adds one release asset, one Compose override, and a second
  Compose file to every enabled HTTPS command path.
- **Network:** Changes the public HTTPS listener from a single host IP to all
  IPv4 host interfaces on `25555`; IPv6 remains unchanged and firewall policy
  becomes more important.
- **Security:** Broadens socket reachability only. Exact origins, sessions,
  capability HTTPS checks, and certificate-trust limitations remain explicit.
- **Runtime:** Removes the application's host HTTP mapping only while the
  HTTPS override is active; internal health and Docker-network communication
  remain unchanged.
- **Operations:** Existing HTTP-only installs are unchanged. HTTPS upgrades
  must preserve the override and certificate state.

## Risks and Mitigations

| Risk | Mitigation |
|---|---|
| HTTPS override is omitted from a release or update | Publish it as a release asset and test installer/updater asset propagation. |
| App remains host-published in HTTPS mode | Assert the merged Compose model has no `worldweaver.ports` entry. |
| Wildcard binding exposes an unintended interface | Require documented host/Docker firewall verification, test blocked interfaces, and retain exact origin checks; do not expose a second app port. |
| Browser trusts an unlisted IP | Keep `WORLDWEAVER_ORIGINS` exact; network reachability is not origin authorization. |
| Self-signed certificate mismatches another LAN IP | Require fingerprint/out-of-band verification before login or a managed local CA; document trusted-LAN-only scope otherwise. |
| In-app settings restart loses the override | Centralize enabled Compose file selection in the runtime adapter, assert the override exists, and force recreation during topology changes. |
| HTTP-only behavior regresses or rollback re-exposes HTTP | Validate base Compose independently and normalize rollback to `WORLDWEAVER_BIND=127.0.0.1` unless remote HTTP is an explicit separate opt-in. |
| Compose plugin lacks `!reset` support | Run merged-config validation before startup and fail closed with the required Compose capability/version guidance. |
| Readiness probe trusts an arbitrary HTTPS URL | Probe the internal container-local health endpoint; never use `curl -k` against a user-controlled external origin. |

## Rollout and Rollback

1. Ship `compose.https.yaml` with the release and application image.
2. Upgrade an HTTP-only installation first; verify its localhost mapping is
   unchanged.
3. Enable HTTPS and configure the canonical host plus every intended exact
   origin.
4. Verify multiple interface URLs, secure browser APIs, uploads, and terminal
   WebSockets.
5. Roll back by disabling the HTTPS profile/Settings option, force-recreating
   with the base Compose file, and leaving the installed override asset in place
   for a future re-enable; retain application and TLS state.

## Success Criteria

- A production HTTPS deployment accepts `https://<any-host-interface-ip>:25555`
  for every IPv4 host interface at the network layer.
- The app has no host-published cleartext port while HTTPS is enabled.
- Only explicitly configured origins are accepted by browser-facing security
  checks.
- Multiple listed IPs support login, uploads, and terminal WebSockets.
- HTTP-only development and production flows remain unchanged.
- Release installation, setup, in-app updates, and rollback preserve the same
  topology and persistent state.
