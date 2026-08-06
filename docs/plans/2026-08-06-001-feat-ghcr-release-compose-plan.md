---
title: "feat: Publish GHCR releases with one-line Compose install"
type: feat
status: active
date: 2026-08-06
---

# Publish GHCR Releases with One-Line Compose Install

## Overview

Publish the production Worldweaver image to GitHub Container Registry whenever a
GitHub Release is published, and attach a ready-to-run `compose.yaml` asset to
the same release. The asset pulls `ghcr.io/ericssonxd/worldweaver:latest`, keeps
Worldweaver's existing Docker-socket and `/srv/worldweaver` persistence contract,
and lets a Linux Docker host install the service with one short command. The
release also carries an interactive `install.sh` so users do not need to type
UID/GID or socket commands manually.

The repository's current `compose.yaml` is both the production composition and
a local source build. Split those responsibilities: make `compose.yaml` the
portable release/runtime contract and add a small local build override so source
checkout workflows keep working.

---

## Problem Frame

Worldweaver already has a production Dockerfile and Compose topology, but the
production Compose file builds from a checkout and the CI workflow only checks
TypeScript, tests, and the SvelteKit build. There is no published application
image, release asset, or documented upgrade path for operators who only want to
run the product.

The release flow must build the exact release source, publish an immutable
release tag plus `latest` to GHCR, and publish the Compose file only after the
image succeeds. Anonymous pulls must work, so the resulting GHCR package must be
public. The Compose contract must preserve the existing numeric UID/GID,
Docker socket, host data root, port, healthcheck, and persistent database/server
files.

---

## Requirements Trace

- R1. A published GitHub Release automatically produces a production Docker image in GHCR.
- R2. The image is tagged with the release tag and `latest`; the release Compose file uses `latest`.
- R3. The release contains a downloadable `compose.yaml` asset that has no source checkout/build dependency.
- R4. A user can download the asset and start Worldweaver detached with one shell line.
- R5. Existing persistence, permissions, Docker-child-container management, healthcheck, port, and setup behavior remain intact.
- R6. Existing source-checkout development and local production-build workflows remain available.
- R7. CI validates the Docker build and release workflow validates the Compose artifact before publication.
- R8. The GHCR package is linked to this repository and publicly pullable without credentials.

---

## Scope Boundaries

- Do not add a custom installer binary, package manager, or daemon updater. The
  supported v1 install surface is the small POSIX `install.sh` plus the release
  Compose file.
- Do not change Worldweaver's application runtime, database schema, shard drivers, generated child Compose files, or Docker-socket architecture.
- Do not add a reverse proxy, TLS certificate automation, domain management, backups, or host firewall configuration.
- Do not publish development images or Dockerfile.dev images to GHCR.
- Do not silently change existing host paths, ports, UID/GID semantics, or data ownership rules.
- Do not make the release Compose file depend on repository source files, `.env.example`, `setup.sh`, or a local Dockerfile.

### Deferred to Follow-Up Work

- Multi-architecture publishing (`linux/arm64` in addition to the initial runner-supported platform) after validating Bun/native dependencies and target host demand.
- Digest-pinned installer Compose files or a release-specific image pin. v1 intentionally tracks `latest`; the immutable release tag remains available for manual rollback.
- Automated GHCR package-visibility changes through the GitHub API. The first package-publication step is an explicit operator checklist item.
- Multi-host orchestration or automated daemon updates beyond the local
  interactive installer.

---

## Context & Research

### Relevant Code and Patterns

- `Dockerfile` already builds the production SvelteKit/Bun runtime, embeds migrations, includes the Docker CLI/Compose plugins, and starts `bun ./build/index.js`.
- `compose.yaml` already defines the permissions repair service, numeric UID/GID execution, Docker socket bind, `/srv/worldweaver` bind, `restart: unless-stopped`, port mapping, read-only root filesystem, and `/health` healthcheck.
- `compose.dev.yaml` is explicitly separate and remains unchanged.
- `setup.sh` is the existing source-checkout host setup that detects the current UID/GID and Docker socket group; its generated `.env` is the canonical permissions pattern.
- `PERMISSIONS.md` documents the host-directory and child-Compose invariants that the release asset must preserve.
- `src/lib/server/adapters/filesystem/root.ts` resolves `WORLDWEAVER_ROOT` and rejects unsafe/non-absolute roots; the runtime default remains `/srv/worldweaver`.
- `src/lib/server/startup/init.ts` creates/opens the persistent SQLite database under the resolved root and runs embedded migrations at startup.
- `src/routes/health/+server.ts` returns HTTP 200 only when the root and database are usable; Compose already uses this as its readiness signal.
- `.github/workflows/ci.yml` is the existing Bun check/test/build workflow and should remain the source of truth for application checks.
- Existing plan documents use repo-relative paths, explicit requirements, and production-server/Docker verification rather than relying on Vite SSR behavior.

### Institutional Learnings

- No `docs/solutions/` learning files exist in this checkout.
- Keep host-path and UID/GID behavior aligned with `PERMISSIONS.md`; child containers depend on absolute host-valid bind paths.
- Keep Bun-specific runtime behavior inside the existing Docker/runtime boundaries; this feature should not introduce application code changes.

### External References

- [GitHub: Publishing Docker images](https://docs.github.com/en/actions/publishing-packages/publishing-docker-images) — GHCR login with `GITHUB_TOKEN`, `packages: write`, metadata, and build/push flow.
- [GitHub: Working with the Container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) — public anonymous pulls, source labels, package linking, and release/version tags.

---

## Key Technical Decisions

- **Use `release.published` as the publishing trigger.** A published Release already supplies a stable tag and an asset destination. The workflow checks out `github.event.release.tag_name`, so it builds release source rather than whichever commit happens to be on the default branch.
- **Publish `ghcr.io/ericssonxd/worldweaver:<release-tag>` and `:latest`.** The exact release tag supports rollback and inspection; `latest` is the intentionally simple default consumed by the installer Compose file.
- **Make the repository's `compose.yaml` the release contract.** Remove its source-build dependency and point it at the fixed lowercase GHCR image. Add `compose.local.yaml` as a tiny override containing only the local `Dockerfile` build and local image name; this avoids duplicating the 100+ line runtime/permissions topology.
- **Upload the Compose asset and installer after the image push.** A release is installable only when the image, `compose.yaml`, and `install.sh` exist. Reruns should replace the same assets rather than create duplicates.
- **Use one absolute root for host and container paths.** Compose binds the selected `WORLDWEAVER_HOST_ROOT` to the identical container target and passes it as `WORLDWEAVER_ROOT`. This preserves generated child Compose bind mounts without adding a host-path translation layer. The installer prompts for this path and defaults to the current directory.
- **Keep package visibility explicit.** The first GHCR package is private by default, while the requested unauthenticated install requires public visibility. The workflow adds source metadata so the package is associated with this repository; an operator makes the first package public and verifies an anonymous pull.
- **Use a safe network default.** The release asset binds the management UI to localhost by default, matching its localhost origin; exposing it to a LAN or public interface is an explicit operator configuration change and must be documented with the Docker-socket trust boundary.
- **Add a Docker build context ignore file.** Exclude local credentials, dependencies, generated output, worktrees, and non-runtime repository material from the build context. This reduces release build cost and prevents accidental context leakage without changing the final runtime image.
- **Target the current supported platform only in v1.** Do not add QEMU or a platform matrix until the native Bun/argon2/Docker CLI dependency set is verified on ARM64.
- **Treat release publication as a trusted maintainer action.** The release workflow accepts only the validated release-tag event, checks out that exact ref, uses immutable action/base-image references, and records image provenance; it does not execute on untrusted pull-request code.

---

## High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review,
> not implementation specification. The implementing agent should treat it as
> context, not code to reproduce.

```mermaid
sequenceDiagram
    participant Maintainer
    participant GitHub as GitHub Release
    participant Action as Release workflow
    participant GHCR
    participant Host as Docker host

    Maintainer->>GitHub: Publish release with tag vX.Y.Z
    GitHub->>Action: release.published
    Action->>Action: Checkout release tag
    Action->>GHCR: Push image :vX.Y.Z and :latest
    Action->>GitHub: Upload compose.yaml and install.sh assets
    Host->>GitHub: Download latest release install.sh
    Host->>GitHub: Installer downloads compose.yaml
    Host->>GHCR: Pull :latest via docker compose
    Host->>Host: Start detached permissions + Worldweaver services
    Host->>Host: Persist DB/shards under selected absolute root
```

The release asset is self-contained except for Docker Engine/Compose and the
host's Docker socket. Its service graph remains the current one:
`worldweaver-permissions` prepares the bind-mounted host tree, then `worldweaver`
starts as the configured host UID/GID, talks to the host Docker daemon, and
reports readiness through `/health`.

---

## Implementation Units

- [x] U1. **Separate release Compose from local source builds**

**Goal:** Make `compose.yaml` runnable from a clean download directory while
preserving local production builds from a source checkout.

**Requirements:** R3, R4, R5, R6

**Dependencies:** None

**Files:**
- Modify: `compose.yaml`
- Create: `compose.local.yaml`
- Modify: `package.json`
- Modify: `setup.sh`
- Modify: `.env.example`
- Modify: `PERMISSIONS.md`
- Create: `install.sh`
- Test: `tests/docker/release-compose.test.ts`

**Approach:**
- Remove the `build` block and source-relative image default from the release
  `worldweaver` service. Use the fixed lowercase image
  `ghcr.io/ericssonxd/worldweaver:latest` while leaving all permissions,
  volumes, socket, environment, security, restart, and healthcheck settings
  unchanged. Use `127.0.0.1` as the release default for `WORLDWEAVER_BIND`; an
  operator can explicitly opt into LAN/public exposure.
- Add `compose.local.yaml` with only the `worldweaver` build target and a local
  image name. Both existing source-checkout production scripts (`docker:prod`
  and `docker:prod:build`) should use `compose.yaml` plus this override, with
  only the latter forcing a rebuild; `compose.dev.yaml` remains independent.
  The base file remains directly usable for the release-image path.
- Stop generating the obsolete `WORLDWEAVER_IMAGE` default in `setup.sh` and
  `.env.example`; the release image is fixed and local builds select their image
  through the override.
- Add `install.sh` as the short public install surface. It reads from
  `/dev/tty` when piped from `curl`, prompts for `WORLDWEAVER_HOST_ROOT` with
  `.` as the default, canonicalizes the path, validates it before any recursive
  permission repair, writes `.env`, downloads `compose.yaml`, and starts the
  project detached. The host path and container target remain identical.
- Before the permissions service performs its existing recursive `chown`, validate
  the raw `WORLDWEAVER_HOST_ROOT` value passed through its environment, rejecting
  relative roots and broad system roots already rejected by
  `src/lib/server/adapters/filesystem/root.ts` (`/`, `/etc`, `/var`, `/dev`,
  `/proc`, `/sys`, plus `/home` and `/root` themselves). Dedicated child
  directories below the current user's home are allowed so the default `.`
  installer path works. Only after validating the host path should the helper
  operate on that same mounted target.
  This keeps a malformed host source from becoming a host-wide mutation while
  preserving valid dedicated absolute directories.

**Patterns to follow:** `compose.dev.yaml`'s explicit separation from
production, `setup.sh`'s UID/GID/socket detection, and `PERMISSIONS.md`'s
absolute-host-path and child-container invariants.

**Test scenarios:**
- Happy path — from a clean temporary directory, the release Compose file
  validates without a build context and resolves the GHCR `:latest` image.
- Happy path — the local override validates with the repository Dockerfile and
  local image name, so a source checkout can still build production locally.
- Edge case — inline UID, GID, Docker socket GID, custom root, and custom port
  values are interpolated without changing the service topology; the helper
  validates the host-root value rather than only its container mount target.
- Error path — a missing Docker socket or invalid/unsafe host root remains a
  clear startup failure before recursive permission repair; no Compose change
  bypasses the existing permission/security contract.
- Security — the release default binds only to localhost; changing
  `WORLDWEAVER_BIND` is an explicit operator decision documented with the
  Docker-socket and host-mount trust boundary.
- Regression — the permissions service still completes before `worldweaver`,
  the selected absolute host root is both bind source and target, and the
  healthcheck continues to target `127.0.0.1:3000/health`.

**Verification:** A downloaded `compose.yaml` can be run without the repository,
while a checkout can still use the documented local build override and existing
Docker-managed shard behavior is unchanged.

---

- [x] U2. **Build and publish release images**

**Goal:** Add the automated GHCR release pipeline and make ordinary CI catch
Dockerfile regressions before a release is published.

**Requirements:** R1, R2, R7, R8

**Dependencies:** U1

**Files:**
- Modify: `Dockerfile`
- Create: `.github/workflows/release.yml`
- Modify: `.github/workflows/ci.yml`
- Create: `.dockerignore`

**Approach:**
- Trigger only on `release.published`. Check out the exact release tag, reject
  tags that do not match `vMAJOR.MINOR.PATCH`, log in to `ghcr.io` with
  `${{ github.actor }}` and `${{ secrets.GITHUB_TOKEN }}`, and grant only the
  required job permissions: `contents: write` for the release asset (which
  includes read access), `packages: write` for GHCR, `attestations: write`, and
  `id-token: write` for the image provenance attestation. Do not run this workflow on
  pull requests or arbitrary branch pushes.
- Build `Dockerfile` with the existing runtime target and push the release tag
  plus `latest` to `ghcr.io/ericssonxd/worldweaver`. Use Docker metadata labels,
  including `org.opencontainers.image.source=https://github.com/EricssonXD/worldweaver`,
  so the package is associated with the repository. Pin the `docker/*` action
  references to full commit SHAs in the release workflow, and pin the two
  production base images in `Dockerfile` to immutable digests while retaining
  the current Bun version and platform target.
- Generate and publish a registry provenance attestation for the pushed image
  digest when the selected GitHub attestation action supports the current
  build-push output. Record the digest in the workflow summary so an operator
  can compare a release tag or `latest` pull with the published build; do not
  pretend that the mutable `latest` tag is an integrity pin.
- Validate the release `compose.yaml` with Docker Compose before publishing it,
  then upload it to the triggering release as the asset named `compose.yaml`.
  Use the runner's preinstalled GitHub CLI or a maintained release-upload action
  with `--clobber`/equivalent so rerunning the workflow replaces the asset.
- Add a non-publishing Docker image build to `ci.yml` after the existing checks.
  It should build the same `Dockerfile`/runtime target without registry login or
  push. This catches broken production images on pull requests and main pushes.
- Add `.dockerignore` entries for `.git`, `.github`, `node_modules`, `.svelte-kit`,
  `build`, `.env*`, `.worktrees`, tests, docs, and other non-runtime material.
  Do not ignore
  `src`, `static`, `migrations`, package manifests, or build configuration needed
  by `bun run build`.

**Patterns to follow:** Existing `.github/workflows/ci.yml` checkout/Bun setup,
GitHub's GHCR `GITHUB_TOKEN` login pattern, and Docker's metadata/build-push
actions. Pin action references according to the repository's adopted CI
security policy; do not introduce long-lived registry secrets.

**Test scenarios:**
- Happy path — publishing `vX.Y.Z` checks out that tag and pushes both
  `ghcr.io/ericssonxd/worldweaver:vX.Y.Z` and `:latest`.
- Happy path — a successful push uploads exactly one `compose.yaml` and one
  `install.sh` asset to the same release; the Compose asset points at `:latest`.
- Error path — a failed Docker build or push prevents the Compose asset upload.
- Error path — a non-conforming release tag is rejected before registry login or
  asset upload.
- Error path — a pull request or ordinary main push runs image validation only;
  it cannot publish to GHCR or mutate a release.
- Edge case — rerunning a published-release workflow replaces the existing
  `compose.yaml` and `install.sh` assets and does not create conflicting copies.
- Security — the workflow has no registry password/PAT, uses least-privilege
  token permissions, action refs are immutable, the release tag is validated,
  image provenance is recorded, and release metadata does not include secrets.

**Verification:** CI proves the Dockerfile builds without publishing; a
published release produces a versioned/publication candidate image and matching
Compose asset from the same source tag; the pushed digest has verifiable
provenance and is recorded for the release.

---

- [x] U3. **Document installation and upgrade operations**

**Goal:** Give operators a copy-paste install, configuration, upgrade, rollback,
and troubleshooting path that matches the published artifacts.

**Requirements:** R3, R4, R5, R8

**Dependencies:** U1, U2

**Files:**
- Modify: `README.md`
- Modify: `PERMISSIONS.md`

**Approach:**
- Replace the generated-project README content with a short deployment-first
  guide: prerequisites (Linux host, Docker Engine with Compose plugin, access to
  `/var/run/docker.sock`), the short `curl | sh` installer command, the prompt's
  `.` default, the default URL (`http://localhost:25555`), the selected absolute
  root, and the first-run setup flow.
- Document optional environment overrides for `WORLDWEAVER_HOST_ROOT`,
  `WORLDWEAVER_BIND`, `WORLDWEAVER_ORIGIN`, `TZ`, `WORLDWEAVER_UID`,
  `WORLDWEAVER_GID`, and `DOCKER_GID`. Explain that the app container uses the
  host Docker socket to manage child game containers and that this is an
  intentional privileged deployment boundary.
- Document normal upgrades as `docker compose pull` followed by detached
  `docker compose up -d`; explain that the SQLite database, shard files, and
  backups remain under the bind-mounted root. Document manual rollback by
  replacing `:latest` with an immutable release tag in the local Compose file.
- Keep source-checkout development and local production-build instructions
  accurate by referencing `compose.local.yaml`; update both `docker:prod` and
  `docker:prod:build` accordingly, and do not tell operators to use
  `compose.dev.yaml` for production.
- Add a first-release operator checklist: publish a release, confirm the GHCR
  package is linked to `EricssonXD/worldweaver`, change its visibility to Public,
  verify an unauthenticated `docker pull`, and verify `install.sh` from a clean
  directory before announcing the installer.

**Patterns to follow:** The existing permission contract in `PERMISSIONS.md`,
Compose's current defaults, and the project's safe operational-error wording.

**Test expectation:** Documentation-only unit; validate every copied URL, image
tag, command, port, root path, and environment variable against U1/U2 before
merging.

**Verification:** A new operator can run the short installer, answer one root
prompt, reach the setup page, restart or upgrade without losing the selected
root, and understand the security and rollback implications without reading
repository source.

---

- [ ] U4. **Verify the release artifact end to end**

**Goal:** Prove the image, release asset, clean-directory install, healthcheck,
and persistence contract before calling the feature complete.

**Requirements:** R1, R2, R3, R4, R5, R7, R8

**Dependencies:** U1, U2, U3

**Files:**
- Modify: `tests/docker/release-compose.test.ts` (created in U1)

**Approach:**
- Keep the automated Docker test opt-in under the existing `RUN_DOCKER_TESTS=1`
  convention. Validate both the base release Compose file and the local build
  overlay with `docker compose config`; do not make ordinary unit test runs
  depend on a running Docker daemon.
- After the first public release exists, run a clean-directory smoke check using
  the exact documented installer URL. Answer the root prompt with `.` and confirm
  the script downloads an asset containing no `build:` dependency, pulls the
  public `:latest` image, starts detached, and returns HTTP 200 from `/health`.
- Create a disposable host root for the smoke check, exercise the first-run setup
  endpoint, stop/restart the Compose project, and assert that the database and
  selected root directories remain available. Do not use `/srv/worldweaver` for
  tests.
- Confirm an unauthenticated `docker pull` succeeds from a clean Docker client;
  this is the release gate for package visibility rather than a token-authenticated
  workflow pull.
- Confirm a subsequent release updates the running app after `pull`/`up -d` while
  preserving the host root and that the version tag remains available for rollback.

**Patterns to follow:** `tests/docker/modrinth.test.ts`'s opt-in Docker behavior,
`tests/integration/smoke.test.ts`'s production-server assertions, and the
repository's temporary-root isolation rules.

**Test scenarios:**
- Integration — release and local Compose files both pass config validation with
  the expected image/build split.
- Integration — a clean directory runs `install.sh`, accepts the `.` default,
  starts detached, and reaches `/health` through the documented port.
- Integration — setup, restart, and upgrade preserve the SQLite database and
  contents under the selected root.
- Integration — anonymous GHCR pull succeeds; a private-package failure is
  treated as a release-blocking operational error.
- Regression — source-checkout local production build and development Compose
  remain usable after the split.

**Verification:** The first published release can be installed from an empty
working directory using the documented installer, the service survives a
restart/upgrade with persistent data, and the immutable release tag provides a
known rollback target.

---

## System-Wide Impact

- **Interaction graph:** GitHub Release → release workflow → Docker build → GHCR
  version/latest tags → release `compose.yaml` asset → host Docker Compose →
  permissions service → Worldweaver app → host Docker socket → child shard
  Compose projects.
- **Error propagation:** Docker build/push failure stops before asset upload;
  asset validation failure stops release publication; image-pull failure is
  surfaced by Compose; app readiness failure is surfaced by the existing health
  status and restart policy.
- **State lifecycle risks:** Replacing the app image must not remove the bind
  mount or SQLite file. `docker compose down`/`up` must leave the host root and
  child shard data intact. `latest` may move, so the exact release tag is the
  rollback invariant.
- **API surface parity:** The downloaded file, source-checkout `compose.yaml`
  plus `compose.local.yaml`, package image name, release asset name, README
  command, and upgrade instructions must all agree.
- **Integration coverage:** Unit checks cannot prove package visibility or
  release asset availability. The first public release needs a clean-directory
  pull/start/health/persistence smoke check.
- **Unchanged invariants:** `/srv/worldweaver` remains the default root;
  `WORLDWEAVER_UID`/`WORLDWEAVER_GID` still match host and child containers;
  `DOCKER_GID` still grants socket access; the app remains read-only except for
  `/tmp` and the bind mount; generated child Compose files remain untouched.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| GHCR packages are private by default, so anonymous installs fail | Make the first package Public, verify an unauthenticated pull, and keep the checklist in `README.md`/`PERMISSIONS.md`. |
| A release workflow builds the wrong source revision | Trigger on `release.published` and explicitly check out `github.event.release.tag_name`. |
| Compose asset is published while the image is missing or broken | Validate Compose and upload only after the build/push step succeeds; make reruns replace the asset. |
| Existing source users rely on `docker compose up --build` | Preserve local production builds through `compose.local.yaml`, update both `docker:prod` and `docker:prod:build`, and document the override. |
| UID/GID or Docker socket GID defaults do not match a fresh host | Keep the existing environment contract and pass `id -u`, `id -g`, and socket GID in the one-line Linux command; support persistent overrides. |
| The root-running permissions helper recursively mutates an unsafe host path | Mirror the server's unsafe-root rejection in the Compose helper before `mkdir`/`chown`, and test rejected paths in the opt-in Docker/config check. |
| Management UI is unintentionally exposed on every host interface | Default the release bind to `127.0.0.1`; require an explicit bind override and document the exposure/trust implications. |
| A mutable image tag or floating action/base image weakens release reproducibility | Keep exact release tags, pin workflow actions and production base images, attest the pushed digest, and record it in the release summary. |
| `latest` changes during an upgrade or rollback | Keep exact release tags, document manual tag pinning, and do not remove old image tags as part of this feature. |
| Docker build context contains local secrets or generated files | Add `.dockerignore`; the final runtime stage should still copy only built output, migrations, and production dependencies. |
| ARM host pulls an image with unsupported native dependencies | Keep v1 on the current supported platform and explicitly defer multi-arch until verified. |
| Release asset URL changes or file is downloaded into an unexpected directory | Use the stable GitHub `releases/latest/download/compose.yaml` URL, require the target directory to own the file, and document project-name/path expectations. |
| App's Docker-socket access expands host compromise impact | Preserve the existing documented trust boundary; do not imply that the container is a sandbox for an untrusted operator. |

---

## Open Questions

### Resolved During Planning

- **What event publishes the image?** `release.published`, using the release tag as the source and immutable image tag.
- **What image name is public?** `ghcr.io/ericssonxd/worldweaver` in lowercase, with `<release-tag>` and `latest` tags.
- **What does the downloaded Compose file pull?** `ghcr.io/ericssonxd/worldweaver:latest`; the file has no source build context.
- **How does local production development keep working?** `compose.local.yaml` overrides only build/image fields on top of the release-safe `compose.yaml`.
- **How does a fresh host match permissions in one line?** Inline `id -u`, `id -g`, and Docker socket GID values, with `.env` overrides for non-default installations.
- **When is the release install considered usable?** Only after the GHCR package is public and a clean client can pull `:latest` anonymously, start the asset detached, and receive HTTP 200 from `/health`.

### Deferred to Implementation

- Exact action versions or commit SHAs, based on the repository's final CI pinning policy.
- Exact provenance-attestation action version and whether its current input
  accepts the build-push digest directly; provenance remains required, with the
  implementation choosing the supported action wiring.
- The first release must be created with a `vMAJOR.MINOR.PATCH` tag; the workflow rejects other tag shapes.
- Exact Docker Compose CLI behavior for `--clobber`/asset replacement on the selected GitHub CLI/action implementation; the workflow must provide equivalent idempotent behavior.

---

## Documentation / Operational Notes

- The release file intentionally follows `latest` for simple installs. Operators
  needing reproducibility can pin the image to the exact release tag after
  downloading the asset.
- The GitHub package must be public before the one-line installer is advertised;
  workflow authentication proves publishing, not anonymous consumption.
- The Docker socket and host bind mount are deliberate administrative privileges.
  The install guide must state this plainly and must not present the image as an
  isolation boundary.
- No migration is needed. Existing startup migrations run against the persistent
  database in the configured root.
- `ponytail: no custom installer, registry proxy, release service, or image
  updater; add only if the one-line Compose contract proves insufficient for
  non-Linux hosts or managed upgrade requirements.`

---

## Sources & References

- `Dockerfile`
- `compose.yaml`
- `compose.dev.yaml`
- `setup.sh`
- `.env.example`
- `.github/workflows/ci.yml`
- `PERMISSIONS.md`
- `src/lib/server/adapters/filesystem/root.ts`
- `src/lib/server/startup/init.ts`
- `src/routes/health/+server.ts`
- `tests/docker/modrinth.test.ts`
- `tests/integration/smoke.test.ts`
- [GitHub: Publishing Docker images](https://docs.github.com/en/actions/publishing-packages/publishing-docker-images)
- [GitHub: Working with the Container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
