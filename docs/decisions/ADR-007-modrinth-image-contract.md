# ADR-007: Modrinth image integration contract

**Status:** Accepted  
**Date:** 2026-07-30  
**Related:** WW-082, WW-083, WW-084

## Context

Worldweaver installs Modrinth modpacks through the pinned `itzg/minecraft-server` image (the same image used for Paper and Vanilla variants). The environment contract for Modrinth modpacks must be frozen and verified rather than copied from memory, because the create-shard and update flows depend on exact variable names and semantics.

## Decision

Use the following environment contract for `minecraft.modrinth` shards, verified against the upstream documentation (docker-minecraft-server readthedocs, "Modrinth Modpacks" section):

| Variable | Value | Meaning |
|---|---|---|
| `TYPE` | `MODRINTH` | Selects the Modrinth modpack install path (equivalent to `MODPACK_PLATFORM=MODRINTH`) |
| `MODRINTH_MODPACK` | exact project ID | The modpack project (ID preferred over slug for reproducibility) |
| `MODRINTH_VERSION` | exact version ID | Pins the exact modpack version; the image never auto-resolves a newer version |
| `VERSION` | Minecraft version | Narrow/validate the resolved modpack version |
| `EULA` | `TRUE` | Required by the image |

`MODRINTH_LOADER` is deliberately **not** set: when `MODRINTH_VERSION` pins an exact
version ID, the image fetches that version directly (no loader filtering) and
installs the mod loader declared in the mrpack's own `index.toml` (forge,
neoforge, fabric, quilt). Worldweaver therefore does not know or persist a
loader — the pack is authoritative.

The manifest `game` block persists `modpackProjectId` and `modpackVersionId` (exact IDs), plus `version` (Minecraft version). These exact IDs are the reproducibility source of truth — the deployment environment is always derived from them.

## Consequences

- A modpack install is reproducible: the same manifest always deploys the same modpack version.
- Updates (WW-084) select a new version ID and re-derive `MODRINTH_VERSION`; the image cleans up old mod files on upgrade/downgrade.
- Readiness requires a longer timeout (10 minutes) because the image downloads and installs the modpack before the server starts.
- Modrinth provides sha1/sha512 hashes, not sha256; checksum verification of the downloaded mrpack is deferred until a managed-download flow exists (catalog `sha256Hash` stays unset).

## Verification

- `tests/docker/modrinth.test.ts` (guarded by `RUN_DOCKER_TESTS=1`) starts a disposable container with the contract and asserts the install path is exercised with a small server-compatible pack.
- Driver unit tests assert the exact env var values (`tests/unit/drivers/modrinth.test.ts`).

## Rejected alternatives

- **`MODRINTH_PROJECTS` with `project:version` syntax** — that mechanism installs individual mods/plugins, not modpacks, and has different version-resolution semantics.
- **`MODRINTH_MODPACK=<project page URL>`** — works but is brittle and does not pin the version.
- **Hosting the mrpack ourselves** — adds a download/checksum pipeline before a second consumer exists (deferred; see consequences).
