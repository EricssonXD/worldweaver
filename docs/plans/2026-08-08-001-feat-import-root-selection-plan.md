---
title: "feat: Add interactive import root detection and recovery"
type: feat
status: active
date: 2026-08-08
deepened: 2026-08-08
---

# Add Interactive Import Root Detection and Recovery

## Overview

Make uploaded server archives usable without requiring a prebuilt `data/` envelope.
Verification will detect the archive root in a deterministic order, normalize the
selected source into Worldweaver's existing data-only contract, and ask the
operator to choose when detection is ambiguous or unavailable.

This is a follow-up to `docs/plans/2026-08-07-001-feat-fabric-server-import-plan.md`.
The current working implementation recognizes some `worlds/` layouts, but still
fails the session when it cannot choose a root and leaves the page showing
"Waiting for archive verification…". This plan fixes both the detection contract
and the recovery UX.

Detection precedence:

1. A unique valid `server.properties` root is selected automatically.
2. If no valid `server.properties` root exists, a unique valid `.sh` launcher root
   is selected automatically.
3. Multiple candidates, or no marker with one or more safe manual candidates,
   require an interactive root selection.
4. No safe candidates, unsafe/malformed/corrupt archives, and
   resource-exhausting archives remain hard failures and are never made
   selectable.

`server.properties` and shell scripts are detection evidence only. They are never
copied into the target shard and shell scripts are never executed.

---

## Problem Frame

The upload itself completes, but verification currently has no durable way to
represent "the archive is safe enough to inspect, but the root needs operator
input." `verify-import.ts` persists only the final inventory; ambiguous or
missing roots become `preflight_failed`. The import page treats any session with
no inventory as still verifying, so the operator sees a completed byte count and
an indefinite waiting message without an actionable reason.

Root discovery and extraction also make separate decisions. A root selected
later would not currently survive reload, be validated against the archive
checksum, or be honored by the apply handler. The fix must make discovery,
selection, preflight, extraction, persistence, and UI state one flow.

---

## Requirements Trace

- R1. Detect a unique `server.properties` root before trying `.sh` fallback.
- R2. Detect a unique valid `.sh` launcher root only when no valid
  `server.properties` root exists; never execute scripts.
- R3. Represent multiple candidates and markerless archives with at least one
  safe manual candidate as an explicit, owner-scoped root-selection state;
  markerless archives with zero safe candidates remain a clear hard failure.
- R4. Allow the operator to select a safe archive-relative candidate, then rerun
  verification using that exact selection.
- R5. Persist candidates and the selected candidate across reloads and worker
  retries until expiry processing; expired sessions cannot be selected. Bind
  selections to the staged archive digest.
- R6. Use the same selected layout for verification and apply extraction; never
  rediscover a different root during mutation.
- R7. Keep path traversal, symlink/device, duplicate, decompression, size, disk,
  checksum, and target-runtime safeguards unchanged.
- R8. Replace the misleading waiting UI with actionable selection, re-upload,
  cancel, and terminal-failure states.
- R9. Preserve the existing data-only target contract: world data and explicitly
  allowlisted optional paths are imported; runtime/server files remain excluded.
- R10. Cover archive parsing, worker state transitions, persistence, route
  authorization, production HTTP behavior, and accessible UI states.

---

## Scope Boundaries

- Do not execute, source, parse-and-run, or otherwise trust `.sh` contents as
  commands. V1 uses only regular-file metadata and recognized world-layout
  evidence; it does not inspect script contents.
- Do not accept arbitrary host filesystem paths from the browser. Manual choice
  is limited to bounded archive-relative candidates produced by safe inspection.
- Do not import `server.properties`, `.sh`, `eula`, mods, libraries, logs,
  Compose files, `.env` files, secrets, or Worldweaver-owned artifacts.
- Do not replace the existing target runtime, manifest, Compose, environment,
  ports, or secrets based on detected source files.
- Do not add arbitrary URL fetching, a new archive library, or a general-purpose
  file browser.
- Do not change shard replacement, runtime compatibility, rollback, or readiness
  semantics outside the root-selection handoff.

### Deferred to Follow-Up Work

- A free-form archive path entry, if bounded radio/select candidates prove
  insufficient for real archives.
- Operation-owned immutable archive snapshots or replacing the current external
  extractor with a stricter entry-by-entry extractor; this is separate archive
  security hardening. V1 revalidates the existing private staged file before
  preflight/extraction and does not claim to close out-of-band host mutation.
- Content-aware inference of Minecraft versions or loaders from launcher scripts.
- Importing source runtime configuration after a separate security and product
  decision.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/server/adapters/import/preflight.ts` parses ZIP/tar/tar.zst archives,
  enforces path safety, and currently contains the unstaged `worlds/`
  normalization that needs to become selection-aware.
- `src/lib/server/use-cases/imports/contract.ts` defines the canonical `data/`
  allowlist and inventory shape.
- `src/lib/server/use-cases/imports/inspect.ts` joins checksum verification,
  preflight, and inventory generation.
- `src/lib/server/operations/handlers/verify-import.ts` owns verification worker
  state and currently loses safe failure details after writing the operation row.
- `src/lib/server/operations/handlers/import-shard.ts` re-preflights and extracts
  during apply; it must consume the persisted selected layout.
- `src/lib/server/core/import.ts` defines session states and transitions.
- `src/lib/server/adapters/persistence/import-store.ts` persists session state,
  inventory, operation IDs, reservations, and recovery records.
- `src/lib/server/startup/init.ts` embeds schema migrations; new import fields
  belong in a new migration there.
- `src/routes/imports/[id]/+server.ts` owns review/attach/cancel/delete actions
  and is the natural owner for an authenticated root-selection action.
- `src/routes/imports/[id]/+page.svelte` renders the review state but currently
  has no root chooser and renders `preflight_failed` as waiting.
- `src/routes/imports/[id]/status/+server.ts` is the existing capability-scoped
  transfer status pattern; public session serialization must remain allowlisted.
- `tests/unit/adapters/import-preflight.test.ts`,
  `tests/unit/operations/verify-import-handler.test.ts`,
  `tests/unit/adapters/import-store.test.ts`, and
  `tests/unit/operations/import-handler.test.ts` are the closest unit seams.
- `tests/integration/smoke.test.ts` demonstrates production-server route tests;
  route changes require a new import-root integration test under
  `tests/integration/`.

### Institutional Learnings

- `docs/solutions/` contains no durable learnings in this checkout.
- The existing Fabric import plan requires fail-closed archive validation,
  persistent staging, target locks, explicit recovery, safe public errors, and
  production integration coverage.
- Existing selection flows favor automatic selection only for exactly one valid
  candidate; ambiguity must be explicit, deterministic, accessible, and
  recoverable rather than resolved by a heuristic.

### External References

External research is not needed for the implementation approach: the repository
already has the relevant archive safety, resumable upload, persistence, and
worker patterns. The security baseline remains the existing OWASP-informed
preflight contract carried by the related import plan.

---

## Key Technical Decisions

- **Root means the selected archive-relative layout prefix.** Marker-based
  candidates use the server directory containing the marker and recognized world
  data; markerless candidates use the selected prefix containing recognized world
  data. The normalizer maps that root's world tree to `data/world`,
  `data/world_nether`, `data/world_the_end`, or the existing canonical `data/`
  layout.
- **Use valid candidates, not marker count alone.** A `server.properties` file
  counts only when its associated root contains a recognized world layout. If
  several valid roots remain, show them all; do not silently choose the first.
  Bound candidate count, path depth/length, evidence bytes, and public DTO size;
  overflow fails closed instead of truncating.
- **Use marker precedence exactly as requested.** Valid `server.properties`
  candidates suppress `.sh` fallback and markerless candidates. `.sh` candidates
  are considered only when no valid properties candidate exists and suppress
  markerless candidates when uniquely valid. If neither marker class resolves to
  one candidate, manual selection is required.
- **Make canonical and legacy roots mutually exclusive.** A top-level explicit
  `data/` archive is accepted as canonical only when no unrelated legacy root
  would be selected; mixed or overlapping canonical/legacy mappings are rejected
  rather than hidden by canonical-first behavior.
- **Make candidate identity digest-bound.** Candidate IDs are derived from the
  server-computed archive digest, normalized archive-relative mapping, and
  candidate evidence. They are never based on an arbitrary client path.
- **Never execute `.sh` files.** A regular archive entry with a case-insensitive
  `.sh` basename provides evidence only when it is in the candidate server root
  (or its bounded launcher subtree) and that root also contains recognized world
  data. V1 does not inspect or interpret script contents; the filename and safe
  layout evidence are sufficient and avoid creating a shell parsing surface.
- **Persist the minimum root-selection record.** Add dedicated session fields
  for bounded detection candidates, selected mapping, safe verification failure,
  and a monotonic revision. The additive migration must define nullability,
  defaults, old-row behavior, and deletion behavior. Bind the selected mapping
  to the server-computed staged digest and do not reuse mutable recovery metadata.
- **Use an explicit `root_selection_required` session state.** Hard archive,
  checksum, disk, and security failures remain `preflight_failed`; layout
  ambiguity or markerless archives with safe candidates become selectable and
  retain the staged archive and reservation until selection, expiry, cancel, or
  cleanup. Zero safe candidates use the stable `IMPORT_ROOT_NOT_FOUND` failure.
- **Reverify through a fenced worker after selection.** The selection use-case
  performs a compare-and-set on session state, revision, digest, and current
  `verify_operation_id`, persists the selection transactionally with a fresh
  verify operation, and queues one bounded worker. Every inventory/failure,
  cancel, expiry, and startup-recovery mutator uses the same CAS fence; stale
  workers become no-ops without expanding the generic operation schema.
- **Pass the selected mapping through apply.** Apply rechecks staged file type,
  size, and server-computed digest before target stop, then passes the selected
  mapping into preflight and extraction. Existing no-follow, overwrite, and
  bounded format safeguards remain in force; apply never rediscovers a root.
- **Expose safe relative evidence only.** One shared allowlisted serializer owns
  list, detail, review, and capability-status responses. The owner DTO may show
  bounded relative candidate labels, evidence type, detected world roots, and
  warnings; capability status excludes those chooser fields. Neither DTO shows
  staging paths, raw shell contents, host paths, or command output.

---

## Open Questions

### Resolved During Planning

- **What is the root?** The candidate is the selected archive-relative layout
  prefix. Marker-based candidates use the marker's server directory plus
  recognized world data; markerless candidates use the selected prefix containing
  recognized world data. It is normalized to the existing `data/` contract.
- **How are multiple markers handled?** Multiple valid marker roots always enter
  `root_selection_required`; no archive-order or path-depth heuristic chooses
  one silently. Canonical/legacy overlap is rejected before marker precedence.
- **What qualifies as `.sh` evidence?** A regular, case-insensitive `.sh` entry
  whose associated root contains a recognized world layout. V1 uses filename and
  layout metadata only; it never reads, sources, or executes script contents.
- **What happens when no marker exists?** Offer only bounded archive-relative
  prefixes containing recognized world data. One or more safe candidates enter
  `root_selection_required`; zero candidates use the stable missing-root hard
  failure and re-upload/cancel actions. Same-host and CLI sessions remain in
  this state for the browser owner to select; V1 adds no non-browser selector.
- **Which failures are selectable?** Only layout ambiguity or markerless
  candidates are selectable. Unsafe paths, malformed archives, checksum mismatch,
  disk/resource failures, and target integrity failures remain hard failures.
- **Which UI control is used?** Use a labeled radio group with no default when
  multiple roots are valid; order candidates deterministically by evidence class
  then relative path. A selected-layout summary and explicit primary/secondary
  actions remain visible.
- **What is expiry behavior?** Reuse the existing absolute session expiry;
  selection and duplicate submissions cannot extend it. Expiry fences active
  verification, then cleanup releases the reservation and removes bounded
  selection metadata.

### Deferred to Implementation

- The exact candidate ID encoding can be chosen with the final shared layout
  type, but it must be server-derived, digest-bound, and compared on selection.

---

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review,
> not implementation specification. The implementing agent should treat it as
> context, not code to reproduce.*

```mermaid
stateDiagram-v2
    [*] --> verifying: upload finalized
    verifying --> ready_to_create: one valid properties root
    verifying --> ready_to_create: one valid .sh root
    verifying --> root_selection_required: multiple or markerless with candidates
    verifying --> preflight_failed: no candidates or hard failure
    verifying --> expired: expiry
    root_selection_required --> verifying: valid candidate selected
    root_selection_required --> cancelled: cancel
    root_selection_required --> expired: expiry
    preflight_failed --> cancelled: discard
    preflight_failed --> expired: expiry
    ready_to_create --> creating_target: review target
    ready_to_create --> expired: expiry
    creating_target --> applying: shard created
    applying --> succeeded
    applying --> applied_unverified
```

Detection and normalization should be one shared logical pipeline:

```text
raw archive entries
  -> bounded safety parse
  -> candidate discovery (properties, then .sh, then manual candidates)
  -> selected archive-relative layout
  -> canonical data/ entries + inventory
  -> persisted detection/selection
  -> apply extraction using the same selected layout
```

---

## Implementation Units

- [x] U1. **Define candidate discovery and shared layout normalization**

**Goal:** Replace the current fatal root heuristic with a shared, deterministic
candidate/layout contract that supports canonical data roots, server-properties
roots, `.sh` fallback roots, and manual candidates.

**Requirements:** R1, R2, R4, R6, R7, R9

**Dependencies:** None

**Files:**
- Modify: `src/lib/server/adapters/import/preflight.ts`
- Modify: `src/lib/server/use-cases/imports/contract.ts` if the inventory needs a
  public candidate type
- Test: `tests/unit/adapters/import-preflight.test.ts`
- Test: `tests/unit/use-cases/import-contract.test.ts`

**Approach:**
- Parse every archive entry through the existing bounded path/type/size checks
  before candidate discovery. Validate all entries globally before applying the
  selected-root allowlist; never use a prefix test without segment boundaries.
- Build deterministic, bounded candidates using archive-relative prefixes and
  recognized world data; attach evidence without exposing raw file contents.
- Apply precedence: one valid `server.properties` candidate, then one valid
  `.sh` candidate, otherwise return a selection-required result with candidates
  or a safe missing-root result.
- Keep canonical `data/` imports unchanged, but reject archives that also contain
  a separate selectable legacy root or overlapping canonical mappings.
- Return one serializable selected-layout mapping to both canonical entry
  normalization and extraction; remove the current duplicated independent root
  decisions.
- Ignore detection-only server files in the normalized import contract.

**Technical design:** *(Directional guidance, not implementation specification.)*

| Source shape | Candidate validity | Canonical result |
|---|---|---|
| Explicit top-level `data/` | Valid canonical envelope; no competing legacy root | Preserve `data/` |
| Root or wrapper containing `worlds/` | Root has direct world markers such as `level.dat`/`region`, or named supported dimensions; at most one overworld mapping | `data/world...` |
| Root or wrapper containing `world/` dimensions | Root contains supported world roots with exact segment boundaries; reject collisions/mixed roots | `data/world...` |
| Root containing a regular `.sh` | Same root also satisfies one of the recognized world layouts; script is evidence only | Normalize selected world layout |
| No marker | Bounded archive-relative prefixes with recognized world data only | Manual candidate selection or missing-root failure |

**Execution note:** Add characterization tests for the current canonical and
legacy layouts before changing the ambiguity behavior.

**Patterns to follow:** Existing `assertPath`, `validateImportArchive`,
`IMPORT_PREFLIGHT_LIMITS`, and post-extraction link/device walk.

**Test scenarios:**
- Happy path — canonical `data/world` archive passes without marker discovery.
- Happy path — one valid `server.properties` root auto-selects and normalizes
  `worlds/...` into `data/world/...`.
- Happy path — no valid properties root plus one valid `.sh` root auto-selects;
  the script is not executed.
- Edge case — a named `worlds/world` plus dimension roots produces the expected
  canonical world roots and deterministic candidate evidence.
- Edge case — marker casing, nested wrapper prefixes, empty directories, and
  archives without explicit directory entries remain bounded and deterministic.
- Error path — multiple valid properties roots return selection-required
  candidates rather than selecting the first.
- Error path — no marker but safe world-data prefixes return manual candidates;
  no safe candidates return a clear missing-root result.
- Error path — shell names containing metacharacters, control text, or
  misleading nested paths are treated as inert evidence and never executed; the
  detector does not read script contents and only accepts scripts in the bounded
  candidate-root relationship.
- Error path — traversal, absolute paths, links/devices, duplicate/case-collision
  entries, malformed archives, and oversized entries remain hard failures.
- Error path — mixed roots cannot cause two raw entries to normalize to one
  canonical path silently.

**Verification:** Candidate discovery and extraction use one layout model, and
all accepted layouts produce the same canonical inventory as an explicit
data-rooted archive.

---

- [x] U2. **Persist root selection and verification states**

**Goal:** Make candidate lists, selected roots, safe failure details, and
reverification durable across reloads, retries, expiry, and worker restarts.

**Requirements:** R3, R4, R5, R8, R10

**Dependencies:** U1

**Files:**
- Modify: `src/lib/server/core/import.ts`
- Modify: `src/lib/server/adapters/persistence/import-store.ts`
- Modify: `src/lib/server/startup/init.ts`
- Modify: `tests/helpers/migrate.ts`
- Test: `tests/unit/adapters/import-store.test.ts`
- Test: `tests/unit/use-cases/import-state.test.ts`
- Test: `tests/unit/operations/verify-import-handler.test.ts`
- Test: `tests/integration/import-root-selection.test.ts` for the production
  migration/restart path

**Approach:**
- Add `root_selection_required` and its legal transitions to the durable import
  state model, including explicit cancel/expiry behavior.
- Add an additive, idempotent migration for dedicated session fields such as
  `root_detection_json`, `selected_layout_json`, `verification_error_json`, and
  `revision INTEGER NOT NULL DEFAULT 0`; define nullability, defaults, old-row
  behavior, deletion behavior, and update `tests/helpers/migrate.ts` to mirror
  the production schema. Add a migration-path test that starts from the
  production v4 schema and verifies the new migration is idempotent.
- Store opaque candidate IDs, bounded archive-relative display metadata, and the
  selected source-to-`data/` mapping, not host paths or unrestricted listings.
  Bind the selection to the server-side staged digest.
- Allow a selection to transition back to `verifying` and enqueue a fresh verify
  operation in one transaction or equivalent recovery-safe boundary. Repeated
  identical submissions reuse the existing generation; conflicting selections
  fail with a revision conflict. Clear prior inventory/error data when a new
  detection generation begins and define recovery if enqueue fails after commit.
- Fence every worker completion with session revision, digest, and operation ID;
  stale workers become no-ops and cannot overwrite newer inventory/failure data.
  Implement explicit compare-and-set store mutators for selection, inventory,
  failure, cancel, expiry, and startup recovery. Enforce one active verification
  operation per session through the existing transactional operation-store
  pattern; no generic operation payload migration is required.
- Keep hard failures distinguishable from layout-selection states and preserve a
  retryability flag/message suitable for the public session DTO.
- Ensure startup classification and expiry cleanup retain sessions awaiting a
  root choice, honor active verification leases, and release the staging
  reservation only on terminal cleanup with a bounded maximum retention period.
  Keep the staging reservation distinct from the target mutation lease and hold
  it through selection, re-verification, target creation, and apply.
- Define startup behavior for a session left `verifying`: classify and fence the
  interrupted generation before generic operation interruption/cleanup, requeue
  one bounded verification when staged bytes remain valid, or move to a safe
  actionable failure without leaving the session indefinitely verifying. Cleanup
  must not delete staging until the fenced generation is terminal.

**Patterns to follow:** Embedded migrations in `runEmbeddedMigrations`, existing
`ImportSession` transitions, operation IDs, reservation ownership, and startup
classification.

**Test scenarios:**
- Happy path — auto-selected detection persists candidates, method, selected ID,
  digest, and inventory across a fresh store read.
- Happy path — selecting a candidate queues exactly one fresh verification and
  retains the staged archive/reservation.
- Edge case — repeated selection of the same candidate is idempotent; a different
  candidate or stale digest returns a conflict.
- Error path — invalid/foreign candidate IDs, expired sessions, wrong owners, and
  selection after apply are rejected without changing state.
- Error path — hard checksum/safety/disk failures persist safe failure details and
  do not become root-selection prompts.
- Error path — an old worker completion after a newer selection cannot overwrite
  the newer detection, inventory, or failure state.
- Error path — selection versus expiry/cancel/cleanup races leave one consistent
  state and never delete an archive while a verification generation holds it.
- Integration — startup classification preserves a selection-required session and
  cleanup does not delete its staging path before expiry/cancel.
- Integration — migration from the production v4 schema is additive,
  idempotent, and preserves existing sessions with safe null/default values.
- Error path — direct SQL mutators with stale state/revision/operation IDs update
  zero rows and cannot publish or delete another generation.

**Verification:** A browser reload or worker restart preserves the exact root
choice and gives the same next action without rereading mutable recovery metadata.

---

- [x] U3. **Reverify and apply the selected layout**

**Goal:** Ensure verification and final import apply the same persisted root,
with no second heuristic that can choose a different tree.

**Requirements:** R4, R6, R7, R9, R10

**Dependencies:** U1, U2

**Files:**
- Modify: `src/lib/server/use-cases/imports/inspect.ts`
- Modify: `src/lib/server/operations/handlers/verify-import.ts`
- Modify: `src/lib/server/operations/handlers/import-shard.ts`
- Modify: `src/lib/server/adapters/import/preflight.ts`
- Test: `tests/unit/operations/verify-import-handler.test.ts`
- Test: `tests/unit/operations/import-handler.test.ts`
- Test: `tests/unit/use-cases/import-inspect.test.ts`

**Approach:**
- Make inspection return candidate/detection information separately from the
  canonical inventory.
- Auto-select only according to the precedence contract; otherwise persist
  selection-required state without pretending preflight succeeded.
- When a candidate is selected, rerun checksum and bounded preflight through the
  worker using that candidate; do not perform archive parsing in the HTTP route.
- Pass the selected layout into extraction and apply. Reject missing, stale, or
  mismatched selections before stopping the target or changing target data.
- Recheck the private staged file's type, size, and server-computed digest before
  target stop, then pass the persisted selected mapping into final preflight and
  extraction. If the staged file cannot be revalidated, fail before mutation;
  the staged file remains the existing session-owned source of truth and its
  reservation already covers the archive/expanded/recovery ceiling.
- Validate all archive entries globally and retain existing
  path/type/size/duplicate/trailing-data protections. Do not broaden extraction
  to follow links, overwrite pre-existing staged entries, or execute archive
  content; fail closed if the selected mapping cannot meet those guarantees.
- Keep the existing stop, isolated extraction, atomic swap, readiness, rollback,
  and manual-recovery flow. Any extraction failure after target stop follows the
  existing rollback contract; root selection itself must never trigger a second
  independent root discovery.

**Patterns to follow:** `inspectImport`, `createVerifyImportHandler`,
`createImportShardHandler`, and the existing isolated extraction/rollback flow.

**Test scenarios:**
- Happy path — one properties candidate verifies and applies successfully.
- Happy path — a manually selected `.sh`/worlds candidate verifies and applies
  the selected tree, not the first tree in archive order.
- Edge case — the selected root contains optional config/permissions while
  unrelated server files remain excluded.
- Error path — selected candidate no longer matches the staged digest or archive
  entries; apply fails before target stop/swap.
- Error path — verification and extraction are presented different candidate
  metadata; the operation fails closed rather than rediscovering.
- Error path — the staged archive changes between verification and apply; the
  digest/type/size check fails before target stop/swap.
- Error path — verification and extraction receive different selected mappings;
  the operation fails closed rather than rediscovering.
- Error path — existing archive safety checks reject malformed or forbidden
  entries before target mutation.
- Integration — a selected legacy archive results in the same target data tree
  and preserved Worldweaver manifest/Compose files as a canonical archive.

**Verification:** No apply path calls root discovery without the persisted
selection, and a failed selected-root validation leaves target data untouched.

---

- [x] U4. **Add selection and safe status APIs**

**Goal:** Give the authenticated UI a durable way to choose a candidate and see
why verification stopped.

**Requirements:** R3, R4, R5, R8, R10

**Dependencies:** U2, U3

**Files:**
- Modify: `src/lib/server/use-cases/imports/sessions.ts`
- Modify: `src/routes/imports/+page.server.ts`
- Modify: `src/routes/imports/[id]/+server.ts`
- Modify: `src/routes/imports/[id]/status/+server.ts` if capability-scoped status
  needs the same allowlisted DTO
- Modify: `src/routes/imports/[id]/+page.server.ts` if load data needs mapping
- Test: `tests/unit/use-cases/import-sessions.test.ts`
- Test: `tests/integration/import-root-selection.test.ts`

**Approach:**
- Add one owner-authenticated `select_root` use-case/action; accept only an
  opaque candidate ID, exact server-known digest, and expected session revision.
  Never accept an arbitrary host or archive path. Repeating the current choice is
  idempotent while selection is pending; after a hard verification failure the
  existing upload entry creates a new session rather than adding a retry API.
- Keep root selection browser-session-only in V1; same-host/CLI clients share
  server detection/apply semantics but do not gain a new selection authorization
  surface. Do not let capability bearer tokens authorize selection.
- Apply the existing CSRF/strict-origin protection to the browser POST and
  validate bounded body fields and session/state predicates. The CAS and one
  selection generation per session prevent duplicate verification work; selection
  cannot extend the session expiry.
- Serialize one shared allowlisted public session DTO for
  `src/routes/imports/+page.server.ts`, detail/review routes, and capability
  status. Capability-scoped status must exclude candidate labels, evidence,
  world roots, warnings, and selection actions. Do not serialize staging paths,
  shell content, parser output, or raw operation diagnostics; use a generic safe
  fallback for legacy failure rows with no stored error.
- Make repeated requests idempotent and return the current safe DTO with a
  conflict response for stale browser tabs or conflicting selections. Ensure the
  selection persistence and verify-operation enqueue are atomic or recoverable
  if enqueue fails.

**Patterns to follow:** Existing owner checks, `safeError`, capability-scoped
status, and the import route's review/attach action dispatch.

**Test scenarios:**
- Happy path — authorized selection returns `202`, persists the choice, and
  exposes the next verification state without exposing internal paths.
- Happy path — repeated identical selection returns the existing verification
  generation instead of enqueueing duplicate work.
- Error path — unauthenticated, cross-owner, capability-token, stale-digest,
  unknown-candidate, expired, and post-apply requests return safe status
  codes/messages.
- Error path — malformed/oversized request fields and CSRF/origin failures do
  not mutate the session.
- Error path — malformed/unsafe archives, checksum mismatches, and disk failures
  expose re-upload/cancel rather than an expensive retry loop.
- Error path — stale workers and duplicate generations cannot overwrite the
  selected session or enqueue unbounded verification work.
- Integration — a production server accepts upload/finalize, reports
  `root_selection_required`, accepts selection, and eventually reports
  `ready_to_create` with the correct inventory.

**Verification:** The root chooser can be driven entirely through the documented
HTTP contract and survives a page reload.

---

- [x] U5. **Build actionable accessible import states**

**Goal:** Replace the indefinite waiting state with a clear interactive root
chooser and usable failure/retry recovery.

**Requirements:** R3, R4, R8, R10

**Dependencies:** U4

**Files:**
- Modify: `src/routes/imports/[id]/+page.svelte`
- Test: `tests/integration/import-root-selection.test.ts`
- Test: `tests/integration/smoke.test.ts` only if shared authentication/status
  setup is reused

**Approach:**
- Render a labeled `fieldset`/`legend` with keyboard-operable radio options for
  candidates, showing only archive-relative paths, evidence, detected worlds,
  and warnings as escaped text. Do not preselect among multiple candidates.
- Show distinct states for verifying, root selection required, ready to create,
  hard preflight failure, cancelled, and expired; stop polling when a state is
  terminal or selection-required. Zero candidates show the missing-root reason
  and re-upload/cancel actions, not an empty chooser.
- Add explicit Choose root, Re-upload, Cancel, and Remove session actions where
  valid. Re-upload uses the existing `/imports` entry flow: cancel the old
  session, release staging after fencing, then navigate to a new upload. Never
  fabricate progress while the worker parses the archive.
- Announce state changes through the existing live status region and move focus
  to the selection heading when choices become required. Disable the radio group
  while the `202` selection request is pending; preserve the choice on network
  or `409` failure, reconcile the returned server DTO, and announce the recovery
  action.
- Keep the target review and final include confirmation unavailable until a
  selected layout has successfully produced an inventory.
- Use a responsive vertical candidate list with wrapped relative paths, stable
  action order, visible focus, associated errors, minimum touch-sized controls,
  and a selected-layout summary. Destructive cancel/remove actions require the
  existing confirmation pattern.

**State/action/copy matrix:**

| State | Operator sees | Allowed next action |
|---|---|---|
| `verifying` | "Verifying archive…" with indeterminate status | Wait/cancel |
| `root_selection_required` | "Choose the server folder to import" plus candidates | Select root/cancel |
| `preflight_failed` + `IMPORT_ROOT_NOT_FOUND` | "No supported world folder was found" | Re-upload/cancel/remove |
| `preflight_failed` hard error | Safe mapped checksum/archive/disk message | Re-upload/cancel/remove |
| `expired` | "This import expired" | Remove/new upload |
| `ready_to_create` | Existing review form | Review target |
| apply/rollback/manual-recovery states | Existing operation/recovery status | Existing operation-specific actions |

Polling ignores stale responses, stops on terminal/selection states, and
retains the last state through transient fetch errors without inventing
progress.

**Patterns to follow:** Existing import review form, shadcn-svelte controls,
semantic labels, `role="status"`, `aria-live`, and project spacing/token rules.

**Test scenarios:**
- Happy path — one auto-detected root moves from verification to the existing
  review form without exposing a chooser.
- Happy path — multiple candidates render labeled radio choices and selecting one
  returns to verification, then review.
- Edge case — long relative paths, warnings, empty candidate lists, and narrow
  viewports remain readable and keyboard accessible.
- Error path — `preflight_failed` renders its safe message and recovery action
  instead of "Waiting for archive verification…"; legacy rows with null error
  data render a generic safe failure.
- Error path — stale selection responses leave the current choice intact and
  announce the retry/conflict without losing the upload session.
- Error path — candidate labels containing control characters, bidi marks, or
  HTML-like text render as inert text and cannot alter the page.
- Error path — a `202` response resumes polling, while network/`409` failures
  keep the chooser usable, reconcile the current server DTO, and provide an
  explicit next action.
- Integration — a browser-facing production page preserves selection and status
  across reloads.

**Verification:** An operator always sees a finite next action after upload:
review, choose a root, re-upload, cancel, or remove the session.

---

- [x] U6. **Update import documentation and operational evidence**

**Goal:** Make supported archive layouts and recovery behavior match the actual
implementation.

**Requirements:** R1, R2, R3, R8, R9, R10

**Dependencies:** U1, U4, U5

**Files:**
- Modify: `docs/operations/importing-worlds.md`
- Test expectation: none — documentation-only; validate examples during review

**Approach:** Document accepted canonical `data/`, root `worlds/`, wrapped
`server/worlds/`, named dimension, `.sh-marked`, and markerless-manual layouts;
detection precedence; `.sh` non-execution; the interactive chooser; excluded
server files; selection expiry; and the distinction between selection-required
and terminal archive failures. Remove contradictory claims that ZIP support is
both supported and deferred; preserve the actual supported formats in one place.

**Verification scenarios:**
- Documentation review — examples exactly match canonical `data/`, root
  `worlds/`, wrapped `server/worlds/`, named-dimension, `.sh`-marked, and
  markerless-manual layouts and their resulting `data/` tree.
- Documentation review — ambiguous roots and markerless roots with safe
  candidates require choice; zero-candidate, unsafe, checksum, and disk failures
  require re-upload or cleanup.

**Verification:** An operator can prepare an archive and recover a failed import
without reading application source or relying on the old waiting message.

---

## System-Wide Impact

- **Interaction graph:** Upload finalization queues `IMPORT_VERIFY`; verification
  discovers candidates and either completes inventory or persists
  `root_selection_required`; the browser owner selection route queues a fresh
  verification; the review route remains blocked until inventory is ready;
  target creation and apply consume the selected layout.
- **Error propagation:** Hard archive failures keep stable safe codes; selection
  requirements expose bounded candidates; the page receives a safe failure
  message and a finite next action. Raw parser errors remain server/operator
  only.
- **State lifecycle risks:** Selection-required sessions retain staged bytes and
  reservations until expiry/cancel/terminal cleanup. Expiry, cancellation, and
  startup classification must fence active verification generations before
  deleting staging. New verify operations must not race or duplicate an active
  one, and duplicate selections must not extend expiry or hoard the single
  reservation.
- **API surface parity:** Browser, same-host, and remote CLI imports all use the
  same detection and apply contract after staging. V1 root selection is exposed
  only through the owner-authenticated browser route; capability-scoped status
  exposes only the smaller transfer-safe subset and never authorizes selection.
- **Integration coverage:** Unit tests cannot prove upload finalization,
  persistence, route authorization, worker requeue, page polling, or reload
  behavior together. Production-server integration coverage is required for the
  selection loop; browser accessibility verification should inspect the actual
  state transitions without adding a new test framework.
- **Unchanged invariants:** Staging remains resumable and private; target
  mutation remains locked, stopped, isolated, atomic, and rollback-capable;
  runtime compatibility remains explicit; source runtime files remain excluded.

### Unit dependency graph

```mermaid
flowchart TB
    U1[U1 Candidate discovery and normalization] --> U2[U2 Durable state and persistence]
    U1 --> U3[U3 Reverify and apply]
    U2 --> U3
    U2 --> U4[U4 Selection and status APIs]
    U3 --> U4
    U4 --> U5[U5 Accessible UI states]
    U1 --> U6[U6 Documentation]
    U4 --> U6
    U5 --> U6
```

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| The current 369618950-byte failure remains opaque | Persist and display a safe verification code/message; classify layout selection separately from hard preflight failure; stop polling on both states. |
| A unique marker is selected from the wrong backup/example directory | Require recognized world data in the same candidate root; use marker precedence only after candidate validation; show evidence and warnings. |
| Multiple valid `server.properties` roots or `.sh` roots produce silent data loss | Never choose among multiple valid candidates; require explicit selection and bind it to the archive digest. |
| Shell scripts become an execution or secret-exfiltration surface | Never execute or inspect contents; require a bounded regular-file/layout relationship; exclude script bytes from normalized target data and public responses. |
| Verification and apply normalize different roots | Persist one canonical selected-layout object and pass it to both phases; add parity tests. |
| User selection is lost on reload or restart | Dedicated persisted detection/selection data, explicit state transition, and startup/expiry coverage. |
| Candidate list leaks internal files or paths | Emit only bounded archive-relative labels, evidence, world roots, and warnings through an allowlisted DTO. |
| Large archives make repeated detection expensive | Reuse the staged digest and bounded candidate metadata; enforce per-session/owner attempt limits, bounded backoff, a maximum selection generation count, and no expiry extension. |
| An abandoned ambiguous archive hoards the global reservation | Apply a fixed idle TTL for `root_selection_required`, retain the existing global reservation boundary, and clean only after active verification generations are fenced. |
| Existing docs contradict supported formats | Update the operations guide and related plan references together; treat current parser/test behavior as the release contract. |
| Detection snapshots expose sensitive archive details at rest or in logs | Keep bounded selection data under existing private persistence, erase it on expiry/cancel/terminal cleanup, and prohibit candidate labels/evidence in audit or diagnostic logs. |
| A staged archive is replaced between verification and extraction | Recheck the private staged file's type, size, and server-computed digest before target stop; fail closed if identity changes. |
| Existing archive parser/extractor safeguards regress | Preserve the current bounded format/path/type checks and add selected-layout regression coverage before target mutation. |
| Stale workers or cleanup race with a new selection | Use transactional revision/operation fencing, retain the staging reservation while verification is active, and add duplicate-selection/cleanup-race tests. |
| Canonical and legacy roots collide or an archive is replaced between phases | Persist the exact layout/inventory fingerprints and server digest; recheck them before extraction and target mutation, failing closed on any mismatch. |
| Detection metadata overwhelms the worker, database, or browser | Bound candidate count, path depth, evidence bytes, selection generations, retry frequency, and public DTO size; overflow fails closed. |

---

## Phased Delivery

### Phase 1 — Correct the verification contract

Implement U1–U3. Prove detection precedence, candidate persistence, explicit
selection state, and selected-layout parity before changing the UI. This phase
also fixes the current ambiguous-root behavior at the worker boundary.

### Phase 2 — Expose recovery to the operator

Implement U4–U5. Add the selection action, safe status DTO, actionable failure
messages, and accessible chooser. Verify the full production-server selection
loop.

### Phase 3 — Align operations documentation

Implement U6. Document the real archive shapes, detection rules, excluded files,
and recovery outcomes before release.

---

## Documentation / Operational Notes

- Keep staged sessions awaiting root selection under the existing expiry window;
  do not release their reservation merely because verification paused.
- Show the archive digest and relative selected root in operator-facing detail,
  but never show host staging paths or raw shell contents. Selection, conflict,
  stale-worker, and cleanup failures use existing redacted audit conventions;
  candidate labels and evidence are not logged.
- Treat the user's current `preflight failed`/waiting screen as a migration
  symptom: after this work, it must resolve to a safe reason and a finite action.
- Verify both Vite SSR development and production Bun execution for the new
  worker, route, and UI state paths.

---

## Sources & References

- Related completed plan: `docs/plans/2026-08-07-001-feat-fabric-server-import-plan.md`
- Import operations guide: `docs/operations/importing-worlds.md`
- Related code: `src/lib/server/adapters/import/preflight.ts`
- Related code: `src/lib/server/operations/handlers/verify-import.ts`
- Related code: `src/lib/server/operations/handlers/import-shard.ts`
- Related code: `src/lib/server/adapters/persistence/import-store.ts`
- Related code: `src/routes/imports/[id]/+page.svelte`
- Related tests: `tests/unit/adapters/import-preflight.test.ts`
- Related tests: `tests/unit/operations/verify-import-handler.test.ts`
- Related tests: `tests/unit/operations/import-handler.test.ts`
