---
title: "feat: Import existing Fabric servers"
type: feat
status: completed
date: 2026-08-07
deepened: 2026-08-07
---

# Import Existing Fabric Servers

## Overview

Add a safe migration flow for bringing an existing Minecraft/Fabric world into
Worldweaver when the source is on the Worldweaver host, a different server, or
the user's local computer. All source types should feed one durable import
session; only the transfer mechanism differs. The first implementation slice is the
same-host staged archive path; remote CLI and local-browser transfer follow the
same contract after that path is proven. The user flow starts with import and
source inspection, then creates the target shard from reviewed values.

The first release should import into a newly created Worldweaver shard that has
an explicitly selected, compatible Minecraft/modpack runtime. It should not
silently infer or recreate an arbitrary Fabric installation from a world
archive.

---

## Problem Frame

Worldweaver already owns shard data under a host directory mounted into the
Minecraft container as `/data`, and it already has queued backup/restore
operations with archive preflight and staged extraction. It does not yet have a
migration contract for large external archives.

The existing file upload and URL-download routes buffer complete files with
`arrayBuffer()` and write directly to final paths. That is unsuitable for 5 GB
worlds, cannot resume after interruption, and can leave partial data. The import
flow must stage transfers, verify them, and only then touch a target shard.

A Fabric world is also only the data portion of a server. The target runtime,
Minecraft version, loader, modpack, Java version, memory, ports, and Worldweaver
artifacts must remain managed by Worldweaver.

---

## Requirements Trace

- R1. Import a large existing world from the same Worldweaver host without routing bytes through the browser.
- R2. Import from remote hosts through a short-lived, scoped, resumable transfer command.
- R3. Import from a user's local computer through a resumable browser upload.
- R4. Use one durable import session and state model for all three source modes.
- R5. Verify archive size, checksum, supported layout, path safety, entry types, limits, and available disk before applying data.
- R6. Inspect source contents to produce editable shard/runtime suggestions, require explicit user confirmation, and do not guess Fabric/modpack compatibility from a world folder.
- R7. Preserve existing Worldweaver manifest, Compose, environment, secrets, and backup ownership.
- R8. Create the new shard only after source review/confirmation, then apply data through a stopped-target, isolated-extraction, atomic-swap flow with rollback or manual recovery evidence.
- R9. Make transfer, preflight, apply, failure, cancellation, expiry, and restart states visible in the web UI.
- R10. Prevent conflicting shard mutations while import is applying and audit the complete lifecycle.
- R11. Keep the implementation compatible with Vite SSR development and the production Bun/Docker runtime.
- R12. Cover all source modes and destructive failure paths with unit and production-server integration tests.
- R13. Tell the operator whether data was applied, whether the target was started, and whether the configured readiness check passed; do not claim a playable server when only data transfer was verified.

---

## Scope Boundaries

- The first acceptance slice imports into a newly created empty Worldweaver shard, but the shard is created by the import wizard only after source inspection and confirmation; replacing an already-used shard is deferred until the rollback and operator recovery contract is proven.
- The source archive is always a Worldweaver import archive (`tar.zst`) with an explicit `data/` root. Do not add ZIP, RAR, arbitrary directory traversal, or arbitrary server-side URL fetching initially.
- The default include set is `world/`, `world_nether/`, and `world_the_end/` when present, including their player, advancement, statistics, POI, region, and data files. Explicit optional paths are `config/`, `defaultconfigs/`, `kubejs/`, `ops.json`, and `whitelist.json`; `server.properties`, mods, JARs, libraries, logs, crash reports, Worldweaver manifests, Compose, environment files, backups, runtime resources, ports, and secrets remain target-owned or excluded.
- V1 requires the user to stop or quiesce the source server before capture; Worldweaver cannot reliably stop a remote or local source process.
- V1 supports Fabric-based modpacks through an existing Worldweaver-supported target driver when the exact pack/version and declared Fabric loader are verifiable. Direct arbitrary Fabric-loader installations require a separate runtime-driver decision and are rejected as incompatible rather than guessed.

### Fabric compatibility boundary

| Source | Target | V1 result |
|--------|--------|-----------|
| Fabric world data | Exact supported Fabric modpack/version | Supported after loader/version verification |
| Fabric world data | Non-Fabric or unknown-loader target | Blocked as incompatible |
| Arbitrary Fabric server runtime | No representable Worldweaver target | Unsupported; no runtime inference |
- Do not add SSH orchestration, an always-on source agent, object-storage infrastructure, or multi-shard batch imports.
- Do not make the current file manager a 5 GB migration mechanism; its small-file behavior can remain separate.

### Deferred to Follow-Up Work

- Replacing an existing non-empty shard with automatic rollback of manifest, Compose, environment, and data.
- Direct Fabric loader/server-runtime support when a source cannot be represented by the existing modpack drivers.
- ZIP support and arbitrary server-side URL imports after a reviewed SSRF and archive-parser contract.
- Source-side save/stop orchestration and automatic source restart.
- Shared object-storage multipart uploads and multi-import scheduling.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/server/core/shard.ts` defines shard identity and the `dataDirPath` convention.
- `src/lib/server/drivers/minecraft-shared.ts` and `src/lib/server/drivers/minecraft-modrinth.ts` define target runtime metadata, image/environment generation, and the existing Modrinth loader contract.
- `src/lib/server/use-cases/shards/create-shard.ts` and `src/lib/server/operations/handlers/create-shard.ts` show manifest creation, queued work, shard-root creation, and Compose generation.
- `src/lib/server/operations/worker.ts` and `src/lib/server/adapters/persistence/operation-store.ts` provide the existing durable operation record and globally serialized worker pattern.
- `src/lib/server/operations/handlers/backup-shard.ts` shows source consistency handling, clean stopping, archive creation, and restart cleanup.
- `src/lib/server/operations/handlers/restore-shard.ts` is the closest apply pattern: preflight, isolated extraction, data swap, restart, and retained safety data.
- `src/lib/server/adapters/backup/preflight.ts` provides archive limits and link/device checks, but is backup-specific because it requires an internal backup manifest and `data/` archive prefix.
- `src/lib/server/adapters/filesystem/atomic.ts` provides existing atomic filesystem primitives.
- `src/routes/shards/[id]/files/upload/+server.ts`, `download-from-url/+server.ts`, and `src/lib/server/use-cases/shards/files.ts` show the current non-resumable, whole-body transfer path that must not be reused for large imports.
- `src/routes/shards/[id]/backups/+page.server.ts` and the shard page operation status patterns show how active work is surfaced today.
- `tests/unit/operations/backup-restore-handlers.test.ts`, `tests/unit/adapters/backup-preflight.test.ts`, `tests/unit/use-cases/shard-files.test.ts`, `tests/integration/shard-files.test.ts`, and `tests/integration/smoke.test.ts` are the closest test patterns.
- `AGENTS.md` requires real production-server integration tests for route changes, temporary roots, `bun run check`, `bun test`, and `bun run build`; it also requires respecting the Bun/Vite SSR boundary.

### Institutional Learnings

- `docs/solutions/` has no durable learning files in this checkout.
- `docs/plans/2026-08-02-001-feat-shard-file-management-plan.md` explicitly calls for streaming, staging, limits, cleanup, path validation, and production integration coverage, while noting archive support was not yet safely defined.
- Existing operation work is globally serial and running work is marked interrupted on process restart; import must define durable session cleanup and restart recovery instead of assuming in-memory continuation.
- Host and container bind paths must remain identical and valid; large staging data belongs under the persistent Worldweaver root, not the 256 MiB container `/tmp` tmpfs.

### External References

- OWASP File Upload Cheat Sheet — storage isolation, file and decompressed-size limits, validation, and cleanup.
- OWASP SSRF Prevention Cheat Sheet — private-address blocking, redirect handling, and egress restrictions; relevant if URL pull is added later.
- tus Resumable Upload Protocol 1.0.0 — offset-based resume, expiration, and checksum extension patterns.
- AWS S3 multipart upload documentation — independent part retry and explicit completion/abort lifecycle, useful prior art even without adding S3 in v1.
- Node.js filesystem documentation — streamed file handles and flush/sync behavior for staged data.

---

## Key Technical Decisions

- **One user-facing import session, separate from worker operations.** Same-host staging, remote CLI push, and browser upload update one persisted import session directly. Only an owner-confirmed, attached session enqueues a short-lived `IMPORT_APPLY` worker operation, so a multi-hour transfer does not occupy the globally serialized worker.
- **Stage under the persistent Worldweaver root.** Use a private per-session directory under `<root>/tmp`; same-host sources are byte-copied into it, never hard-linked or symlinked. This avoids container `/tmp` limits and prevents source mutation after attach.
- **Use one resumable HTTP upload contract for CLI and browser clients.** Both send chunks with an upload ID, expected offset, total size, and final digest. A mismatched offset, stale retry, or failed checksum must not advance the staged file.
- **Make the remote CLI a one-shot transfer client, not a daemon.** The web UI creates a short-lived capability; the displayed command reads the token from stdin rather than embedding it in a URL, process arguments, environment, or shell history. The client archives selected source paths locally and pushes bytes without receiving host control.
- **Use an explicit import archive envelope.** The archive must contain `data/` and bounded optional metadata. A fail-closed validator allowlists supported Minecraft data paths and rejects Worldweaver artifacts, secrets, links, devices, duplicate/case-collision entries, traversal, and excessive compressed/expanded size.
- **Keep runtime creation separate from data import while hiding the unsafe gap.** The import session inspects source contents first, then the user reviews/edits the suggested driver/modpack/version and confirms shard creation. Only after `CREATE_SHARD` succeeds can the session bind to the new target and apply data; it never copies source Compose, `.env`, server JARs, Docker metadata, or host paths.
- **Preflight before mutation.** Final byte count and on-disk SHA-256, archive structure, limits, disk reservation, target state, and runtime compatibility must pass before the apply operation stops or changes target data.
- **Apply through one guarded handler and lock every target mutation.** The apply handler owns stop, isolated extraction, swap, readiness, rollback/manual-recovery state, and audit. Start/stop/backup/restore/file mutations must honor the same per-target lock.
- **Attempt automatic rollback after post-swap failure.** If startup or the published-host-port readiness probe fails, stop the target, restore the retained previous tree, and re-probe when applicable. If the journal shows ambiguous trees, rollback fails, or the host crashes mid-recovery, enter `manual_recovery_required`, retain both paths, keep the target locked, and block retry/cleanup until resolved.
- **Define readiness explicitly.** When start-after-import is selected, V1 uses the target deployment's declared TCP readiness port/timeout and reports `succeeded` only after that probe passes. When start is not requested, V1 reports `applied_unverified`; container-running alone is never described as game-level readiness.
- **Use capability tokens, not browser sessions, for CLI uploads.** Generate at least 32 random bytes with a CSPRNG, store only the hash, bind the token to owner, target shard, import session, allowed methods, byte limit, digest, and expiry, and consume/revoke it on completion/cancel/expiry. Prefer stdin delivery; never log the raw token.
- **Limit the first slice to one active import and reserve disk.** A persistent reservation covers staged archive, expanded data, and retained recovery data; a second session is rejected until the first reaches a terminal/cleanup state. This avoids a scheduler and aggregate quota subsystem while protecting the shared root.
- **Do not add arbitrary URL pull in v1.** A URL field without robust DNS, redirect, private-IP, timeout, and egress controls is an SSRF surface. Users can use the CLI or browser upload instead.

---

## Open Questions

### Resolved During Planning

- **How many source locations?** Three: same Worldweaver host, remote server, and local computer; they share one import session.
- **What is the first transfer priority?** Staged local archive first, remote CLI second, browser upload third; all use the same staging/apply contract.
- **What is the target mutation policy?** The import wizard creates a new shard after source review and avoids replacing an established shard.
- **What does “Fabric support” mean for v1?** A compatible Worldweaver target must already be representable by an existing driver, typically an exact Modrinth pack whose declared loader is Fabric. Direct arbitrary Fabric runtime synthesis is outside v1.
- **Where does staging live?** Under the persistent Worldweaver root, not container `/tmp`; the same-host intake directory is `<root>/imports` and is byte-copied into the private session directory.
- **When is the target created?** After the source archive is staged, inspected, and reviewed. The first confirmation accepts the detected source inventory and editable suggestions; the second confirms creating the new shard and importing its data. Backend apply still requires `CREATE_SHARD` success.
- **What is the first shippable slice?** Same-host staged archive import. Remote CLI and local-browser upload remain planned follow-on transport adapters, not a prerequisite for proving the destructive apply path.
- **How many active imports are supported in the first slice?** One active import session globally, with a reserved disk budget; concurrency is deferred until measured demand justifies a scheduler and quota system.
- **What happens after a crash?** Startup inspects import sessions and the fsynced recovery journal before interrupting generic operations or running temp cleanup. Transfer sessions may resume; verify/apply sessions are reconciled by phase. An ambiguous data swap becomes `manual_recovery_required`, retains both tree paths, keeps the target locked, and cannot be retried or cleaned until resolved.

### Deferred to Implementation

- Exact chunk size, request endpoint names, and whether the protocol follows tus directly or a small compatible subset.
- Exact encoding of bounded optional metadata after the fixed path allowlist is implemented; metadata is informational and cannot control target runtime creation.
- Whether checksum calculation is streamed once during upload or verified again from disk at finalize; the final on-disk digest must be authoritative.
- Exact operation progress granularity for archive listing, extraction, and readiness; progress must not be fabricated when the underlying tool cannot report it.
- Exact encoding of optional import metadata after the fixed path allowlist is
  implemented; metadata is informational and cannot control target runtime
  creation.
- Exact CLI packaging/release distribution. It may begin as a documented Bun/Node script before becoming a standalone binary.

---

## High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review,
> not implementation specification. The implementing agent should treat it as
> context, not code to reproduce.

### Source and apply flow

The canonical order is import first, then source inspection, editable shard
suggestions, explicit confirmation, shard creation, and finally data apply. A
transfer can be resumed, but it cannot create or apply a shard merely because
its digest matches.

```mermaid
flowchart TB
    A[Create unbound import session] --> B{Source mode}
    B --> C[Same-host staged archive]
    B --> D[Remote one-shot CLI push]
    B --> E[Local browser archive upload]
    C --> F[Private staged archive]
    D --> F
    E --> F
    F --> G[Finalize size and SHA-256]
    G --> H[Enqueue IMPORT_VERIFY]
    H --> I[Inspect source + preflight compatibility]
    I --> J[Detected inventory and editable shard suggestions]
    J --> K[First confirmation: review/edit source values]
    K --> L[Second confirmation: create shard and import]
    L --> M[Enqueue CREATE_SHARD]
    M --> N{CREATE_SHARD succeeded?}
    N -->|No| O[Show creation failure; keep session recoverable]
    N -->|Yes| P[Continuation binds and enqueues IMPORT_APPLY]
    P --> Q[Extract isolated data tree]
    Q --> R[Atomic data swap]
    R --> S{Start requested?}
    S -->|No| T[Applied unverified; target remains stopped]
    S -->|Yes| U[Start and probe published host port]
    U --> V{Healthy?}
    V -->|Yes| W[Succeeded; retain recovery window]
    V -->|No| X[Rollback or manual recovery]
```

### Import-session and worker state model

The transfer state belongs to the persisted import session. The existing
operation table is used for the bounded `IMPORT_VERIFY` and `IMPORT_APPLY`
phases after transfer finalization; it must not remain `running` while a
remote or browser upload is idle.

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> transferring
    transferring --> paused
    paused --> transferring
    paused --> cancelled
    transferring --> verifying
    transferring --> cancelled
    transferring --> expired
    verifying --> preflight_failed
    verifying --> cancelled
    verifying --> ready_to_create
    ready_to_create --> creating_target
    creating_target --> ready_to_attach
    creating_target --> target_create_failed
    target_create_failed --> ready_to_create
    ready_to_attach --> applying
    applying --> succeeded
    applying --> applied_unverified
    applying --> rolling_back
    applying --> apply_interrupted
    applying --> failed
    rolling_back --> failed
    rolling_back --> rollback_interrupted
    rolling_back --> manual_recovery_required
    transferring --> transfer_interrupted
    transfer_interrupted --> transferring
    transfer_interrupted --> manual_recovery_required
    applying --> apply_interrupted
    apply_interrupted --> rolling_back
    apply_interrupted --> manual_recovery_required
    rollback_interrupted --> manual_recovery_required
```

### Plan dependencies

```mermaid
flowchart TB
    U1[U1 Import contract and runtime gate] --> U2[U2 Durable import sessions]
    U1 --> U3[U3 Staging and preflight]
    U2 --> U3
    U2 --> U4[U4 Same-host staged attach]
    U3 --> U4
    U1 --> U8[U8 Apply, locks, and recovery]
    U2 --> U8
    U3 --> U8
    U8 --> U4
    U2 --> U9
    U3 --> U9
    U4 --> U9[U9 Resumable transfer endpoints]
    U9 --> U5[U5 Remote CLI and browser clients]
    U1 --> U6[U6 Target flow and UI]
    U2 --> U6
    U4 --> U6
    U5 --> U6
    U8 --> U6
    U9 --> U6
    U2 --> U7[U7 Operations and cleanup]
    U3 --> U7
    U6 --> U7
    U8 --> U7
```

---

## Implementation Units

- [x] U1. **Define import archive and compatibility contract**

**Goal:** Establish the safe input boundary and target-runtime rules before
adding transport or destructive behavior.

**Requirements:** R5, R6, R7, R11

**Dependencies:** None

**Files:**
- Create: `src/lib/server/use-cases/imports/contract.ts`
- Create: `src/lib/server/use-cases/imports/compatibility.ts`
- Modify: `src/lib/server/adapters/catalogs/modrinth.ts` if authoritative loader
  metadata is not already exposed
- Modify: `src/lib/server/core/errors.ts` for stable import/compatibility codes
- Modify: `src/lib/server/core/policies/validation.ts` only if a shared
  validation rule is genuinely reusable
- Test: `tests/unit/use-cases/import-contract.test.ts`
- Test: `tests/unit/use-cases/import-compatibility.test.ts`

**Approach:**
- Define the import archive's required `data/` prefix, supported data roots,
  bounded optional metadata, forbidden Worldweaver/runtime artifacts, and
  normalized path rules.
- Define compatibility against the existing target manifest/driver IDs and
  exact selected modpack/version. For Modrinth targets, use authoritative pack
  metadata to verify the declared loader; if loader metadata cannot be
  verified, block rather than assume Fabric. V1 does not infer a loader from a
  world folder and does not add a new driver merely to make an archive appear
  compatible.
- Separate hard blockers from warnings: unsupported target driver, unknown
  Minecraft version, missing required target metadata, or an unrepresentable
  direct Fabric runtime blocks; optional server settings warn.
- Treat the selected Worldweaver target as authoritative for image, modpack,
  loader, Java, memory, port, and secrets. Source metadata may explain a
  warning but must never overwrite runtime creation inputs.

**Patterns to follow:** `ShardManifestV1`, `WorldweaverError`, existing driver
input validation, `minecraft-modrinth.ts`'s exact version pin, and the current
path-guard/error-code conventions.

**Test scenarios:**
- Happy path — an archive manifest describing `data/world`, dimensions, and an
  exact supported target passes contract validation.
- Edge case — optional `config`, `defaultconfigs`, `kubejs`, `ops.json`, or
  `whitelist.json` produce explicit warnings/accepted results while player data
  inside worlds is included and `server.properties`, mods, JARs, and Worldweaver
  artifacts are excluded.
- Error path — absolute paths, `..`, NULs, missing `data/`, unsupported driver,
  missing target version, and forbidden `.env`/Compose entries are rejected.
- Error path — a direct Fabric source with no representable target runtime is
  rejected with an actionable compatibility code.

**Verification:** The importer has a documented, test-backed archive boundary
and cannot silently turn arbitrary server files into Worldweaver configuration.

---

- [x] U2. **Persist import sessions and operation lifecycle**

**Goal:** Add durable transfer state and a short apply-operation handoff without
occupying the globally serialized worker during multi-hour uploads.

**Requirements:** R4, R9, R10, R12

**Dependencies:** U1

**Files:**
- Modify: `src/lib/server/core/operation.ts`
- Modify: `src/lib/server/startup/init.ts` (embedded production migration)
- Modify: `src/lib/server/adapters/persistence/operation-store.ts`
- Modify: `src/lib/server/operations/worker.ts`
- Create: `src/lib/server/core/import.ts`
- Create: `src/lib/server/contracts/mutation-lock.ts`
- Create: `src/lib/server/adapters/persistence/import-store.ts`
- Create: `src/lib/server/adapters/persistence/mutation-lock-store.ts`
- Create: `src/lib/server/use-cases/shards/mutation-lock.ts`
- Modify: `src/lib/server/core/errors.ts` if new import/session codes are needed
- Test: `tests/unit/adapters/import-store.test.ts`
- Test: `tests/unit/use-cases/mutation-lock.test.ts`
- Test: `tests/unit/adapters/operation-worker.test.ts`

**Approach:**
- Add an import-session record with a nullable target shard, owner/actor,
  source mode, private staging path, detected source inventory, expected
  size/digest, received offset, expiry, create operation ID, apply operation
  ID, reviewed target values, auto-apply-after-create flag, and start choice.
  Keep transfer/creation states
  in this session state machine, not in `OperationStatus`.
- Add `IMPORT_VERIFY` and `IMPORT_APPLY` operation kinds. Transfer finalize
  transactionally marks the session `verifying` and enqueues `IMPORT_VERIFY`;
  its handler runs U3's fail-closed preflight and compatibility checks, stores
  detected source inventory, and marks the session `ready_to_create`. The
  owner-confirmed target-creation action stores reviewed values and creates
  `CREATE_SHARD`; after that operation succeeds, the persisted continuation
  binds the target and creates `IMPORT_APPLY` because the final confirmation
  already recorded `autoApplyAfterCreate`. Handlers are registered in U3/U8,
  and no unregistered
  operation can be enqueueable in production.
- Persist transferring, paused, verifying, preflight failure,
  `ready_to_create`, `creating_target`, `target_create_failed`,
  `ready_to_attach`, applying, rolling back, succeeded, `applied_unverified`,
  failed, cancelled, expired, `transfer_interrupted`, `apply_interrupted`,
  `rollback_interrupted`, and `manual_recovery_required`
  states with valid transitions and safe UI messages. Transfer and verification
  cancellation are supported; once `IMPORT_APPLY` begins, cancellation is no
  longer offered.
- On transfer finalize, atomically mark the session `verifying` after
  digest/size verification and enqueue one `IMPORT_VERIFY` operation. The
  verify handler is bounded worker work and does not mutate target data. After
  it succeeds, `ready_to_create` is valid without a target or apply operation.
  The owner-authenticated create action stores reviewed target values,
  `autoApplyAfterCreate`, and creates `CREATE_SHARD`; after successful
  creation, its persisted continuation performs one SQLite transaction that
  binds the target, records the start choice, acquires the target lease, marks
  the session applying, inserts `IMPORT_APPLY`, and stores its operation ID.
  Unique session/operation constraints and idempotent retry prevent duplicate
  creation/apply operations.
- Add a persisted per-target mutation lease/check at the shared operation or
  use-case boundary, plus a single global active-import reservation covering
  staged, expanded, and retained recovery bytes. Reject a second active import
  in the first slice; release the reservation only after terminal cleanup.
- Update every target-mutating route/use-case to honor the lease; a worker-only
  check is insufficient for file upload, start/stop, backup, restore, update,
  command, and delete actions. Every session lookup also enforces owner/target
  predicates and generic not-found responses.
- Add startup classification for active import sessions before generic temp
  cleanup. Interrupted transfer sessions can resume or expire; apply sessions
  retain recovery evidence and are never treated as abandoned scratch data.
  Recovery inspection must run before worker startup and generic reconciliation.
  Import recovery paths are owned by session records, not inferred only from
  operation IDs.

**Patterns to follow:** operation state transitions, `createOperation`,
`updateOperationStage`, startup embedded migrations, `interruptRunningOperations`,
`reconcileShards`, transaction boundaries in the persistence adapter, and
temporary-root cleanup.

**Test scenarios:**
- Happy path — a session persists owner, source mode, nullable target, size,
  digest, offset, expiry, detected inventory, reviewed target values, and
  `autoApplyAfterCreate`, and transitions through valid states; finalize
  enqueues `IMPORT_VERIFY`, verification reaches
  `ready_to_create`, target creation succeeds, and explicit attach atomically
  creates one `IMPORT_APPLY` operation.
- Edge case — duplicate finalize/cancel requests are idempotent; stale or
  out-of-order offsets and invalid state transitions are rejected.
- Error path — expired tokens, target conflicts, restart during transfer, and
  restart during apply become explicit `transfer_interrupted`,
  `apply_interrupted`, or `rollback_interrupted` states without deleting
  referenced paths.
- Error path — a crash between digest verification, session transition, and
  `IMPORT_VERIFY` insertion leaves no `verifying` session without its verify
  operation; a failed/expired `CREATE_SHARD` leaves the source session
  recoverable without binding a bad target; a crash during attach is
  idempotently retryable. A `ready_to_create` session is valid without a target.
- Integration — a transfer does not occupy the worker, while apply and all
  existing target mutations are blocked by the same target lease.

**Verification:** A Worldweaver restart never treats partial transfer as a
completed shard, transfer finalization cannot apply without explicit attach, and
a long upload never holds the global worker running slot.

---

- [x] U3. **Implement streamed staging and fail-closed preflight**

**Goal:** Turn same-host files or finalized upload bytes into a verified staged
archive without whole-file memory buffering or unsafe archive assumptions.

**Requirements:** R1, R5, R6, R7, R11, R12

**Dependencies:** U1, U2

**Files:**
- Create: `src/lib/server/adapters/import/staging.ts`
- Create: `src/lib/server/adapters/import/preflight.ts`
- Create: `src/lib/server/use-cases/imports/inspect.ts`
- Create: `src/lib/server/operations/handlers/verify-import.ts`
- Modify: `src/lib/server/composition.ts` to register `IMPORT_VERIFY`
- Modify: `src/lib/server/adapters/filesystem/root.ts` to create the service-owned
  `<root>/imports` directory with restricted permissions
- Modify: `src/lib/server/use-cases/shards/reconcile.ts` only for import-aware cleanup hooks
- Test: `tests/unit/adapters/import-staging.test.ts`
- Test: `tests/unit/adapters/import-preflight.test.ts`
- Test: `tests/unit/use-cases/import-inspect.test.ts`
- Test: `tests/unit/operations/verify-import-handler.test.ts`

**Approach:**
- Stream bytes into a private session directory under the persistent root while
  calculating a digest. Same-host intake must open regular files from a trusted,
  service-owned `<root>/imports` directory descriptor with no-follow semantics,
  verify the opened descriptor with `fstat`, byte-copy and flush it into
  private staging, then verify the final size/digest. Never attach with hard
  links, symlinks, or shared inodes.
- Validate archive structure before extraction: normalized relative paths,
  the frozen `data/` grammar and include/exclude allowlist from U1, no
  symlink/hard-link/device/FIFO entries, duplicate and case-collision
  rejection, compressed and expanded size limits, file-count limits, metadata
  limits, extraction-time budget, and sufficient space for staged archive,
  expanded data, and the later rollback copy.
- Use a fail-closed, format-aware listing strategy independent of the current
  human-readable `tar -tvf` parser. Parse every archive header, reject every
  malformed/unknown/header entry, hard-link/PAX/GNU extension anomaly,
  duplicate, sparse file, or listing error, and then extract with no-follow and
  no-overwrite semantics from the same canonical entry set. Nothing is allowed
  to appear only after extraction.
- Keep external-import validation separate from internal backup manifest and
  checksum validation. After validation, inspect only allowlisted source data
  and metadata to produce detected dimensions, world/inventory facts, and
  compatibility suggestions. Detected values are labeled unverified and never
  become runtime configuration without user review. Finalize only after the
  on-disk archive digest and exact byte count match the import session.
- Use allowed process-runner tools and production-safe paths; do not use
  container `/tmp` or introduce arbitrary command execution.

**Patterns to follow:** `createBackupArchive` for streamed hashing/archive
lifecycle, `preflightBackupArchive` only for conservative limit semantics (not
its human-readable parser), `atomic.ts`, `process-runner.ts`, path-guard
helpers, and temporary-root isolation. Preserve existing backup behavior rather
than weakening it.

**Test scenarios:**
- Happy path — a valid multi-directory `tar.zst` is copied/received into
  private staging without loading the archive into memory and finalizes with a
  matching size and SHA-256.
- Edge case — exact size limits, empty optional directories, duplicate names,
  case collisions, compressed-size/expanded-size ratios, insufficient disk,
  and a large-file boundary produce deterministic results.
- Error path — traversal, absolute paths, symlinks, hard links, devices, FIFOs,
  malformed entries, PAX/GNU anomalies, source-file mutation during copy,
  disk-full, checksum mismatch, unreadable metadata, and unsupported loader
  evidence leave no completed session and no final target write.
- Integration — `IMPORT_VERIFY` persists a bounded, redacted source inventory
  and editable suggestions, then transitions the unbound session to
  `ready_to_create` without creating a shard or touching target data.

**Verification:** No import path calls `arrayBuffer()` for the archive, no final
data path is written before preflight, and same-host staging cannot share an
inode with the source.

---

- [x] U8. **Apply imports with target locks and recovery**

**Goal:** Execute the finalized `IMPORT_APPLY` operation through the existing
worker while protecting target data and making swap/readiness failure explicit.

**Requirements:** R8, R10, R11, R12, R13

**Dependencies:** U1, U2, U3

**Files:**
- Create: `src/lib/server/operations/handlers/import-shard.ts`
- Create: `src/lib/server/adapters/runtime/readiness.ts`
- Modify: `src/lib/server/composition.ts` to register the finalized handler
- Modify: `src/lib/server/operations/handlers/create-shard.ts` for the
  persisted import continuation after successful creation
- Modify: `src/lib/server/operations/handlers/backup-shard.ts`
- Modify: `src/lib/server/operations/handlers/restore-shard.ts` only if safe
  swap/readiness helpers can be shared without weakening restore behavior
- Modify: `src/lib/server/operations/handlers/update-shard.ts`
- Modify: `src/lib/server/operations/handlers/delete-shard.ts`
- Modify: `src/lib/server/operations/worker.ts` only to ensure unforeseen import
  failures become safe public messages
- Modify: `src/routes/shards/[id]/+page.server.ts` (start/stop/restart/update/
  delete/backup/restore/command/settings actions)
- Modify: `src/routes/shards/[id]/pull/+server.ts` for runtime-pull locking
- Modify: `src/routes/shards/[id]/files/+page.server.ts`
- Modify: `src/routes/shards/[id]/files/upload/+server.ts`
- Modify: `src/routes/shards/[id]/files/download-from-url/+server.ts`
- Modify: `src/lib/server/terminal/socket.ts` for authenticated terminal input
- Modify: `src/lib/server/use-cases/shards/files.ts`
- Modify: `src/lib/server/use-cases/shards/mutation-lock.ts`
- Test: `tests/unit/operations/import-handler.test.ts`
- Test: `tests/integration/import-locking.test.ts`

**Approach:**
- Register `IMPORT_APPLY` in the composition root and wire the persistence
  mutation-lock adapter behind the core contract/use-case boundary. Claim the
  apply operation only after the successful `CREATE_SHARD` continuation has
  atomically bound a `ready_to_attach` session. That continuation owns the
  session bind, start choice, target lease, and operation link; the handler
  rechecks session ownership,
  staged-file identity, digest, and verification state before it owns target
  inspection,
  stop, isolated extraction, data swap, target artifact preservation,
  readiness, and final audit state.
- Enforce the persisted per-target lease at every existing target mutation
  boundary: start, stop, restart, update, delete, backup, restore, terminal
  WebSocket input, terminal command, file upload/download-from-URL, settings,
  and import apply. Acquire before direct mutation or operation enqueue and
  revalidate inside every queued handler; a worker-global active check is not
  sufficient. Use a core lock contract in use-cases and inject its SQLite
  adapter from composition; no use-case imports persistence directly.
- Keep target data application outside the creation handler: the target must
  be a newly created shard whose `CREATE_SHARD` operation succeeded. The
  creation continuation binds only the session that owns that operation and
  has `autoApplyAfterCreate`; the apply handler rejects non-empty/invalid
  targets rather than replacing them.
- Record cancellation checkpoints. Cancellation is accepted during transfer
  and before `IMPORT_APPLY` begins; once the apply operation claims the target,
  cancellation is unavailable. Failures after that point enter rollback or
  `manual_recovery_required` and cannot pretend to cancel safely.
- Persist and fsync a recovery journal and both tree paths before each
  irreversible step. Extract into `<root>/tmp/<operation-id>/restored-data`,
  rewalk with `lstat`, use no-follow/no-overwrite extraction against the
  preflighted entry set, and swap the complete data tree. Retain the previous tree until the
  target deployment's declared TCP readiness probe succeeds by connecting
  from the Worldweaver host to the published `hostPort` on loopback (not the
  container port or Docker bridge). If start was not requested, finish as
  `applied_unverified`; if startup/readiness fails,
  transition through rollback and otherwise persist both paths and
  `manual_recovery_required`. Startup must inspect this journal before generic
  cleanup.
- Redact handler failures before they reach `OperationRecord.message`; raw
  process diagnostics must not be sent to the browser or audit details. Route
  responses, worker records, audit rows, CLI diagnostics, and logs all use the
  same fixed safe message/code mapping and never include archive paths, entry
  names, tokens, or process output.

**Patterns to follow:** `createCreateShardHandler`, `executeRestore`,
`waitForRunning`, `ShardDeploymentSpec.readiness`, `mutationBlocked`,
`operation-store` transitions, and existing Docker runtime/Compose generation.

**Test scenarios:**
- Happy path — a `CREATE_SHARD` success continuation binds the owning
  `ready_to_attach` session, enqueues and completes `IMPORT_APPLY`, swaps data
  into the newly created shard, preserves Worldweaver artifacts, and reports
  the configured TCP readiness result or `applied_unverified` when start was
  not requested.
- Edge case — a `CREATE_SHARD` success for another owner/session, queued or
  running creation, non-empty target data, second import, backup/restore, file
  mutation, terminal WebSocket command, runtime pull, or shard deletion is
  rejected by the same target lease/continuation guard.
- Error path — failed stop, extraction, post-extraction safety walk, swap,
  startup, readiness, cancellation after the apply checkpoint, process crash
  between renames, and rollback failure produce the correct failed/
  `manual_recovery_required` state without false success.
- Integration — real production-server requests and filesystem state prove
  that target mutations are blocked while apply is active and that retained
  recovery paths are not removed.

**Verification:** Only a verified session can mutate a target, every existing
mutation path honors the target lease, TCP readiness is probed against the
published host port, and an apply failure leaves an explicit rollback or
manual-recovery record.

---

- [x] U4. **Add same-host staged import intake**

**Goal:** Prove unbound import session creation, source inspection, reviewed
shard creation, and eventual apply without network transfer complexity.

**Requirements:** R1, R4, R5, R6, R7, R8, R9, R10, R12

**Dependencies:** U2, U3, U8

**Files:**
- Create: `src/lib/server/use-cases/imports/sessions.ts`
- Create: `src/routes/imports/+server.ts`
- Create: `src/routes/imports/[id]/+server.ts`
- Test: `tests/integration/import-staged.test.ts`

**Approach:**
- Create `<root>/imports` as the only same-host intake directory, owned by the
  service with mode `0700`. Enumerate regular prebuilt Worldweaver archives,
  then copy from an opened descriptor with no-follow semantics into the private
  session directory.
- Create an unbound import session after source selection, finalize to
  `verifying`, let `IMPORT_VERIFY` inspect/preflight the archive, and expose
  `ready_to_create` with detected inventory and editable shard suggestions.
  After the user reviews the first confirmation and accepts the final
  “Create shard and import” confirmation, create `CREATE_SHARD`; its persisted
  success continuation binds the target and enqueues `IMPORT_APPLY`.
- Preserve the one-active-session reservation, exact size/digest checks, source
  stopped acknowledgement, owner predicates, and generic not-found responses.
  Do not accept arbitrary host paths, server folders, hard links, or symlink
  shortcuts.
- Keep the route thin: target/session logic belongs in the import use-case and
  adapters; the route only authenticates, parses input, and maps safe errors.

**Patterns to follow:** `src/routes/shards/new/+page.server.ts`, route-to-use-case
boundaries, `scanManifests`, `resolveRoot`, existing error mapping, atomic
filesystem writes, and temporary-root isolation.

**Test scenarios:**
- Happy path — a prebuilt archive from `<root>/imports` is copied into private
  staging, passes `IMPORT_VERIFY`, reaches `ready_to_create` with redacted
  inventory, creates a new target from reviewed values, and then enqueues one
  apply operation after explicit confirmation.
- Edge case — empty source directory, non-archive file, empty archive, missing
  owner, failed target creation, and a reused/expired session show safe states
  without resource enumeration.
- Error path — source path race, symlink/hard-link source, disk-full, digest
  mismatch, duplicate target creation, cancelled session, failed `CREATE_SHARD`,
  and target deletion leave no final data mutation.
- Integration — a production-server build handles unbound session creation,
  staged copy, `IMPORT_VERIFY`, reviewed target creation, explicit attach,
  operation handoff, audit, and filesystem side effects under a temporary root.

**Verification:** The same-host path proves the complete migration value without
requiring a browser or remote transfer protocol.

---

- [x] U9. **Add resumable remote and browser transfer endpoints**

**Goal:** Extend the proven staged session with one safe offset/checksum
protocol for the remote CLI and local-computer archive upload.

**Requirements:** R2, R3, R4, R5, R9, R12

**Dependencies:** U2, U3, U4

**Files:**
- Create: `src/lib/server/use-cases/imports/transfer.ts`
- Create: `src/routes/imports/[id]/upload/+server.ts`
- Create: `src/routes/imports/[id]/finalize/+server.ts`
- Create: `src/routes/imports/[id]/status/+server.ts`
- Modify: `src/hooks.server.ts` for a narrow header-only capability-token boundary
- Test: `tests/integration/import-transfer.test.ts`

**Approach:**
- Add chunk upload with an import/session ID, exact expected offset, total size,
  per-chunk checksum, final SHA-256, expiration, retry-safe idempotency, and
  explicit completion/abort. Serialize each session's state check, reservation
  accounting, append, checksum record, and offset update in one CAS/lock
  boundary; cleanup uses the same boundary. A crash cannot skip or duplicate
  bytes, and an accepted chunk cannot append after cancellation. Stream each
  request to disk and never mark a partial archive complete.
- Enforce one active import session globally in the first slice, a maximum
  archive size, per-request body/time limits, connection/rate limits, and the
  reserved disk budget. Cancellation wins a conditional session-state check
  before cleanup; an already-authorized chunk cannot append afterward.
- Keep browser session authorization for web routes. Freeze this auth table:
  browser session only — `POST /imports`, `GET /imports/:id`, `POST
  /imports/:id/attach`, and `POST /imports/:id/cancel`; browser session or
  bearer capability — `PATCH /imports/:id/upload`, `GET /imports/:id/status`,
  `POST /imports/:id/finalize`, and `POST /imports/:id/abort`. Bearer is
  accepted only on that four-method/path allowlist. The hook rejects bearer
  tokens on every other normalized method/path, rejects insecure external
  requests server-side, and does not allow aliases or redirects to broaden the
  table. Owner/session/target predicates are required on every lookup, and
  generic not-found errors prevent resource enumeration. Tokens are hashed,
  CSPRNG-generated, short-lived, rate-limited, and never placed in URLs or logs.
- Return status/offset/progress data suitable for reconnecting after browser
  reload, CLI retry, or network disconnect. Do not expose arbitrary URL pull.

**Patterns to follow:** route auth/origin handling in `src/hooks.server.ts`,
route-to-use-case boundaries, Worldweaver error response mapping, existing
status endpoints, atomic filesystem writes, and temporary-root isolation.

**Test scenarios:**
- Happy path — chunks append at the expected offset and a reconnect resumes from
  the persisted offset; finalize reaches `verifying`, then
  `IMPORT_VERIFY` reaches `ready_to_attach` only after digest, size, and
  preflight pass.
- Edge case — duplicate retry of an accepted chunk is idempotent; stale,
  out-of-order, oversized, empty, and expired chunks are rejected.
- Error path — capability tokens cannot access target/apply/shard-control
  routes; disconnect, disk-full, checksum mismatch, token reuse, wrong target,
  cancellation race, and unauthenticated access leave staging safe.
- Integration — real production-server requests transfer a fixture archive,
  finalize it, report status after reload, and produce the expected staged file.

**Verification:** Remote and local-computer users can produce the same verified
staged archive without a single request containing the whole file or a token in
the URL.

---

- [x] U5. **Provide remote CLI and browser transfer clients**

**Goal:** Make remote and local-computer sources usable through the shared
resumable protocol without exposing host control or persistent credentials.

**Requirements:** R2, R3, R4, R9, R12

**Dependencies:** U9

**Files:**
- Create: `scripts/worldweaver-import.ts` or the repository's selected CLI entrypoint
- Modify: `package.json` for the documented local CLI entrypoint only if needed
- Create: `src/lib/client/import-upload.ts`
- Test: `tests/unit/import/import-transfer-client.test.ts`
- Test: `tests/integration/import-client.test.ts`

**Approach:**
- The one-shot remote client archives only an explicit source selection after
  the user has stopped and flushed the Fabric server. It always emits the
  required `tar.zst` envelope with `data/` at the archive root, excludes
  Worldweaver/runtime artifacts, streams chunks over HTTPS, retries safely from
  the server offset, and reports progress. It must not accept or persist the
  Worldweaver capability beyond the one transfer.
- The client reads the capability from stdin only; the generated command
  contains no token in a URL, process arguments, or shell history. It rejects
  insecure TLS and redacts authorization from any client diagnostics.
- The browser helper uses `File.slice()` to upload a prebuilt Worldweaver
  `tar.zst` archive, persists only non-secret resume metadata needed to
  reconnect, and makes cancel/expiry visible. It does not accept an arbitrary
  server folder and does not use a single multipart request for the large file.
- Keep client code small and protocol-focused; do not add a daemon, SSH
  orchestration, general CLI framework, or object-storage dependency.

**Patterns to follow:** existing Bun/Node script conventions if present,
`src/lib/client/` conventions, production-server HTTP behavior, and the
project's accessibility/status patterns when the UI consumes the helper.

**Test scenarios:**
- Happy path — the CLI archives an explicit source selection into the required
  `data/`-rooted `tar.zst` envelope and resumes chunk upload from a server-
  provided offset; the browser helper uploads the same fixture archive in
  chunks.
- Edge case — browser reload and CLI retry resume from the persisted offset; a
  missing/expired token stops before sending bytes; a changed source file or
  malformed archive is detected by final digest/preflight failure.
- Error path — source archive/path missing, source process warning not
  acknowledged, network interruption, server restart, target deletion, and
  token rejection produce a retryable/non-success result without corrupting
  staging.
- Integration — a production-server endpoint accepts both client modes and
  records identical final size/digest/session state.

**Verification:** Remote and local-computer users can transfer a 5 GB archive
without a single request containing the whole file or a token in the URL.

---

- [x] U6. **Add import target flow and apply UI**

**Goal:** Let users inspect an imported server, review auto-filled shard
values, confirm twice, and have Worldweaver create the shard and apply data.

**Requirements:** R6, R7, R8, R9, R10, R12, R13

**Dependencies:** U1, U2, U4, U5, U8, U9

**Files:**
- Create: `src/routes/imports/+page.server.ts`
- Create: `src/routes/imports/+page.svelte`
- Create: `src/routes/imports/[id]/+page.server.ts`
- Create: `src/routes/imports/[id]/+page.svelte`
- Test: `tests/integration/import-flow.test.ts`
- Test: `tests/e2e/import-flow.test.ts` if browser test infrastructure is introduced

**Approach:**
- Start with an unbound verified session. Show detected source inventory and
  editable shard suggestions: display name, slug, supported driver, exact
  modpack/version, Minecraft version, Java, memory, CPU, port, and start choice.
  Mark each value as detected, defaulted, or user-edited; unsupported direct
  Fabric runtime remains a blocker.
- Use two confirmations: first the user accepts/edits the detected inventory and
  target suggestions; second they confirm “Create shard and import” with the
  exact include list, disk requirement, source-stopped acknowledgement, start
  choice, and warning summary. Do not create a shard before the second
  confirmation, and do not accept a non-empty target in v1.
- The final confirmation persists reviewed target values and
  `autoApplyAfterCreate`, then reuses `createShardUseCase` to enqueue
  `CREATE_SHARD`. The persisted session continuation binds the target and
  enqueues `IMPORT_APPLY` only after `CREATE_SHARD` succeeds; a failed creation
  leaves no partial target/session binding and remains recoverable.
- Preserve the target's initial stopped state (new shards are normally stopped)
  unless start-after-import is selected. Display the existing runtime TCP
  readiness result rather than assuming container-running means a healthy game
  server.
- Reuse operation/session status patterns. Cancellation is available through
  transfer and verification only; once apply begins it is replaced by recovery
  actions. Show deterministic byte progress for transfer and indeterminate
  status for preflight/extraction/readiness. After failure show whether retry
  reuses staged data, whether rollback succeeded, and whether operator-only
  recovery is required.
- Define one canonical wizard order: source selection, transfer, verification,
  detected inventory review, editable shard form, first confirmation, final
  create/import confirmation, asynchronous shard creation, apply, result.
  Same-host shows the safe `<root>/imports` list and empty/permission states;
  remote shows a token-free copy command plus stdin token instructions; local
  computer accepts a prebuilt archive. Each state survives reload and has a
  message, primary action, secondary action, and safe navigation behavior.
- Define a state-to-UI matrix for queued, transferring, paused,
  `transfer_interrupted`, verifying, preflight failure, ready-to-create,
  creating-target, target-create-failed, ready-to-attach, applying,
  `apply_interrupted`, `applied_unverified`, succeeded, failed, cancelled,
  expired, rolling_back, `rollback_interrupted`, and
  `manual_recovery_required`.
  Transfer shows determinate bytes; preflight/extraction/readiness show
  indeterminate progress with phase text and no invented percentage.
- Add accessible labels, focus movement after state changes, live-region
  announcements for progress, non-color status indicators, keyboard-safe token
  copying, touch-sized controls, responsive review/progress panels, and
  reduced-motion behavior. Never show internal filesystem paths in user copy.

**Patterns to follow:** `src/routes/shards/new/+page.server.ts`, shard page
operation actions, backup/restore page loading, existing error response codes,
and shadcn-svelte UI conventions.

**Test scenarios:**
- Happy path — a verified archive displays detected inventory, accepts edited
  shard values and two confirmations, creates a compatible shard, applies the
  expected data tree, preserves target runtime artifacts, starts when requested,
  and reports the configured readiness result.
- Edge case — missing/unknown detection defaults safely, a first confirmation
  can edit values, a second confirmation is required before creation, queued/
  failed `CREATE_SHARD` shows recoverable progress, and a stopped target
  remains stopped unless selected.
- Error path — incompatible pack/version, insufficient disk, target mutation,
  failed stop, failed extraction, failed swap, failed readiness, interrupted
  apply, rollback success/failure, and expired transfer produce the correct
  recovery state and never report success.
- Integration — production-server requests exercise unbound session creation,
  source inspection, edited target creation, `CREATE_SHARD` continuation,
  `IMPORT_APPLY` enqueue, audit events, filesystem side effects, and status.
- Browser — import-first wizard order, archive-only source selection,
  resumable progress, compatibility confirmation, cancellation cutoff, focus
  management, live announcements, responsive layout, and failure recovery are
  visible and keyboard accessible.

**Verification:** An operator can import a verified world into a newly created
compatible shard from the UI without manually precreating an empty shard,
without touching Worldweaver-owned runtime files, and without losing recovery
information.

---

- [x] U7. **Harden recovery, cleanup, audit, and operations documentation**

**Goal:** Make large imports supportable after crashes, disk pressure, partial
transfers, and operator mistakes.

**Requirements:** R5, R8, R9, R10, R11, R12

**Dependencies:** U2, U3, U6, U8

**Files:**
- Modify: `src/lib/server/startup/init.ts`
- Modify: `src/lib/server/use-cases/shards/reconcile.ts`
- Modify: `src/lib/server/adapters/persistence/audit-store.ts`
- Modify: `README.md`
- Create or modify: `docs/operations/importing-worlds.md`
- Test: `tests/unit/use-cases/reconcile.test.ts`
- Test: `tests/integration/import-recovery.test.ts`

**Approach:**
- On startup, inspect import sessions/journals and reconcile transfer/apply
  phases before calling generic `interruptRunningOperations` or temp cleanup;
  `removeAbandonedTmpDir` must recheck import-session/recovery references and
  never delete a directory referenced by a recoverable session or retained
  rollback.
- Add bounded cleanup for expired sessions and retained rollback data, with
  operator-visible sizes and timestamps. Keep deletion explicit for safety
  copies until automatic retention is documented.
- Replace arbitrary audit details for import events with an allowlisted,
  bounded schema. Derive actor from the authenticated owner, redact tokens and
  source URLs, and retain phase/rollback outcomes even when the worker fails.
- Ensure worker-boundary errors become stable public codes/messages; keep raw
  process diagnostics restricted to operator-only storage if needed.
- Document source preparation (`save-all flush`, stop server, archive selected
  data), runtime compatibility, disk requirements, the three transfer modes,
  failure recovery, and the fact that Worldweaver owns runtime configuration.

**Patterns to follow:** startup migration/recovery, `reconcileShards`, existing
audit event naming, temporary-root isolation, and project operational docs.

**Test scenarios:**
- Happy path — completed imports retain the documented safety window and can be
  cleaned up without touching live shard data.
- Error path — process restart during upload, preflight, extraction, swap, and
  readiness leaves an explicit interrupted/manual-recovery state with paths
  recorded and no silent deletion.
- Error path — expired session cleanup removes only private staging data and
  does not remove a live shard or another actor's import.
- Integration — audit rows contain owner/lifecycle metadata but no raw token,
  sensitive source URL, filesystem path, or unbounded process output.

**Verification:** Operators can recover or clean up every incomplete import and
can diagnose the source, target, phase, and retained data without inspecting
application internals.

---

## System-Wide Impact

- **Interaction graph:** Web import routes and clients create/import sessions;
  staged and resumable adapters update those sessions directly; only explicitly
  attached `ready_to_attach` sessions enqueue `IMPORT_APPLY`; the worker invokes
  the apply handler;
  filesystem adapters stage/preflight/swap data; shard and file mutation paths
  honor the persisted target lease; startup/reconciliation handles interrupted
  sessions; the target driver remains responsible for Compose/runtime readiness.
- **Authentication boundary:** Browser routes continue using the session cookie;
  only narrow upload/chunk/finalize/status methods accept header-only,
  one-session bearer capabilities. The hook must not let a transfer token reach
  target selection, apply, shard control, or unrelated status routes.
- **Error propagation:** Convert stable `WorldweaverError` codes into safe UI
  messages at both route and worker boundaries. Never expose filesystem paths,
  stack traces, raw URLs, tokens, or command output containing secrets; retain
  raw diagnostics only in restricted operator storage if needed.
- **State lifecycle risks:** Transfers can be interrupted, retried, expired, or
  duplicated without holding the worker. Apply can fail after extraction or
  swap. Persist session/recovery references before generic temp cleanup and
  retain explicit staging, rollback, and manual-recovery paths.
- **API surface parity:** Browser and CLI must share offset, digest, expiry,
  finalize, abort, and status semantics. Same-host staging must produce the
  same session state as uploads, and actor/target authorization must be
  enforced consistently across all mutation entry points.
- **Integration coverage:** Unit tests cannot prove request streaming, hook
  authentication, production Bun behavior, Docker bind mounts, restart
  recovery, or real data side effects. Production-server integration tests are
  required for each route boundary and the full apply path; browser coverage is
  required for the end-to-end UI flow.
- **Unchanged invariants:** Existing backup/restore semantics, Worldweaver-owned
  manifest/Compose/environment files, path containment, Docker runtime policy,
  and non-import file manager behavior remain unchanged.

### Component interaction

```mermaid
flowchart TB
    UI[Web import UI] --> Routes[Import routes]
    CLI[One-shot remote CLI] --> Routes
    Routes --> Sessions[Import session store]
    Sessions --> Staging[Persistent staging]
    Sessions --> Verify[Short IMPORT_VERIFY operation]
    Verify --> Preflight[Fail-closed preflight + source inventory]
    Verify --> UI[Review and auto-filled shard form]
    UI --> Create[CREATE_SHARD continuation]
    Create --> Attach[Bind after successful creation]
    Attach --> Worker[Short IMPORT_APPLY operation]
    Worker --> Lock[Per-target mutation lease]
    Lock --> Apply[Staged apply and swap]
    Apply --> Runtime[Existing target driver/readiness]
    Startup[Startup and reconcile] --> Sessions
    Startup --> Staging
    Worker --> Audit[Allowlisted audit store]
```

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| 5 GB transfer exhausts memory or request limits | Stream to persistent staging; use chunked/resumable requests; never call `arrayBuffer()` for the archive. |
| Token abuse exhausts staging disk or bandwidth | Enforce session byte limits, per-request body caps, timeouts, rate/concurrency limits, expiry cleanup, and disk reservation before accepting bytes. |
| Archive traversal, links, devices, duplicates, or decompression bomb | Fail-closed format-aware preflight, allowlist, compressed/expanded/file-count limits, extraction timeout, and post-extraction `lstat` walk. |
| Source world is live and inconsistent | Require source stop/quiesce acknowledgement; document `save-all flush`; do not pretend remote clients can prove source consistency. |
| Target runtime is incompatible with the imported world | Require explicit exact target driver/modpack/version; show blockers and warnings; reject arbitrary Fabric runtime inference. |
| Capability token leaks or crosses the auth boundary | TLS, header-only one-session scope, short expiry, hashed storage, no URL/query logging, transactional consume/revoke, rate limits, and hook-level route restrictions. |
| Same-host source changes during attach | Enumerate regular files under `<root>/imports`, byte-copy into private staging, verify source stability and final digest, and never hard-link/reflink by default. |
| Import races backup/start/stop/file mutation | Persisted per-target lease checked by every mutating route/use-case, not only the worker. |
| Worldweaver restarts mid-transfer or swap | Persist session phase and recovery paths; classify interrupted sessions before generic cleanup; retain live/previous trees; expose manual recovery rather than false success. |
| Worker error leaks paths or process output | Convert handler failures to stable public codes/messages at the worker boundary; keep raw diagnostics restricted and bounded. |
| Insufficient disk space | Reserve for archive, expanded data, and retained rollback; preflight with a safety margin; report required/available bytes. |
| Global operation queue blocks unrelated shards during upload | Keep transfers out of the worker; accept v1 single-worker serialization only for preflight/apply and surface queue state. |
| Direct URL pull becomes SSRF | Exclude arbitrary URL pull from v1; if added later, require DNS/IP/redirect/egress controls and bounded streaming. |
| CLI distribution becomes a second product | Start with a small one-shot transfer client and document its release/source distribution; do not add a daemon, plugin system, or general CLI framework. |

---

## Phased Delivery

### Phase 1 — Safe local import

Implement U1–U3 and U8, then the same-host staged attach portion of U4. Validate
the full import into a newly created compatible shard using an archive prepared
on the same host. This proves the archive contract, target lock, and destructive
apply path before adding network clients.

### Phase 2 — Remote and local transfer

Implement U9 and U5. Add the remote one-shot CLI and browser upload only after
local staged import is reliable; both must exercise the same session and digest
contract.

### Phase 3 — Web flow and operations hardening

Implement U6–U7, add the production-server/browser coverage required by
`AGENTS.md`, document recovery, and run a real multi-gigabyte staging test on a
disposable root before release.

---

## Documentation / Operational Notes

- Document that the source Fabric server must be stopped and flushed before
  archiving, and that the target must be created first with a compatible exact
  modpack/runtime.
- Document the required prebuilt `tar.zst` envelope for same-host and browser
  sources, the CLI's automatic envelope creation, and the explicit include/
  exclude list for world, dimension, player, config, permissions, and runtime
  files.
- Document disk planning: staged archive, expanded data, and retained rollback
  may coexist temporarily; users need substantial free space beyond the world
  size.
- Document that remote CLI transfer requires HTTPS and a live Worldweaver URL;
  the token is entered through stdin and never passed in a URL, argument, or
  persistent shell history.
- Keep import status and recovery language actionable for operators who are not
  reading server logs: distinguish data-applied, `applied_unverified`, readiness
  verified, rollback, and `manual_recovery_required` outcomes.

---

## Sources & References

- Related plan: `docs/plans/2026-08-02-001-feat-shard-file-management-plan.md`
- Related code: `src/lib/server/operations/handlers/restore-shard.ts`
- Related code: `src/lib/server/operations/handlers/backup-shard.ts`
- Related code: `src/lib/server/adapters/backup/preflight.ts`
- Related code: `src/lib/server/drivers/minecraft-modrinth.ts`
- Related code: `src/routes/shards/[id]/files/upload/+server.ts`
- Related code: `src/routes/shards/[id]/files/download-from-url/+server.ts`
- External: OWASP File Upload Cheat Sheet
- External: OWASP SSRF Prevention Cheat Sheet
- External: https://tus.io/protocols/resumable-upload
- External: https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html
