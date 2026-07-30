---
title: "fix: Honor RCON disable flag for console commands"
type: fix
status: active
date: 2026-07-30
---

# fix: Honor RCON disable flag for console commands

## Overview

Make the console command path honor the configured terminal transport. When RCON is disabled, commands entered from the UI must be written to the running container's stdin/PTY instead of invoking `rcon-cli`; when RCON is enabled, preserve the existing RCON behavior.

---

## Problem Frame

The shard command action currently calls `DockerCliRuntime.execute(container, ['rcon-cli', command])` unconditionally. The Paper driver also always emits `ENABLE_RCON=true`. Consequently, typing `help` starts and closes a Minecraft RCON client even when the terminal transport flag is intended to disable RCON.

The working tree already contains a `WORLDWEAVER_TERMINAL_TRANSPORT` flag and PTY/socket transport, but the flag is applied to terminal setup and Compose `stdin_open`/`tty` settings—not consistently to the command action or Paper environment generation. The fix must close that split-brain behavior rather than suppressing the log only.

---

## Requirements Trace

- R1. The configured RCON-disabled mode must never invoke `rcon-cli` for UI commands.
- R2. Commands entered in the text box must still reach the Minecraft server when RCON is disabled, using the running container's stdin/PTY transport.
- R3. RCON-enabled mode must retain current command behavior.
- R4. Newly generated or regenerated shard configuration must match the selected transport, including whether Minecraft RCON is enabled and whether stdin/TTY is open.
- R5. Add regression coverage for both transport modes and the end-to-end command request path.

---

## Scope Boundaries

- Do not redesign the terminal UI or add another command protocol.
- Do not remove PTY support or RCON support; this is transport selection and consistency work.
- Do not change Minecraft gameplay command semantics, authentication, or shard lifecycle behavior beyond the command transport needed for the selected mode.
- Do not migrate existing containers automatically outside the existing compose-regeneration path.

---

## Context & Research

### Relevant Code and Patterns

- `src/routes/shards/[id]/+page.server.ts`: the textbox action and start/stop/restart flow; its hardcoded `rcon-cli` invocation is the confirmed root cause.
- `src/lib/server/terminal/config.ts`: existing `WORLDWEAVER_TERMINAL_TRANSPORT` parsing and `isPtyTerminalEnabled()` helper.
- `src/lib/server/terminal/socket.ts`: authenticated PTY session, `sendTerminalInput()`, input validation, and Docker attach lifecycle.
- `src/lib/server/adapters/compose/render.ts`: current transport-dependent `stdin_open` and `tty` rendering.
- `src/lib/server/drivers/minecraft-paper.ts`: currently unconditional `ENABLE_RCON` and `RCON_PASSWORD` generation.
- `tests/integration/smoke.test.ts`: existing production-server command POST coverage with a fake Docker executable.
- `tests/unit/terminal/config.test.ts`, `tests/unit/adapters/compose.test.ts`, and `tests/unit/drivers/paper.test.ts`: existing flag, Compose, and Paper deployment test patterns.

### Institutional Learnings

- `AGENTS.md` requires route changes to have a production integration test and requires `bun run check`, `bun test`, and `bun run build` before completion.
- Bun-specific terminal modules must remain isolated from route code paths that run in Vite SSR dev mode; follow the existing dynamic import/externalization pattern.

### External References

- None needed; the repository already contains the transport and deployment patterns required for this fix.

---

## Key Technical Decisions

- Treat `WORLDWEAVER_TERMINAL_TRANSPORT` as the single source of truth for both UI command dispatch and generated Minecraft configuration.
- In PTY mode, send the textbox command plus a newline through the existing `sendTerminalInput()` path; do not add a second Docker execution adapter.
- In legacy mode, keep `rcon-cli` and emit the RCON environment values required by the current Paper image.
- If a PTY command is submitted before an attached session exists, return a stable user-facing failure rather than silently falling back to RCON.
- Keep the existing development default behavior explicit and testable; do not infer transport from whether a container happens to have an old `.env` file.

---

## Open Questions

### Resolved During Planning

- **Why does the log show an RCON client?** The command action hardcodes `rcon-cli`, independently of the transport flag.
- **Where should the fix live?** At the shared route command boundary, with the existing terminal/config and Paper deployment consumers updated for parity.

### Deferred to Implementation

- Exact response payload when PTY input is accepted, since output is asynchronous through the terminal socket and should follow the existing enhanced-form conventions.
- Whether the UI should keep a separate textbox in PTY mode or rely only on xterm input; implementation should preserve the user-visible textbox behavior requested here unless the current component constraints make that impossible without duplicating transport logic.

---

## Implementation Units

- [ ] U1. **Centralize transport-aware command dispatch**

**Goal:** Ensure the shard command action selects PTY/stdin when RCON is disabled and `rcon-cli` only when RCON is enabled.

**Requirements:** R1, R2, R3

**Dependencies:** None

**Files:**
- Modify: `src/routes/shards/[id]/+page.server.ts`
- Modify: `src/lib/server/terminal/socket.ts` only if the existing send helper needs a narrow readiness/error contract
- Test: `tests/integration/smoke.test.ts`
- Test: `tests/unit/terminal/command-dispatch.test.ts` (or the nearest existing server-command unit test location)

**Approach:**
- Validate and locate the shard once, then branch on the existing transport helper.
- PTY mode writes the validated command followed by `\n` through `sendTerminalInput()` and reports an explicit error if no PTY session is attached.
- Legacy mode retains the current `DockerCliRuntime.execute(..., ['rcon-cli', command])` path and audit event behavior.
- Keep RCON out of the disabled branch entirely so fake Docker logs and real Minecraft logs cannot show an RCON client there.

**Patterns to follow:**
- Existing `command` action validation and `writeAuditEvent()` usage.
- Existing authenticated PTY session and bounded input checks in `src/lib/server/terminal/socket.ts`.

**Test scenarios:**
- Happy path — PTY mode with an attached session and `help` posts successfully, writes `help\\n`, and does not call Docker `rcon-cli`.
- Happy path — legacy mode posts `help` and preserves the existing `rcon-cli help` execution/output behavior.
- Error path — PTY mode with no attached session returns a stable failure and does not fall back to RCON.
- Edge case — empty, overlong, or non-string form values are rejected before either transport is touched.
- Integration — production smoke test submits the command under each configured transport and asserts the fake Docker invocation/log contains or omits `rcon-cli` accordingly.

**Verification:**
- The disabled-transport command path has no possible `rcon-cli` execution, and a real POST still produces an observable server command through PTY input.

---

- [ ] U2. **Align Paper deployment configuration**

**Goal:** Generate shard environment and Compose settings that agree with the selected command transport.

**Requirements:** R1, R3, R4

**Dependencies:** U1

**Files:**
- Modify: `src/lib/server/drivers/minecraft-paper.ts`
- Modify: `src/lib/server/adapters/compose/render.ts`
- Modify: `src/routes/shards/[id]/+page.server.ts` if regeneration needs to stop creating unused RCON secrets in disabled mode
- Test: `tests/unit/drivers/paper.test.ts`
- Test: `tests/unit/adapters/compose.test.ts`

**Approach:**
- In RCON-disabled/PTy mode, omit `ENABLE_RCON` and `RCON_PASSWORD` from the Paper environment; in legacy mode, preserve both.
- Keep `stdin_open` and `tty` enabled only for PTY mode.
- Ensure compose regeneration recognizes stale transport state without treating an old RCON-enabled `.env` as valid for PTY mode.
- Preserve the existing TCP readiness and game port behavior.

**Patterns to follow:**
- `PaperDriver.createDeployment()` environment construction.
- Existing deterministic Compose rendering and transport config helper.

**Test scenarios:**
- Happy path — PTY mode deployment contains no RCON environment variables and Compose has stdin/TTY enabled.
- Happy path — legacy mode deployment contains `ENABLE_RCON=true` and `RCON_PASSWORD`, while Compose has stdin/TTY disabled.
- Edge case — regeneration detects a stale compose/env pair and rewrites it to the selected transport.
- Regression — game port, readiness, resource limits, and non-RCON Paper settings remain unchanged in both modes.

**Verification:**
- A newly generated or regenerated container cannot start Minecraft RCON in the disabled mode, and PTY mode remains attachable.

---

- [ ] U3. **Make console UI match selected transport**

**Goal:** Ensure textbox submission and terminal connection state reflect the same transport branch as the server action.

**Requirements:** R2, R3, R5

**Dependencies:** U1

**Files:**
- Modify: `src/routes/shards/[id]/+page.svelte`
- Test: `tests/integration/smoke.test.ts`
- Test: `tests/unit/terminal/config.test.ts` if flag/default cases need expansion

**Approach:**
- Keep the command input available when the user requested textbox commands; route its submit through the transport-aware action rather than hiding it solely because PTY is enabled.
- Preserve direct xterm keystroke input in PTY mode, but avoid creating a second independent command path.
- Show a clear error when the PTY session is unavailable and avoid reporting a command as accepted before the server confirms the transport accepted it.
- Keep legacy SSE/log behavior intact when `WORLDWEAVER_TERMINAL_TRANSPORT=legacy`.

**Test scenarios:**
- Happy path — authenticated shard page in disabled-RCON mode renders a usable command input and submitting `help` sends it through the PTY-backed action.
- Happy path — legacy mode renders the RCON-backed command input and displays returned output.
- Error path — disconnected PTY displays the server failure without silently switching to RCON.
- Regression — direct terminal input, connect/disconnect, and command history continue to work.

**Verification:**
- The user can type a command into the textbox with RCON disabled and the browser/server network path never selects RCON.

---

- [ ] U4. **Harden transport regression coverage**

**Goal:** Prove the flag is honored across development, production, and existing shard regeneration paths.

**Requirements:** R1, R2, R4, R5

**Dependencies:** U1, U2, U3

**Files:**
- Modify: `tests/integration/smoke.test.ts`
- Modify: `tests/unit/terminal/config.test.ts`
- Add or modify: `tests/unit/terminal/command-dispatch.test.ts`
- Add or modify: `tests/unit/adapters/compose.test.ts`

**Approach:**
- Use the existing fake Docker/runtime seams for command assertions; use a small in-memory/fake PTY session only where unit isolation is necessary.
- Cover both explicit transport values and the default, including the development-mode default documented by the config helper.
- Assert generated `.env`/Compose output and command invocation together so a flag cannot configure the container one way while dispatching commands another way.

**Test scenarios:**
- Configuration — explicit `legacy` selects RCON; explicit `pty` and the production default select non-RCON.
- Integration — PTY command submission produces stdin input and no RCON client log.
- Integration — legacy command submission produces the existing RCON invocation.
- Regression — stale generated files are regenerated when their transport disagrees with the flag.

**Verification:**
- All required project checks pass, and the production server smoke test demonstrates the exact log behavior from the issue is gone in disabled-RCON mode.

---

## System-Wide Impact

- **Interaction graph:** Browser form → shard command action → transport selector → PTY session or Docker runtime; deployment creation → Paper driver → Compose renderer → container startup.
- **Error propagation:** Invalid commands remain 400 responses; missing shard remains 404; missing PTY session becomes a stable command failure; runtime/RCON errors retain existing 500 behavior.
- **State lifecycle risks:** PTY sessions are ephemeral and may have no attached client; compose regeneration must avoid leaving a running container with stale RCON configuration.
- **API surface parity:** Start, stop, restart, and backup paths that currently use `gracefulStopCommand()` or save commands should be reviewed for the same transport split; they must not reintroduce RCON in disabled mode.
- **Integration coverage:** Verify a real production POST plus generated container configuration, not only isolated helper output.
- **Unchanged invariants:** Authentication, command length limits, audit events, Minecraft game port/readiness, and legacy mode behavior remain unchanged.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| PTY command submitted without an attached session | Return an explicit failure; never fall back to RCON when disabled. |
| Existing shards retain `ENABLE_RCON=true` after the flag changes | Reuse and test compose/env regeneration before restart/start. |
| Development SSR cannot load Bun-only PTY modules | Preserve dynamic imports and externalization; run the required dev and production checks. |
| Stop/backup code still assumes RCON | Audit all shared driver command callers and cover the selected transport in integration tests. |
| Dirty worktree contains a broad terminal migration | Keep this fix limited to the command/config seams; avoid unrelated UI or socket refactors. |

---

## Documentation / Operational Notes

- Document the exact meaning and default of `WORLDWEAVER_TERMINAL_TRANSPORT` near the deployment/runtime configuration so operators know that `legacy` enables RCON and `pty` disables it.
- During rollout, inspect Minecraft logs for the absence of `Thread RCON Client` after a textbox command in PTY mode.

---

## Sources & References

- Related code: `src/routes/shards/[id]/+page.server.ts`, `src/lib/server/terminal/config.ts`, `src/lib/server/terminal/socket.ts`
- Related tests: `tests/integration/smoke.test.ts`, `tests/unit/drivers/paper.test.ts`, `tests/unit/adapters/compose.test.ts`
