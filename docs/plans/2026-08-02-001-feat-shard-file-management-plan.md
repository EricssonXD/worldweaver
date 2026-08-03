---
title: "feat: Expand shard file management"
type: feat
status: active
date: 2026-08-02
---

# Expand Shard File Management

## Overview

Extend the shard `/data` file manager beyond listing, search, read-only preview, and rename. Match the useful file operations supported by the reference MCSManager while preserving Worldweaver's path containment, symlink, error-code, and audit conventions.

## Problem Frame

The current UI exposes only browse/search, text preview, and rename. MCSManager's file manager supports a broader lifecycle: create files/directories, delete, copy, move, edit, upload/download, URL downloads, archive/compress, and status/progress reporting. The reference also exposes Linux chmod and Windows disk discovery; those are platform-oriented daemon features and should not be copied into the first shard-scoped slice without a product need.

## Requirements Trace

- R1. Manage files and directories inside a shard's `/data` root.
- R2. Support the core MCSManager operations that fit the current shard model: create, delete, copy, move, edit, upload, download, URL download, and archive extraction/creation.
- R3. Reject traversal, absolute paths, NUL bytes, symlink escapes, invalid names, and unsafe overwrites.
- R4. Surface stable user-facing errors and audit mutating operations.
- R5. Keep the existing list/search/preview/rename behavior unchanged.

## Scope Boundaries

- Do not add Linux permission/chmod management or Windows disk browsing in this iteration.
- Do not add global daemon task accounting; expose only shard-local transfer/archive state if progress is implemented.
- Do not follow symlinks or allow operations outside `/data`.
- Do not add a generalized file-manager abstraction until a second storage root needs the same behavior.
- Do not add full-text content search; retain the existing bounded filename search.

## Context & Research

### Reference operation inventory

The reference `daemon/src/routers/file_router.ts` exposes these file events:

- `file/list`, `file/status`
- `file/touch`, `file/mkdir`
- `file/copy`, `file/move`, `file/delete`
- `file/edit`
- `file/download_from_url`, `file/download_from_url_stop`
- `file/compress` (zip and unzip)
- `file/chmod`, `file/chmod_batch`

Its separate HTTP/file services also support browser downloads and multipart/chunked uploads. `FileManager` additionally provides read/write, rename, path checks, and zip/unzip helpers. Worldweaver already has the equivalent of list, read/preview, search, and rename.

### Relevant Code and Patterns

- `src/lib/server/use-cases/shards/files.ts` — existing path-guarded shard file operations and `WorldweaverError` codes.
- `src/lib/server/adapters/filesystem/path-guard.ts` — containment and symlink protection.
- `src/routes/shards/[id]/files/+page.server.ts` — shard lookup, form actions, and audit events.
- `src/routes/shards/[id]/files/content/+server.ts` — file-content endpoint and error mapping.
- `src/routes/shards/[id]/files/+page.svelte` — current browse/search/preview/rename UI.
- `tests/unit/use-cases/shard-files.test.ts` — real temporary filesystem coverage.
- `src/lib/server/adapters/filesystem/atomic.ts` — existing atomic-write/move pattern.
- Existing `WorldweaverError` codes and audit-store usage should be reused rather than introducing parallel error or logging systems.

### Institutional Learnings

- Preserve the existing Bun/Vite SSR boundary: filesystem code remains in server-side adapters/use-cases and must work in dev SSR as well as the production Bun build.
- Route changes require production-server integration coverage in addition to unit tests.

## Key Technical Decisions

- Keep operations in the existing shard file use-case module unless implementation proves a separate archive/transfer adapter is needed.
- Validate every source and destination through the existing path guard before any filesystem mutation; never trust client-relative paths.
- Default to explicit conflict errors rather than silent overwrite for copy/move/create/upload, matching current rename behavior.
- Use native Node filesystem APIs and installed dependencies already present; do not add a file-manager package.
- Make archive handling an adapter boundary around the repository's existing archive tooling or a small native-compatible implementation; do not expose arbitrary command execution.
- Audit each successful mutation with the existing audit store, including operation and source/destination/path metadata.

## Open Questions

### Resolved During Planning

- The initial scope is shard-local `/data` management, not a general host filesystem browser.
- The first slice excludes `chmod` and Windows disk enumeration because they are platform-specific and not represented by the current shard UI/model.

### Deferred to Implementation

- Exact upload transport (single multipart request versus chunked upload) depends on current SvelteKit request limits and deployment constraints.
- Exact archive formats and size limits should follow existing dependencies/configuration discovered during implementation.
- Whether progress needs polling or can be represented as a completed action should be decided after transfer/archive endpoints are characterized.

## Implementation Units

- [x] U1. **Extend guarded shard file use cases**

**Goal:** Add path-safe create, delete, copy, move, and edit/write operations behind the existing use-case boundary.

**Requirements:** R1, R2, R3, R4, R5

**Dependencies:** None

**Files:**
- Modify: `src/lib/server/use-cases/shards/files.ts`
- Modify: `src/lib/server/core/errors.ts` only if an existing stable code is insufficient
- Test: `tests/unit/use-cases/shard-files.test.ts`

**Approach:** Reuse `resolveDataPath`, `assertValidName`, and `assertNoSymlinkComponents`. Keep directory creation, non-recursive/recursive deletion behavior, destination conflict checks, and bounded text editing explicit. Preserve atomic writes where applicable.

**Patterns to follow:** Existing `renameShardDataEntry`, `readShardDataFile`, `atomic.ts`, and real temporary-directory tests.

**Test scenarios:**
- Happy path — create a file and directory, then list them.
- Happy path — copy and move files/directories within `/data`.
- Happy path — edit a text file and read back the new content.
- Happy path — delete a file and an empty/non-empty directory according to the chosen contract.
- Edge case — reject traversal, absolute paths, NULs, symlink sources, and symlink destinations.
- Error path — reject missing sources and existing destinations without partial writes.
- Error path — reject edits exceeding the configured size limit or attempts to edit directories/binary data.

**Verification:** All new operations are callable without bypassing the path guard, and existing listing/preview/rename tests remain green.

---

- [x] U2. **Add shard file mutation actions and endpoints**

**Goal:** Expose U1 through the shard file route with consistent validation, error mapping, and audit events.

**Requirements:** R1, R2, R3, R4

**Dependencies:** U1

**Files:**
- Modify: `src/routes/shards/[id]/files/+page.server.ts`
- Create or modify: `src/routes/shards/[id]/files/content/+server.ts` if edit requests share the content endpoint
- Test: `tests/integration/` file-management integration coverage using the production server

**Approach:** Add actions/endpoints for create file, create directory, delete, copy, move, and edit. Resolve the shard once per request, map `WorldweaverError` to status/message, and record successful mutations through `writeAuditEvent`. Keep existing rename behavior and response shapes stable.

**Patterns to follow:** Current rename action, content GET endpoint, route error mapping, and audit event conventions.

**Test scenarios:**
- Integration — post create, rename/move, edit, and delete requests against a built production server and assert filesystem side effects.
- Integration — copy a nested directory and verify its contents.
- Error path — unknown shard returns 404; invalid paths/conflicts return 400 with no outside-root mutation.
- Integration — successful mutation writes the expected audit event metadata.

**Verification:** Route actions work in production-server integration tests and preserve existing browser-facing list/search/rename behavior.

---

- [x] U3. **Add transfer support; archive deferred**

**Goal:** Support browser upload/download and download-from-URL for shard data. Archive creation/extraction remains deferred until a safe archive endpoint contract is chosen.

**Requirements:** R1, R2, R3, R4

**Dependencies:** U1, U2

**Files:**
- Modify: `src/lib/server/use-cases/shards/files.ts` or create a focused server adapter under `src/lib/server/adapters/filesystem/`
- Create/modify: `src/routes/shards/[id]/files/upload/+server.ts`
- Create/modify: `src/routes/shards/[id]/files/download/+server.ts`
- Create/modify: `src/routes/shards/[id]/files/download-from-url/+server.ts`
- Modify: `src/lib/server/adapters/filesystem/atomic.ts` if transfer writes need atomic staging
- Test: `tests/unit/use-cases/shard-files.test.ts`
- Test: `tests/integration/` production transfer/archive coverage

**Approach:** Use native streaming/request APIs and existing dependencies. Stage uploads before moving them into `/data`; validate destination and conflict policy before commit. Stream downloads rather than loading whole files. Restrict URL downloads to safe HTTP(S) behavior and enforce destination containment. Bound archive size and reject archive entries that would escape the destination.

**Test scenarios:**
- Happy path — upload a file into the current directory and download it back with the correct content/type.
- Error path — unsafe URL, failed download, interrupted upload, and destination conflict leave no partial final file.
- Integration — production server handles multipart upload, streamed download, and archive request end to end.

**Verification:** Uploads, downloads, and URL downloads are safe against path escape and conflict overwrites. Archive support is a follow-up because the current repository has backup-specific tar tooling but no user-file archive contract.

---

- [x] U4. **Expose the file manager UI**

**Goal:** Add the user controls needed to use the supported operations from the existing shard file page.

**Requirements:** R1, R2, R4, R5

**Dependencies:** U2, U3

**Files:**
- Modify: `src/routes/shards/[id]/files/+page.svelte`
- Test: `tests/e2e/` or the existing browser test location for shard file flows

**Approach:** Extend the existing list/search/preview layout with create file/folder, edit/save, select/delete, copy/move, upload, download, and zip/unzip controls. Reuse current shadcn-svelte components and semantic tokens. Keep destructive actions confirmable and keyboard/accessibility labels explicit. Show operation errors inline and refresh the current listing after success.

**Test scenarios:**
- Happy path — create, edit, rename, move, copy, and delete from the page and observe refreshed listing state.
- Happy path — upload/download and archive controls complete for a nested path.
- Edge case — empty directory, search results, selected multiple entries, and current-directory navigation remain usable.
- Error path — conflict and rejected-path responses are visible without losing the current listing.
- Accessibility — controls have accessible names, forms are keyboard-submittable, and destructive actions require confirmation.

**Verification:** Browser coverage proves the primary user flow rather than only server functions; `bun run check`, `bun test`, and `bun run build` remain clean during implementation.

## System-Wide Impact

- **Interaction graph:** File page actions and content endpoints gain multiple mutation/transfer entry points; listing refresh must invalidate the current route data.
- **Error propagation:** Use-case `WorldweaverError` codes map to route status/message responses; no stack traces or raw filesystem paths should reach the browser.
- **State lifecycle risks:** Uploads and archives need staging/cleanup on failure; copy/move/delete must avoid partial multi-target behavior or report which targets completed.
- **API surface parity:** Existing page actions and the new file endpoints should use one path-validation implementation and consistent conflict semantics.
- **Integration coverage:** Production-server tests are required for multipart upload, streamed download, mutation actions, and archive extraction.
- **Unchanged invariants:** `/data` remains the only accessible root; symlinks remain blocked; existing list/search/preview/rename contracts remain intact.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| Path traversal or archive-slip escapes the shard root | Validate every path and archive entry with the existing guard; add explicit traversal/symlink tests. |
| Large uploads/downloads exhaust memory or leave corrupt files | Stream transfers, stage writes, enforce limits, and clean up temporary files. |
| Copy/delete of directories creates ambiguous partial results | Define conflict/recursion semantics before implementation and test failures with no silent overwrite. |
| Dev SSR differs from production Bun runtime | Keep Bun-specific behavior isolated and verify both dev flow and production build/server. |
| Scope expands into a full MCSManager clone | Ship the shard-local subset first; revisit chmod, disks, task dashboards, and chunk resumability only with a concrete requirement. |

## Documentation / Operational Notes

- Document supported operations, size/conflict limits, and archive formats near the file route or development docs.
- Record any deployment upload-size or timeout configuration required by the chosen transport.
- Add audit event names for each mutating operation.

## Sources & References

- `reference/MCSManager-master/daemon/src/routers/file_router.ts`
- `reference/MCSManager-master/daemon/src/service/system_file.ts`
- `reference/MCSManager-master/frontend/src/hooks/useFileManager.ts`
- `src/lib/server/use-cases/shards/files.ts`
- `src/routes/shards/[id]/files/+page.server.ts`
