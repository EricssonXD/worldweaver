---
title: "feat: Simplify import server runtime selection"
type: feat
status: active
date: 2026-08-08
origin: none
---

# Simplify Import Server Runtime Selection

## Overview

Change the import wizard so it does not require an exact modpack project/version. Imports default to the Docker image's `TYPE=CUSTOM` mode, preserve the regular files from the selected archive, point `CUSTOM_SERVER` at the detected/imported JAR, omit `VERSION`, then create and start the shard. Direct driver/version detection remains available when the user overrides the default.

The existing archive safety, source-stopped acknowledgement, include-set confirmation, atomic data swap, readiness probe, rollback, and recovery behavior remain in place.

---

## Problem Frame

The current import review hardcodes `minecraft.modrinth` and requires Minecraft version, Modrinth project ID, and Modrinth version ID before a shard can be created. That is the wrong contract for a normal Minecraft server archive: the user should not have to identify a modpack when the source is Paper, Vanilla, Fabric, Forge, NeoForge, or Quilt, and should not repeat values that can be inferred from the archive.

The existing import flow strips runtime files and routes every target through an exact Modrinth compatibility gate. The Docker image already supports `TYPE=CUSTOM` with `CUSTOM_SERVER` and no `VERSION`; the import flow needs a small custom driver and must retain the selected archive's regular files so that the configured JAR exists at runtime.

---

## Requirements Trace

- R1. Import review must not require a modpack project or exact modpack version.
- R2. Detect a usable imported JAR from bounded archive metadata when confidence is sufficient.
- R3. Default to a custom JAR runtime with no `VERSION` environment pin; ask only when the JAR path is missing/ambiguous or the user overrides the runtime.
- R4. Preserve regular files from the selected archive and configure `CUSTOM_SERVER` to the imported JAR.
- R5. Start the created server automatically and report readiness through the existing operation state.
- R6. Preserve archive allowlisting, source-stop confirmation, target ownership, atomic apply, rollback, and safe error handling.

---

## Scope Boundaries

- Import defaults to the registered custom-JAR runtime; the existing direct Minecraft runtimes remain optional import overrides.
- Modrinth, CurseForge, and FTB pack selection remains available for the normal new-shard flow; it is not required by the import flow.
- The selected archive's regular files are preserved under the shard data mount, including JARs, mods, scripts, configs, and properties. Archive path traversal, symlinks, devices, FIFOs, malformed entries, and ambiguous root selection remain rejected.
- Detection is best-effort and fail-closed: a missing or ambiguous custom JAR path becomes a user question rather than a silent guess.
- Import will start the target automatically and use the existing TCP readiness check. Leaving the target stopped is outside this change.
- Source-side shutdown, arbitrary runtime reconstruction, and support for unregistered server types remain out of scope.

---

## Context & Research

### Relevant Code and Patterns

- `src/routes/imports/[id]/+page.svelte` currently renders the hardcoded Modrinth target fields and start-choice control.
- `src/routes/imports/[id]/+server.ts` routes review and attach actions into the import use case.
- `src/lib/server/use-cases/imports/sessions.ts` normalizes reviewed values, validates compatibility, creates the target, and links `CREATE_SHARD` to `IMPORT_APPLY`.
- `src/lib/server/use-cases/imports/compatibility.ts` currently accepts only exact Modrinth Fabric targets and must become a direct-driver import gate.
- `src/lib/server/use-cases/imports/inspect.ts` and `src/lib/server/adapters/import/preflight.ts` already provide the safe archive inspection boundary and exclude runtime artifacts from extracted data.
- `src/lib/server/drivers/minecraft-shared.ts` and the direct driver files already create deployments from server type plus Minecraft version.
- `src/lib/server/operations/handlers/import-shard.ts` already starts the target, probes readiness, and rolls back after post-swap failure when `startChoice` is `start`.
- `docs/plans/2026-08-07-001-feat-fabric-server-import-plan.md` defines the existing import safety and recovery invariants; this plan changes runtime selection, not those invariants.
- No applicable durable learning files were found under `docs/solutions/`.

### External References

- None needed; the repository already has direct driver and archive-preflight patterns for this change.

---

## Key Technical Decisions

- **Detect at the archive-inspection boundary, not in the browser.** Runtime hints are derived server-side from bounded filenames and small, allowlisted metadata before excluded runtime files are discarded. No JAR, launcher, or script is executed.
- **Default to the custom driver.** The import target uses `TYPE=CUSTOM`, `CUSTOM_SERVER=<archive JAR>`, and no `VERSION`; direct driver IDs remain available as explicit overrides.
- **Retain the whole regular archive.** Stop filtering JARs, mods, scripts, configs, and server properties during normalization. Keep archive path/type validation and never execute files during extraction; only the configured custom JAR runs after the user confirms the import.
- **Use partial detection.** A detected server JAR is prefilled; missing or multiple candidates leave only the custom-JAR path unresolved. Modpack catalog IDs are not part of the import target contract.
- **Keep a final explicit confirmation.** The user still confirms the source-stopped state and exact include set before mutation, but does not have to select redundant runtime metadata.
- **Start by default and fail safely.** The attach path always records `start`, reusing the existing start/readiness/rollback branch instead of adding another startup mechanism.
- **Reuse the driver registry.** Import choices come from registered direct Minecraft drivers, avoiding a second list that can drift from shard creation.

---

## Open Questions

### Resolved During Planning

- **Are modpack project/version IDs required?** No. Imports use the custom JAR by default; pack catalog selection remains a separate normal-create feature.
- **What happens when the JAR is not uniquely detected?** The review form asks for the custom JAR path inside the imported archive.
- **Should import start the server?** Yes. The requested flow is create then start, with existing readiness verification and rollback.

### Deferred to Implementation

- Exact filename and metadata signatures for each driver/version, limited to evidence that can be read safely from the archive.
- Exact confidence rules when multiple compatible markers are present.
- Whether a detected modpack loader maps directly to a base loader driver or is shown as an unresolved server type; implementation should fail closed rather than infer a catalog pack.

---

## High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.

```mermaid
flowchart TD
    A[Stage archive] --> B[Verify and preflight]
    B --> C[Inspect bounded runtime hints]
    C --> D{JAR confidently detected?}
    D -->|yes| E[Prefill custom JAR path]
    D -->|no| F[Ask only for the JAR path]
    E --> G[Review name, slug, and full archive]
    F --> G
    G --> H[Create TYPE=CUSTOM shard without VERSION]
    H --> I[Apply data]
    I --> J[Start server and probe readiness]
    J -->|ready| K[Succeeded]
    J -->|failed| L[Existing rollback/manual recovery]
```

Detection must remain advisory until the user confirmation and backend driver validation. Runtime files used as evidence are never part of the imported data set.

---

## Implementation Units

- [ ] U1. **Add safe runtime hint detection**

**Goal:** Produce bounded, server-side suggestions for the imported custom JAR during import inspection.

**Requirements:** R2, R6

**Dependencies:** None

**Files:**
- Modify: `src/lib/server/use-cases/imports/contract.ts`
- Modify: `src/lib/server/use-cases/imports/inspect.ts`
- Modify: `src/lib/server/adapters/import/preflight.ts`
- Test: `tests/unit/adapters/import-preflight.test.ts`
- Test: `tests/unit/use-cases/import-inspect.test.ts`

**Approach:**
- Extend the existing bounded inventory/detection result with safe runtime hints for a custom JAR path plus optional direct driver/version evidence.
- Inspect only allowlisted filenames and small text/metadata payloads from the staged archive; never execute launchers or load JARs.
- Use common server and modpack metadata (for example loader markers, pack manifests, and runtime filenames) only as hints for the direct driver/Minecraft version. Do not require, download, or resolve a modpack project/version.
- Recognize existing direct driver markers and extract a version only from authoritative-looking runtime metadata/filename patterns. Leave unresolved fields empty.
- Keep regular runtime files in normalized import entries; preserve archive path/type validation and never execute launchers or JARs during inspection/extraction.

**Patterns to follow:**
- `preflightImportArchive` path and entry validation in `src/lib/server/adapters/import/preflight.ts`.
- `inspectImportInventory` and bounded serialization in `src/lib/server/use-cases/imports/contract.ts`.

**Test scenarios:**
- Happy path — an archive with a unique `server.jar` produces a `server.jar` custom-runtime suggestion.
- Happy path — Fabric, Forge, NeoForge, and Quilt markers remain available as optional direct-runtime evidence.
- Happy path — supported modpack metadata contributes optional hints without making a catalog project/version selection mandatory.
- Edge case — only the driver or only the version is detectable; the other field remains unresolved.
- Error/safety path — conflicting driver/version markers produce a conflict instead of a silent choice.
- Error/safety path — detection never executes a launcher/script, while validated regular runtime files remain present in normalized extracted data.
- Edge case — large or malformed metadata is ignored or rejected within existing inspection limits.

**Verification:**
- Inspection returns safe, bounded JAR hints and preserves every validated regular archive entry for import.

---

- [ ] U2. **Add the custom JAR target**

**Goal:** Replace the Modrinth-only import compatibility requirement with a registered custom-JAR target that requires a safe archive-relative JAR path but no Minecraft version.

**Requirements:** R1, R3, R4, R6

**Dependencies:** U1

**Files:**
- Modify: `src/lib/server/use-cases/imports/compatibility.ts`
- Modify: `src/lib/server/use-cases/imports/sessions.ts`
- Modify: `src/lib/server/core/shard.ts` if the import driver allowlist needs alignment with registered direct drivers
- Test: `tests/unit/use-cases/import-compatibility.test.ts`
- Test: `tests/unit/use-cases/import-sessions.test.ts`

**Approach:**
- Accept the custom import driver plus existing direct Minecraft overrides; reject unknown, non-Minecraft, and catalog-only drivers.
- Validate the custom JAR path through the driver and confirm it exists in the session's full normalized include set. Do not require `minecraftVersion`, `modpackProjectId`, or `modpackVersionId` for the custom target.
- Keep source-stopped, exact-include, revision, owner, expiry, and target-creation checks unchanged.
- Preserve safe error codes while replacing Modrinth-specific incompatibility messages with direct-target messages.

**Patterns to follow:**
- `createShardUseCase` and `DriverRegistry` for authoritative driver validation.
- Existing `reviewImportSession` and `attachImportSession` revision fencing.

**Test scenarios:**
- Happy path — reviewed custom target with display name, slug, and `server.jar` creates a manifest with `minecraft.custom`.
- Happy path — the custom deployment emits `TYPE=CUSTOM` and `CUSTOM_SERVER=server.jar` without `VERSION`.
- Happy path — reviewed Paper/Fabric/Forge/etc. override with a Minecraft version still passes import validation.
- Error path — missing or archive-absent custom JAR is rejected before target creation.
- Error path — Modrinth/CurseForge/FTB catalog targets without pack IDs are rejected as unsupported for import rather than failing on a misleading exact-version check.
- Edge case — a stale revision, changed session, expired session, wrong owner, or unconfirmed include set still fails exactly as before.

**Verification:**
- Import target validation accepts the same direct drivers the normal shard creator can instantiate and no longer calls a Modrinth catalog just to create an imported direct server.

---

- [ ] U3. **Simplify import review UI**

**Goal:** Default the review UI to the detected custom JAR and ask only for an unresolved JAR path.

**Requirements:** R1, R2, R3, R4, R5

**Dependencies:** U1, U2

**Files:**
- Modify: `src/routes/imports/[id]/+page.server.ts`
- Modify: `src/routes/imports/[id]/+page.svelte`
- Modify: `src/routes/imports/+page.svelte` for import copy that currently says Fabric-only
- Test: `tests/integration/import-root-selection.test.ts` or a focused new production import integration test

**Approach:**
- Provide direct Minecraft driver choices from the registered driver set, excluding catalog-only modpack drivers from this import form.
- Initialize the target with `minecraft.custom` and the detected JAR path; expose a custom JAR path field when detection is unavailable or needs correction. Keep direct type/version controls only as explicit overrides.
- Remove Modrinth project/version fields and the import-specific start-choice dropdown. Show that the full regular archive will be imported and the selected JAR will run.
- Preserve accessible labels, error/status announcements, polling, and terminal-state behavior.

**Patterns to follow:**
- Registered driver display names from `src/routes/shards/new/+page.server.ts`.
- Existing shadcn-svelte field/select components and import page polling/action patterns.

**Test scenarios:**
- Integration — production import page for an archive containing `server.jar` pre-fills the custom runtime without requiring modpack fields.
- Integration — an archive without a uniquely detected JAR renders only the custom JAR path question.
- Integration — submitting the review with `minecraft.custom` and `server.jar` persists the reviewed target.
- Integration — the import page no longer claims every source is Fabric-only and no longer renders Modrinth project/version inputs.
- Accessibility — unresolved fields have labels and validation/status text remains available to assistive technology.

**Verification:**
- A user can go from verified archive to direct target review without selecting a modpack project/version, and a confident detection requires no redundant type/version choice.

---

- [ ] U4. **Start imported server automatically**

**Goal:** Make the custom-JAR runtime go through the existing create, apply, start, readiness, and rollback path.

**Requirements:** R4, R5, R6

**Dependencies:** U2, U3

**Files:**
- Modify: `src/lib/server/use-cases/imports/sessions.ts` only if attach needs to enforce the automatic `start` choice
- Modify: `src/lib/server/operations/handlers/import-shard.ts` only if status/error wording needs to reflect the direct runtime flow
- Test: `tests/unit/operations/import-handler.test.ts`
- Test: `tests/integration/import-root-selection.test.ts` or a focused new production import integration test

**Approach:**
- Reuse `createShardUseCase` and `CREATE_SHARD -> IMPORT_APPLY` continuation; do not create a second startup path.
- Always attach with `start`, so `IMPORT_APPLY` starts the generated Compose deployment and probes its declared TCP port.
- Keep failure semantics unchanged: readiness failure rolls back the data swap when possible and enters manual recovery when rollback is ambiguous.
- Assert that the generated manifest and deployment use `minecraft.custom`, `TYPE=CUSTOM`, the selected JAR, and no `VERSION` environment variable.

**Test scenarios:**
- Happy path — a custom-JAR target applies the full regular archive, calls runtime `up`, probes readiness, and ends in `succeeded`.
- Error path — runtime startup/readiness failure performs the existing rollback and records a failed import.
- Error path — startup/rollback interruption preserves manual-recovery state and retained recovery data.
- Integration — a real production HTTP review request persists a custom-JAR target with no version or modpack IDs; handler coverage proves the generated deployment uses `TYPE=CUSTOM` without `VERSION`.

**Verification:**
- A successful import ends with the selected custom JAR started and readiness-confirmed, while existing rollback and recovery guarantees remain intact.

---

## System-Wide Impact

- **Interaction graph:** Archive verification feeds the JAR hint and full include set; the import review feeds custom-driver creation; `CREATE_SHARD` continues into `IMPORT_APPLY`, which starts the target.
- **Error propagation:** Detection uncertainty is a review-state concern; malformed archives remain preflight failures; invalid resolved targets remain stable validation errors; runtime failures use existing operation/import failure codes.
- **State lifecycle risks:** No new import states are needed. The existing `creating_target`, `applying`, rollback, and terminal states remain authoritative.
- **API surface parity:** The browser review payload supports `minecraft.custom`/`customServer` without modpack IDs or a version; normal `/shards/new` modpack creation is unchanged.
- **Integration coverage:** Production HTTP coverage must prove the real review route persists a custom target; handler tests cover full-file extraction and actual start/readiness behavior with an injected runtime.
- **Unchanged invariants:** Owner checks, expiry/revision fencing, source-stop acknowledgement, exact full include set, archive path/type validation, mutation locks, audit events, and atomic swap/recovery remain unchanged.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| No unique server JAR is present | Ask for a safe JAR path and reject paths absent from the archive. |
| The archive contains executable or secret files | Require explicit confirmation, preserve only validated regular archive entries, and never execute anything except the configured custom JAR. |
| Import UI and backend driver allowlists drift | Source choices from `DriverRegistry` and validate again in the backend. |
| Automatic start makes a failed runtime visible later in the flow | Reuse the existing readiness probe, rollback, and manual-recovery path; test startup failure explicitly. |
| Untrusted archive metadata becomes an execution path | Read bounded metadata only; never execute scripts/JARs during inspection/extraction; run only the explicitly selected JAR after confirmation. |

---

## Documentation / Operational Notes

- Update import-facing copy and any operator documentation that currently describes imports as Fabric-only or Modrinth-only; document that `TYPE=CUSTOM` omits `VERSION` and runs the selected imported JAR.
- Keep the normal shard-creation modpack workflow documented separately from direct runtime imports.
- Verification must include `bun run check`, `bun test`, and `bun run build`; route behavior must be checked against a production server as required by `AGENTS.md`.
