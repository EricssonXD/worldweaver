---
title: Refactor shard control panel information architecture
type: refactor
status: active
date: 2026-08-02
---

# Refactor shard control panel information architecture

## Overview

Reorganize the shard detail experience around the operator's most common job: understand the current state, then start/stop/restart the server or open the console. Move low-frequency configuration, maintenance, and destructive actions out of the default page.

This is a UI/information-architecture refactor first. Existing server actions and data contracts should be reused unless the new navigation exposes a missing capability.

## Problem Frame

`src/routes/shards/[id]/+page.svelte` currently puts lifecycle controls, memory, backups/restore, console, Modrinth updates, mods, and deletion into one long 894-line page. The page is technically functional but makes unrelated tasks look equally important.

Observed issues:

- The first screen has identity and lifecycle actions, but no visible resource health despite the server already loading `stats` in `src/routes/shards/[id]/+page.server.ts`.
- Console is a large, high-frequency workspace but appears after memory and backups.
- Files are only exposed as a button; there is no persistent shard-level navigation.
- Memory and auto-restart are presented as immediate main-page controls even though they are occasional configuration changes.
- Backups, restore, updates, mods, and deletion compete with routine operations in the same scroll hierarchy.
- Modrinth-only controls are mixed into the generic shard page instead of being grouped under modpack configuration.
- Stop variants are hidden behind a custom `<details>` menu while the primary lifecycle model is otherwise flat.
- Cards are repeated as a vertical stack, creating a long form-like page rather than a clear control surface.
- The current app shell only exposes `Worldweaver` and `Shards`; it has no shard context/navigation model.
- The page uses Card titles visually, but the accessible snapshot exposes few headings, so semantic hierarchy should be verified during the redesign.

## Requirements Trace

- R1. An operator can determine shard identity, health, and runtime state from the first viewport.
- R2. Start, stop, restart, and console access are the primary actions and remain one interaction away.
- R3. Files, backups, settings, modpack management, and danger actions have clear separate destinations.
- R4. Rare or one-time settings do not dominate the default shard overview.
- R5. Existing safety confirmations, inconsistency warnings, operation progress, and disabled-state rules remain intact.
- R6. The layout works at desktop and narrow mobile widths with keyboard-accessible navigation and controls.

## Scope Boundaries

- Do not redesign the whole application shell or introduce a second UI framework.
- Do not add player analytics, scheduling, permissions, databases, or networking features that the current product does not provide.
- Do not expose raw Compose, container names, host paths, or secrets as new user-facing settings.
- Do not change lifecycle, backup, restore, or reconciliation semantics as part of the first UI pass.

## Audit: Control Frequency

| Frequency | Keep on Overview | Move out of Overview |
|---|---|---|
| Continuous monitoring | Runtime state, operation state, warning/error state, CPU/memory health, port | — |
| Routine operation | Start, graceful stop, restart, use terminal, open Files | Stop escalation details can live in an action menu |
| Occasional maintenance | A small recent-backup summary and active-operation status | Full backup list, restore workflow, Modrinth update flow, mod toggles |
| Configuration | A compact summary such as “4 GB · auto-restart off” | Memory, auto-restart, game version, online mode, whitelist, port, CPU/PID limits |
| One-time/bootstrap | Read-only version and driver summary | Driver selection, pinned modpack/project/version IDs, generated runtime identity |
| Destructive/recovery | Warning banner only when relevant | Restore confirmation, delete-to-trash, reconciliation repair instructions |

## Proposed Information Architecture

Use real route links rather than client-only tabs so each surface is deep-linkable and reload-safe. The shared shard navigation is a small reusable component included by each shard surface:

```text
Shard detail
├── shared navigation    header/nav context
├── Overview             status, health, primary actions, and terminal workspace
├── Files                existing file manager surface
├── Backups              create/list/restore; restore is visually destructive
└── Settings             one page with Runtime, supported Gameplay/Modpack fields, and Danger
```

The terminal stays on Overview because it is a frequent operational task. Do not add a separate Console route in this pass. U1 should create lightweight destination placeholders so every nav link resolves. Do not add Activity or a separate Modpack route.

Recommended overview composition:

1. Breadcrumb and shard header: display name, driver/version, port, status badge.
2. Primary action row: Start or Stop, Restart, Files; show only valid actions for the current state.
3. Health strip: CPU, memory used/allocation, uptime/readiness if available, and active operation.
4. Contextual alert area: inconsistency, startup failure, restore/update progress.
5. Terminal workspace: live output, command input, connection state, and Clear action. Keep it visible on Overview and large enough for routine use, but bounded so the page remains scannable.
6. Recent activity: latest operation and a latest-backup summary, with a link to Backups.
7. Configuration summary: compact read-only values with an “Edit settings” link.
8. Danger link only at the bottom or in Settings > Danger.

The Overview load should stop loading the full backup list and Modrinth mod scan once their dedicated surfaces exist; load only the summary and active-operation data needed for orientation.

The terminal should be the first major workspace after status and health—not buried below backups or configuration.

## Comparisons With Other Panels

The useful pattern across Pterodactyl, Pelican, Crafty Controller, AMP, and the local MCSManager reference is task separation rather than visual imitation:

- **Pterodactyl/Pelican:** a server is opened from a list, then management surfaces are separated into navigation such as Console, Files, Backups, Startup/Configuration, Schedules, and Settings. The console is a normal management destination, not a section buried beneath setup forms.
- **AMP:** routine control and the console are distinct from searchable game settings, scheduled automation, file management, and backups. Its product positioning explicitly emphasizes novice-friendly defaults plus advanced settings when needed.
- **Crafty Controller:** server administration is a collection of focused areas—servers, commands, settings/files, players, and backups—rather than one giant server form.
- **MCSManager reference:** the codebase separates terminal and file-manager concerns into dedicated frontend hooks/surfaces, reinforcing that console and file operations are workspaces.

The recommendation is to adopt the shared hierarchy: **status and lifecycle first; console/files next; maintenance and configuration behind navigation; destructive actions last.** Do not copy their larger feature sets.

## Key Technical Decisions

- **Route-based shard navigation:** add `src/lib/components/shard-navigation.svelte` and render it in each shard surface. This avoids duplicating markup while keeping existing route-local loads and actions intact.
- **Overview is read-heavy:** editable controls move to Settings; Overview shows summaries and links. This reduces accidental writes and visual noise.
- **Terminal stays in Overview:** reuse the current xterm/socket/SSE behavior in the default page. Do not duplicate it in a second route until real usage shows a need for a full-screen console.
- **Preserve route-local action contracts initially:** child pages post to the existing parent endpoint with absolute `/shards/${id}?/action` form targets, or call a small shared route helper only if progressive enhancement requires it. Do not duplicate lifecycle/backup/delete implementations.
- **Shared runtime context:** each page keeps its existing route-local load and the shared navigation only owns URL context. Do not invent a new host/address field; show the existing port only.
- **Progressive disclosure for risk:** graceful stop is primary; Ctrl+C and hard container stop remain in an explicit action menu. Restore/delete require their existing confirmations and live in destructive contexts.
- **Reuse current shadcn-svelte components and tokens:** do not add a new design system, chart dependency, state-management library, or browser-test dependency.

## Visual Thesis

A calm, operator-first control surface: one strong shard header, restrained semantic status colors, compact health information, and focused workspaces instead of a stack of equal-weight cards.

## Interaction Plan

- Keep the primary lifecycle action stable in the header while status changes; update the badge and operation banner without moving the operator's focus.
- Use route-level navigation with visible active/focus states; preserve scroll and browser back behavior per workspace.
- Make advanced stop options, restore confirmation, and danger actions explicit on demand rather than permanently visible.

## Implementation Units

- [ ] U1. **Add shard-level navigation shell**

**Goal:** Create the shared shard header and route navigation without changing server behavior.

**Requirements:** R1, R2, R3, R6

**Dependencies:** None

**Files:**
- Modify: `src/routes/shards/[id]/+page.svelte`
- Create: `src/lib/components/shard-navigation.svelte`
- Create: lightweight placeholder route pages for `backups` and `settings`
- Modify: `src/routes/shards/[id]/+page.svelte` to render shared navigation
- Modify: `src/routes/shards/[id]/files/+page.svelte` to render shared navigation
- Test: `tests/integration/shard-ui.test.ts`

**Approach:** Add a shared navigation component with breadcrumb context and links for Overview, Files, Backups, and Settings. Render it in each shard surface so navigation never dead-ends. Use semantic `<nav>`, `aria-current="page"`, and real links. Keep route data and form actions local to each page.

**Patterns to follow:** Existing SvelteKit nested route pattern in `src/routes/shards/[id]/files/`; current Button, Badge, Card, and Input components.

**Test scenarios:**
- Happy path: authenticated owner opens a shard and sees the active Overview link plus all supported destinations.
- Happy path: each destination link resolves to the correct shard-scoped URL and preserves shard identity.
- Edge case: narrow viewport keeps navigation usable without horizontal clipping or inaccessible overflow.
- Accessibility: keyboard focus is visible, the active destination exposes `aria-current`, and the layout exposes a meaningful heading hierarchy.

**Verification:** The shard is understandable before scrolling, and every major task has a visible destination.

- [ ] U2. **Make Overview status-first**

**Goal:** Reduce the default page to orientation, health, routine lifecycle actions, and concise summaries.

**Requirements:** R1, R2, R4, R5

**Dependencies:** U1

**Files:**
- Modify: `src/routes/shards/[id]/+page.svelte`
- Modify: `src/routes/shards/[id]/+page.server.ts`
- Test: `tests/integration/shard-ui.test.ts`

**Approach:** Render health values already loaded by the server (`stats`) instead of adding a new metrics system. Keep Start/Stop/Restart, the Overview terminal, and Files as the primary workspace/actions. Replace full backup/config/danger forms with compact summaries and links. Preserve inconsistency/startup/operation alerts at the top. Limit Settings in this pass to the mutations that already exist (`memoryMb` and `autoRestart`); show other creation-time values read-only or defer them.

**Test scenarios:**
- Happy path: stopped shard shows Start and disables invalid runtime actions; running shard shows Stop/Restart and health values.
- Happy path: active startup, backup/restore, and inconsistency states remain visible before routine controls.
- Error path: unavailable stats render a clear unavailable state rather than misleading zeros.
- Edge case: navigating to another shard surface during startup does not produce a broken route or stale terminal state.
- Integration: existing action responses still update the visible runtime state and operation banner without a backend redesign.

**Verification:** A user scanning only the header, action row, and health strip can tell what the shard is doing and what to do next.

- [ ] U3. **Keep terminal prominent on Overview**

**Goal:** Make terminal/logs/commands a first-class Overview workspace without creating a duplicate Console route.

**Requirements:** R2, R6

**Dependencies:** U1, U2

**Files:**
- Modify: `src/routes/shards/[id]/+page.svelte`
- Modify: `src/routes/shards/[id]/+page.server.ts` only if Overview data must be reduced or shared
- Test: `tests/integration/shard-ui.test.ts`

**Approach:** Keep the current xterm initialization, PTY/RCON transport, command history, log stream, and connection states on Overview. Place the terminal after the header/health strip and before maintenance/configuration summaries. Keep Clear and connection state in a compact toolbar, keep lifecycle actions in the shared header, and post commands to the existing parent action. Bound terminal height so the page remains scannable; do not add a second terminal surface.

**Test scenarios:**
- Happy path: running shard connects and displays live output; command input is enabled.
- Error path: stopped/disconnected shard explains why input is disabled and exposes reconnect state.
- Edge case: terminal reconnect and cleanup still work after a page reload or shard lifecycle transition.
- Edge case: startup/operation progress remains visible while the terminal is present.
- Integration: command submission reaches the existing action/transport and reports failure safely.

**Verification:** An operator can see and use the terminal from Overview without scrolling past backups or settings.

- [ ] U4. **Separate maintenance surfaces**

**Goal:** Move backups/restore and Modrinth maintenance out of Overview while retaining existing safeguards.

**Requirements:** R3, R4, R5

**Dependencies:** U1, U2, U3

**Files:**
- Create: `src/routes/shards/[id]/backups/+page.svelte`
- Create/modify: `src/routes/shards/[id]/backups/+page.server.ts` as needed
- Modify: `src/routes/shards/[id]/+page.server.ts` to stop loading maintenance-only lists on Overview
- Test: `tests/integration/shard-ui.test.ts`

**Approach:** Move the full backup list and restore confirmation into Backups. Keep Modrinth version selection and mod toggles in the single Settings page under a clearly labeled Modpack section; do not add a separate route unless the surface becomes materially larger. Overview may show only the latest backup/active operation summary. Do not promise checksum verification UI here; the current list validates manifests but does not perform a separate archive checksum verification.

**Test scenarios:**
- Happy path: create backup remains available and reports queued/running/succeeded state.
- Error path: restore still requires the exact shard slug and explicit irreversible confirmation.
- Error path: backup/restore/update failures, cancellation, and retry guidance remain visible in the owning surface.
- Happy path: Modrinth-only controls are absent for Paper/Vanilla/Core Keeper shards.
- Integration: existing backup/restore/update/toggle actions preserve their current safety and operation behavior after relocation.

**Verification:** Maintenance tasks are discoverable by label and no longer compete with Start/Stop.

- [ ] U5. **Create grouped Settings and Danger surfaces**

**Goal:** Put rarely changed values in a predictable configuration hierarchy.

**Requirements:** R3, R4, R5

**Dependencies:** U1, U2, U3

**Files:**
- Create: `src/routes/shards/[id]/settings/+page.svelte`
- Create/modify: `src/routes/shards/[id]/settings/+page.server.ts` as needed
- Modify: `src/routes/shards/[id]/+page.server.ts`
- Test: `tests/integration/shard-ui.test.ts`

**Approach:** Group the settings that already have update behavior: Runtime (memory and auto-restart), Modpack (existing Modrinth update/mod toggles), and Danger (delete/recovery). Show apply/restart impact beside each field. Show port, driver, game version, online mode, whitelist, CPU/PID limits, and generated runtime identity as read-only summaries unless a separate product decision adds update semantics later.

**Test scenarios:**
- Happy path: changing memory persists and reports whether a running shard was restarted.
- Happy path: auto-restart changes remain available without occupying Overview.
- Error path: invalid memory retains existing server-side validation and safe errors.
- Error path: delete still requires exact slug confirmation and remains unavailable during unsafe operation states.
- Edge case: navigating away after a settings submit does not hide restart/apply feedback.

**Verification:** A first-time operator can ignore Settings and still run a shard; an administrator can find every supported setting without searching the source.

- [ ] U6. **Run responsive and accessibility pass**

**Goal:** Prove the new hierarchy at desktop and mobile widths.

**Requirements:** R1, R2, R6

**Dependencies:** U1–U5

**Files:**
- Modify: affected shard route components
- Test: `tests/integration/shard-ui.test.ts`

**Approach:** Use the existing browser tooling for manual desktop/mobile evidence rather than adding a Playwright dependency. Add production-server integration coverage for route availability and HTML landmarks. Check semantic headings, labels, focus states, disabled states, status announcements, and no horizontal overflow. Keep styling within existing Tailwind/shadcn tokens.

**Test scenarios:**
- Desktop: first viewport shows shard identity, state, primary action, and navigation without crowding.
- Mobile: primary lifecycle actions wrap predictably; navigation remains reachable; console and forms do not overflow.
- Accessibility: warnings use alert/status semantics, controls have names, active nav exposes `aria-current`, and heading order is meaningful.
- Regression: no route loses existing error, loading, empty, cancellation, retry, or destructive confirmation states.
- Tooling boundary: no new browser-test dependency is required; screenshots and accessibility-tree inspection are implementation evidence, while route behavior is covered by production integration tests.

**Verification:** The page remains clear at both widths and the browser accessibility tree exposes the intended hierarchy.

## System-Wide Impact

- **Interaction graph:** The current page owns lifecycle, command, backup, restore, update, mod, memory, restart-policy, and delete form actions. Moving UI should preserve these action contracts; child forms must post to the existing parent endpoint or a deliberately shared helper.
- **Error propagation:** Existing safe messages, `fail()` responses, startup progress, cancellation/retry feedback, and reconciliation blocking must remain visible in the new destination that owns the action.
- **State lifecycle risks:** The Overview terminal must clean up sockets/SSE streams on page teardown and lifecycle transitions; nested pages keep their own server loads and action feedback.
- **API surface parity:** Existing `/shards/[id]/files` remains the canonical file surface; the new navigation should link to it rather than recreate it.
- **Unchanged invariants:** Runtime state remains derived from Docker/operations/reconciliation; no new persisted UI state is required for the first pass.
- **Verification boundary:** Since no `tests/e2e` harness or browser dependency currently exists, route changes require production integration tests; responsive/accessibility proof is a browser QA artifact, not a new test framework.

## Risks & Dependencies

| Risk | Mitigation |
|---|---|
| Splitting the page duplicates form actions or breaks progressive enhancement | Characterize current action responses first; reuse the existing server functions before refactoring backend boundaries. |
| Moving terminal code causes duplicate socket/SSE connections | Keep one terminal owner on Overview and verify teardown on reload and lifecycle transitions. |
| Too many routes make small installations feel fragmented | Keep Overview concise; keep Modpack inside Settings and do not add Activity in this pass. |
| Metrics are unavailable or expensive | Render the already-loaded `stats` object with an explicit unavailable state; do not add charts in v1. |
| Desktop hierarchy is improved but mobile becomes a horizontal tab strip | Use a wrapping nav or a native compact menu, chosen during implementation from the existing component set; never hide primary actions. |
| Child routes cannot inherit parent form actions automatically | Use absolute parent action targets first; extract a small shared helper only if progressive enhancement or tests prove it is needed. |

## Documentation / Operational Notes

- Update the shard UI section of the product/design documentation after the route structure is accepted.
- Capture one desktop and one mobile screenshot during implementation as visual evidence.
- Do not add a new dependency for charts, tabs, browser E2E, global state, or a file-manager rewrite.

## Sources & References

- Current shard UI: `src/routes/shards/[id]/+page.svelte`
- Current shard data/actions: `src/routes/shards/[id]/+page.server.ts`
- Existing file workspace: `src/routes/shards/[id]/files/+page.svelte`
- Existing shell: `src/routes/+layout.svelte`
- Pterodactyl: https://pterodactyl.io/panel/1.0/getting_started.html
- Pelican: https://pelican.dev/docs/
- AMP: https://cubecoders.com/AMP/
- Crafty Controller: https://craftycontrol.com/
- MCSManager reference: `reference/MCSManager-master/frontend/src/hooks/useTerminal.ts`
