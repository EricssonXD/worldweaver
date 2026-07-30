---
title: "fix: restore Socket.IO parity in Vite development"
type: fix
status: completed
date: 2026-07-30
---

# fix: restore Socket.IO parity in Vite development

## Overview

Make development and production use the same authenticated Socket.IO/WebSocket terminal protocol. Production keeps the Bun engine; Vite development attaches Socket.IO's standard Node engine to Vite's HTTP server because Vite dev does not expose a Bun server for `@socket.io/bun-engine`. Remove the temporary development-only fallback introduced to suppress the module-resolution error.

## Problem Frame

Production Bun resolves `@socket.io/bun-engine` successfully. Vite development SSR externalizes the package and lets its ESM loader execute `dist/index.js` directly. That file imports `./server` without a `.js` extension, which Bun accepts but Node's ESM resolver rejects with `ERR_MODULE_NOT_FOUND`.

The current workaround skips Socket.IO initialization in development, preserving terminal functionality through the existing fallback but creating transport-layer drift between development and production.

## Requirements Trace

- R1. Development must initialize the same Socket.IO terminal engine used in production.
- R2. The `ERR_MODULE_NOT_FOUND` initialization error must disappear.
- R3. Authenticated terminal attach, input, output, resize, history, and disconnect behavior must remain unchanged.
- R4. PTY/stdin remains the command transport; neither environment should reintroduce RCON.
- R5. Production Bun behavior must remain working after the Vite SSR change.
- R6. The fix must use supported build configuration or an updated dependency, not edits inside `node_modules`.

## Scope Boundaries

- Do not redesign the terminal protocol or replace Socket.IO.
- Do not change PTY/stdin versus legacy RCON selection.
- Do not retain a development-only transport fallback once Socket.IO parity is proven.
- Do not patch generated files in `node_modules` as a permanent solution.

## External Guidance

- Socket.IO's [Bun engine announcement](https://socket.io/blog/bun-engine/) and [package README](https://github.com/socketio/bun-engine) document the engine for Bun's native HTTP server and Bun-compatible integrations.
- Node's [mandatory ESM extension rule](https://nodejs.org/api/esm.html#mandatory-file-extensions) explains why the package's extensionless relative imports fail when Vite externalizes them to Node.
- Vite's [`ssr.noExternal`](https://vite.dev/config/ssr-options#ssr-noexternal) is the supported mechanism for bundling an SSR dependency instead of loading its published files directly at runtime.

## Key Technical Decisions

1. **Bundle the Bun engine in Vite SSR.** Add `@socket.io/bun-engine` to `vite.config.ts` `ssr.noExternal` and remove `/* @vite-ignore */` so production and Vite transforms do not delegate the package's extensionless imports to Node.
2. **Use Socket.IO's Node engine in Vite development.** Vite dev owns a Node HTTP server, not a Bun server. Attach the existing `io` instance to that server through a Vite `configureServer` plugin and use the same authentication and event handlers.
3. **Keep the production path native.** Production still uses `@socket.io/bun-engine`, Bun server upgrades, and the existing SvelteKit websocket hook.
4. **Keep one transport selector.** `WORLDWEAVER_TERMINAL_TRANSPORT` continues to control PTY versus legacy RCON; this change only removes the dev/prod Socket.IO protocol discrepancy.

## Implementation Units

- [x] U1. **Bundle the Bun engine through Vite SSR**

**Goal:** Make the package's internal ESM imports resolve during Vite development.

**Files:**
- Modify: `vite.config.ts`
- Modify: `src/lib/server/terminal/socket.ts`
- Modify: `package.json` only if a compatible `@socket.io/bun-engine` release is available
- Modify: `bun.lock` only if the dependency version changes

**Approach:**
- Add `@socket.io/bun-engine` to `ssr.noExternal` while preserving the existing `bun:sqlite` and `bun:ffi` externalization.
- Remove `@vite-ignore` from the dynamic import.
- Add a Vite `configureServer` hook that loads the terminal module through `ssrLoadModule()` and attaches its Socket.IO server to Vite's Node HTTP server for development.
- Keep the Bun engine initialization and SvelteKit websocket hook production-only; the development adapter uses the same Socket.IO instance and event handlers.
- Do not edit `node_modules` or add a permanent package patch.

**Test scenarios:**
- Development startup imports the Bun engine without logging `[terminal.socket] initialization failed`.
- Development `/socket.io/` polling and WebSocket requests reach the engine instead of the fallback.
- Production build and Bun startup still initialize the engine successfully.

**Verification:**
- Vite dev log contains no module-resolution error.
- `bun run build` succeeds from a clean generated-output directory.
- Production Bun startup has no Socket.IO initialization error.

- [x] U2. **Prove terminal protocol parity**

**Goal:** Verify browser-visible behavior is identical across dev and production transport layers.

**Files:**
- Modify: `tests/integration/smoke.test.ts` or add a focused integration test beside it
- Add or modify: `tests/e2e/` coverage if the existing browser harness supports authenticated WebSocket checks
- Modify: `tests/unit/terminal/config.test.ts` only if the implementation changes the transport capability helper

**Approach:**
- Use the existing test setup and a real authenticated session.
- Exercise both dev and production servers with the same terminal client flow.
- Assert Socket.IO connection, `terminal:attach`, history, input, output, resize, and disconnect events.
- Submit a textbox command and assert it reaches the PTY/stdin path with no `rcon-cli` invocation.

**Test scenarios:**
- Development — browser connects through Socket.IO, attaches to a shard, and receives terminal history/output.
- Production — the same connection and terminal event sequence succeeds.
- Both modes — textbox `help` reaches Minecraft through PTY/stdin and no RCON client appears in logs.
- Error path — unauthenticated Socket.IO requests are rejected as before.
- Regression — legacy transport remains available only when explicitly configured and retains its existing RCON behavior.

**Verification:**
- The same browser flow passes in `bun run dev` and `bun run build && bun ./build/index.js`.
- No SSE fallback is required for the normal PTY terminal path.

- [x] U3. **Run full project verification**

**Goal:** Confirm the configuration change does not regress SvelteKit, Bun, or existing transport behavior.

**Files:**
- No source changes expected unless verification exposes a real regression.

**Checks:**
- `bun run check`
- `bun test`
- `rm -rf build .svelte-kit && bun run build` (serially; do not race build and test processes over `.svelte-kit`)
- Dev server startup and authenticated terminal browser flow
- Production server startup and authenticated terminal browser flow
- `git diff --check` and clean working tree review

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| `ssr.noExternal` causes Bun-only code to be bundled incorrectly | Validate both Vite dev and production Bun startup before accepting the change. |
| Dynamic import remains externalized | Remove `@vite-ignore` and inspect Vite output/error before changing architecture. |
| Bundling changes Socket.IO engine identity or WebSocket hooks | Exercise attach/input/output/resize in both environments, not just startup. |
| A newer package release changes the API | Pin and test the version; preserve the current `Server as Engine` API contract. |
| RCON behavior regresses while changing socket loading | Keep transport dispatch tests and assert no `rcon-cli` in PTY mode. |

## Success Criteria

- No `ERR_MODULE_NOT_FOUND` or terminal socket initialization error in Vite development.
- Development and production both use authenticated Socket.IO for PTY terminal sessions; development uses Socket.IO's Node engine and production uses Bun's native engine.
- Browser/client attach/input/output/resize/history behavior passes through the same Socket.IO protocol in both modes.
- PTY textbox commands still avoid RCON.
- `bun run check`, `bun test`, and production build pass.
