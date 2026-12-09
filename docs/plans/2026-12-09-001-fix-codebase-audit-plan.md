---
title: Codebase stability, security & reliability audit fixes
date: 2026-12-09
source: >-
  T3 thread "Codebase Stability and Quality Audit" (audit of a6cdf8b),
  consolidated in pi session 2026-12-09T04-28-27-588Z_01a2590f
status: in-progress
---

> Safety: always run tests with `DOCKER_HOST=unix:///tmp/ww-no-docker.sock bun test`
> until task 1.1 lands (and preferably always). The host runs a live `ww-big-chad-guys` shard.

## Worldweaver Stability, Security & Reliability Fix Plan

### Executor Rules (Read First)
- **Do NOT run `bun test` against the host Docker daemon until Task 1.1 is done.** Default integration suites currently inherit host Docker and can delete live Worldweaver containers.
- **Follow `AGENTS.md`:**
  - Read the full call chain before editing (route → use-case → adapter → dev SSR vs. prod Bun).
  - Never introduce direct `Bun.*` globals in route handlers or their imports (breaks `bun run dev` Vite SSR).
  - Commit each logical phase/task independently with tests (`bun run check && bun test && bun run build` green per commit).
  - Verify touched route flows in both `bun run dev` and production (`rm -rf build/ && bun run build && bun ./build/index.js`).

---

## Phase 1 — Data-Loss & Safety Blockers (Fix First)

- [x] **1.1 Stop startup reconciliation from force-removing unmatched containers & isolate Docker in tests** *(Prev #1)* — `86dcb0c`
  - **Files:** `src/lib/server/use-cases/shards/reconcile.ts:85-124`, `src/lib/server/adapters/runtime/docker-cli.ts:60-65`, `tests/integration/shard-files.test.ts:57-68`, `tests/integration/import-root-selection.test.ts:33-36`
  - **Problem:** Startup lists all `worldweaver.managed=true` containers daemon-wide, compares against only the current root's *valid* manifests, and force-removes anything unmatched. An unreadable manifest, second root, or test root causes startup to delete legitimate live game containers. Two integration tests inherit the host Docker daemon.
  - **Fix:**
    - Make startup reconciliation **report-only** for unmatched containers (never auto-remove unless ownership by this root is cryptographically/explicitly proven and operator-confirmed).
    - Isolate Docker in every default test suite (override `DOCKER_HOST` to an unreachable socket/fake CLI or inject a fake runtime).
  - **Test:** Regression test with two distinct Worldweaver roots sharing one fake Docker daemon: starting either root must remove zero containers. Verify `bun test` cannot touch the host daemon.
  - **Follow-up:** `4aaf3e6` — `bun ./build/index.js` ignored SIGTERM (the worker `setInterval` kept the loop alive after `server.stop`); the worker now stops on `sveltekit:shutdown`. All integration suites use `tests/helpers/prod-server.ts` (graceful stop + SIGKILL fallback, exit safety net, production build); `04bc21f` switched to OS-assigned free ports.

- [x] **1.2 Protect restore recovery data & import recovery trees from temp cleanup** *(Prev #2 + expansion)* — `e919634`
  - **Files:** `src/lib/server/operations/handlers/restore-shard.ts:108-134`, `src/lib/server/startup/init.ts:30-38`, `src/lib/server/use-cases/shards/reconcile.ts:30-48,69-82`
  - **Problem:** Restore moves live `data/` to `tmp/<operation-id>/previous-data` before moving restored data in. A crash between renames marks the operation `interrupted`, and startup temp cleanup deletes `tmp/<operation-id>` — destroying the only copy of the pre-restore world. Separately, `removeAbandonedTmpDir()` lacks the `import_recovery` guard present in `findAbandonedTmpDirs()`.
  - **Fix:**
    - Store restore rollback data outside generic `tmp/` cleanup (or journal restore swap state in SQLite/state file like import recovery) and record which rename completed so startup can safely recover or keep the previous tree intact.
    - Enforce the same active-session / recovery-journal guard inside `removeAbandonedTmpDir()`, not just `findAbandonedTmpDirs()`.
  - **Test:** Crash-boundary test with a real UUID operation ID simulating restart *between* the two renames; assert the pre-restore world remains intact and recoverable after startup reconciliation. Assert `removeAbandonedTmpDir()` refuses to delete active import or restore recovery directories.
  - **Follow-up:** `c2bdfb4` — startup moves `data.pre-restore-<op-id>` back to `data/` for an interrupted restore that left `data/` missing (audit `shard.restore.recovered`); a successful restore prunes copies from other *succeeded* restores only (never failed/interrupted/unknown).

- [x] **1.3 Prevent editor Save from truncating files larger than 512 KiB** *(Prev #3)* — `9f790c3`
  - **Files:** `src/routes/shards/[id]/files/+page.svelte:145-150,410-416`, `src/lib/server/use-cases/shards/files.ts:326-357`
  - **Problem:** Preview loads only the first 512 KiB, yet Save stays enabled; saving replaces the entire file on disk with the truncated preview.
  - **Fix:**
    - Make truncated previews strictly read-only in the UI (disable textarea + Save button).
    - Enforce `MAX_EDIT_BYTES` against the **existing file size on disk** inside `writeShardDataFile()` (not just the submitted payload length) and reject edits to oversized files.
  - **Test:** Unit + integration test attempting to save over a >512 KiB file; assert HTTP 400/rejection and that the original file is byte-for-byte unchanged.

- [x] **1.4 Fix destructive default archive path & ignored `tar` failures in import CLI** *(Prev #4)* — `ff9159d`
  - **Files:** `scripts/worldweaver-import.ts:39-56,65-79,95`
  - **Problem:** Opens a predictable filename in cwd for truncation before authentication, deletes that default path after success (risking existing backups), and checks only `zstd`'s exit code — ignoring `tar` failures that produce partial archives.
  - **Fix:**
    - Default output to a private `mkdtempSync` directory with exclusive file creation (`wx`), and refuse to overwrite an existing `--archive` path unless an explicit overwrite flag is passed.
    - Authenticate/validate before creating output (or isolate in private temp dir) and wait for **both** `tar` and `zstd` exit codes plus the output write stream before uploading.
  - **Test:** Test with an existing file at the default/explicit archive path (must remain byte-for-byte intact) and a failing `tar` process (must abort before upload).

- [x] **1.5 Reject truncated `tar` listings during backup restore preflight** *(Prev #7)* — `20620dd`
  - **Files:** `src/lib/server/adapters/backup/preflight.ts:90-105`, `src/lib/server/adapters/runtime/process-runner.ts:87,135-143,203-208`
  - **Problem:** `runProcess()` silently caps stdout at 1 MiB (`stdoutTruncated` is tracked internally and discarded on exit code 0). Restore preflight treats truncated listings as complete, undercounting files and required disk space.
  - **Fix:**
    - Expose `stdoutTruncated` / `stderrTruncated` on `ProcessResult` (or stream `tar -tv` line-by-line during preflight).
    - Fail backup preflight before stopping the shard if output is truncated.
  - **Test:** Unit test feeding >1 MiB archive listing output into preflight; assert either streaming counts all entries accurately or truncation rejects cleanly before mutation.

---

## Phase 2 — Security & Boundary Hardening

- [x] **2.1 Fix SSRF, unbounded RAM buffering, and missing timeout in URL file download** *(New #1)* — `aa5f54c`
  - **Files:** `src/routes/shards/[id]/files/download-from-url/+server.ts:28-38`
  - **Problem:** Accepts any `http:`/`https:` URL, follows redirects blindly, has no DNS/private-IP filter, no timeout, and buffers the whole response with `await response.arrayBuffer()`.
  - **Fix:**
    - Use `redirect: 'manual'` (bounded hops), resolve DNS via `dns.lookup(..., { all: true })` per hop, and reject loopback, private RFC1918, link-local (`169.254.0.0/16`, `fe80::/10`), multicast, and IPv6 ULA/mapped-IPv4 addresses.
    - Add `AbortSignal.timeout(...)` covering both headers and body read.
    - Stream body chunks to a temp file under a strict byte cap, then atomically rename into `/data` (after path/symlink checks).
  - **Test:** Unit + integration tests verifying loopback/private IP URLs, redirect-to-loopback, oversized payloads, and stalled streams are rejected without writing to `/data`.
  - **Follow-up:** `6aa1c24` — each hop now connects to the validated address via `node:http`/`https` with a pinned `lookup` (`agent: false`; Host/SNI/cert keep the hostname). Shortcut removed; rebinding test added. Verified in `bun run dev` and production.

- [x] **2.2 Close dangling-symlink write escape in path guard & file operations** *(New #2)* — `8c422d9`
  - **Files:** `src/lib/server/adapters/filesystem/path-guard.ts:26-38`, `src/lib/server/use-cases/shards/files.ts:296,316-320`
  - **Problem:** `assertNoSymlinkComponents()` wraps `lstatSync()` inside `if (existsSync(accumulated))`. `existsSync()` follows symlinks and returns `false` for dangling symlinks, allowing `uploadShardDataFile()` and `copyShardDataEntry()` to follow a dangling symlink in `/data` and write outside `/data`.
  - **Fix:**
    - In `assertNoSymlinkComponents()`, call `lstatSync()` unconditionally on each component and ignore only `ENOENT` (rethrow all other errors; throw `PATH_SYMLINK_ESCAPE` if `isSymbolicLink()`).
    - Check target existence with `lstatSync()` (not `existsSync()`) and open new upload/copy destinations with `O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW` (via `fs.constants`).
  - **Test:** Unit tests with a dangling symlink inside temp `/data` pointing to an outside non-existent path; assert `assertNoSymlinkComponents()`, `uploadShardDataFile()`, `copyShardDataEntry()`, and `createShardDataEntry()` all reject and create nothing outside `/data`.
  - **Follow-up:** `48093d7` — destination existence checks in upload/copy/move/create/rename use `lstat` (ENOENT = absent). The path guard already rejects the dangling link first, so this is defense in depth; the dangling-symlink test now also covers move/rename.

- [x] **2.3 Prevent `.env` newline injection across all server drivers & writers** *(New #3)* — `c9ddcfe`
  - **Files:** `src/lib/server/drivers/minecraft-shared.ts:76`, `src/lib/server/drivers/minecraft-mod-platform.ts:52-58,92-96`, `src/lib/server/drivers/minecraft-custom.ts:39`, `src/lib/server/drivers/minecraft-modrinth.ts`, `src/lib/server/operations/handlers/create-shard.ts`, `src/lib/server/operations/handlers/update-shard.ts:182-184`, `src/routes/shards/[id]/+page.server.ts:842-846`
  - **Problem:** Version/slug/ID/JAR driver fields do not reject `\r`/`\n`/`\0`, and `.env` writers interpolate raw `${k}=${v}`, enabling injection of arbitrary container env vars (`JVM_OPTS`, `RCON_PASSWORD`, etc.).
  - **Fix:**
    - Introduce one shared `formatEnvFile(entries)` helper that validates keys (`/^[A-Z0-9_]+$/`) and rejects any value containing `[\r\n\0]`; route every `.env` writer through it.
    - Tighten regex validation on `minecraftVersion`, `curseforgeSlug`, `curseforgeFileId`, `ftbModpackId`, `ftbVersionId`, `modpackProjectId`, `modpackVersionId`, and `customServer`.
  - **Test:** Unit tests passing newline-injected values to each driver parser and `formatEnvFile()`; assert `VALIDATION_FAILED`.

- [x] **2.4 Restrict `X-Forwarded-Proto`/`X-Forwarded-Host` trust to reverse-proxy mode** *(New #10)* — `5c1e156`
  - **Files:** `src/lib/shared/origins.ts:23-31,55-68`, `src/hooks.server.ts:70`
  - **Problem:** Always trusts `X-Forwarded-Proto` and `X-Forwarded-Host`. On direct HTTP installs, a client can send `X-Forwarded-Proto: https` to bypass the Bearer capability HTTPS guard or spoof `X-Forwarded-Host` against origin checks.
  - **Fix:** Gate `X-Forwarded-*` header reading behind proxy-mode detection (e.g., `COMPOSE_PROFILES` includes `https` or an explicit `WORLDWEAVER_TRUST_PROXY=1`).
  - **Test:** Unit tests for `requestProtocol()`, `requestOrigin()`, and `validateRequestOrigin()` with and without proxy mode enabled; verify forged `X-Forwarded-Proto: https` is ignored in direct HTTP mode.

- [x] **2.5 Validate `backupId` against path traversal** *(New #12a)* — `8502b39`
  - **Files:** `src/lib/server/adapters/backup/archive.ts:137`, `src/lib/server/operations/handlers/restore-shard.ts`, `src/routes/shards/[id]/+page.server.ts:657`
  - **Problem:** `readBackupManifest(backupsDir, backupId)` joins unvalidated `backupId` directly (`join(backupsDir, `${backupId}.json`)`), permitting `../` traversal outside `backups/`.
  - **Fix:** Validate `backupId` against a strict single-segment regex (e.g. `/^[A-Za-z0-9._-]+$/`, no `..`) plus `assertInside(backupsDir, ...)` in both `readBackupManifest()` and restore archive lookup.
  - **Test:** Unit test passing `../../shard` and `../other` as `backupId`; assert `null`/rejection.

- [x] **2.6 Revoke open terminal sockets on logout/expiry & enforce `mutationLocks` on resize** *(Prev #11 + expansion)* — `8920319`
  - **Files:** `src/lib/server/terminal/socket.ts:268-365`, `src/routes/logout/+server.ts:7-12`
  - **Problem:** Auth is only checked on initial Socket.IO handshake. After logout or session expiry, an open socket can keep sending `terminal:input` and even send `terminal:attach` to pivot to another shard. `terminal:resize` also ignores `mutationLocks`.
  - **Fix:**
    - Store `sessionHash` on `socket.data`, maintain a session→sockets registry, and disconnect matching sockets on logout (`POST /logout`).
    - Re-verify active session existence/expiry on `terminal:attach` and `terminal:input` (or periodic/on-event check), and check `mutationLocks.assertAvailable(shardId)` in `terminal:resize`.
  - **Test:** Integration/unit test confirming an already-connected terminal socket is disconnected and rejects both `terminal:input` and `terminal:attach` immediately after logout.
  - **Follow-up:** `010a632` — integration test: `terminal:resize` never reaches Docker while a mutation lease is held, and does after release.

---

## Phase 3 — Operations, Concurrency & Process Lifecycle

- [x] **3.1 Fix Start failure leaving `startupProgressMap` and DB operation wedged forever** *(Prev #5 + expansion)* — `720cb93`
  - **Files:** `src/routes/shards/[id]/+page.server.ts:160-225,720-800`, `src/lib/server/operations/worker.ts:51-57`
  - **Problem:** Start claims the DB operation and inserts `{ done: false }` into `startupProgressMap` *before* awaiting `runtime.inspect()` and `runtime.updateRestartPolicy()`. If either throws, `runStart` never runs: the DB row stays `running` (blocking the global worker queue across all shards), retries redirect away on `!existing.done`, Cancel aborts an unattached controller without failing the DB op, and `/shards/[id]/pull` loops every 200ms forever.
  - **Fix:**
    - Move `runtime.inspect()` / `updateRestartPolicy()` (and any Docker calls after claiming) inside `runStart()`'s `try/catch/finally` so every failure marks the DB operation `failed`, sets `progress.error` + `progress.done = true`, and cleans up `startupProgressMap`.
    - Ensure Cancel always transitions the operation out of `running`/`queued` if `runStart` is not active.
  - **Test:** Simulate a throwing `updateRestartPolicy()` during Start, then enqueue a backup on a second shard; assert Start cleanly fails, Cancel/retry works, and the second shard's backup executes without restarting the manager.
  - **Follow-up:** `1d3f864` — finished `startupProgressMap` entries expire 60 s after completion (unref'd timer, newer starts kept); `/pull` ends with an error event after 30 min.

- [x] **3.2 Block concurrent shard mutations during active worker operations** *(New #12b)* — `ac18f8c`
  - **Files:** `src/routes/shards/[id]/+page.server.ts:677-686`, `src/lib/server/operations/worker.ts`, `src/lib/server/operations/handlers/{backup-shard,restore-shard,update-shard}.ts`
  - **Problem:** `mutationBlocked()` only checks import `mutationLocks`, ignoring running/queued `BACKUP`, `RESTORE`, and `UPDATE` operations — allowing Start/Stop/Settings/File writes mid-backup or mid-restore.
  - **Fix:** Acquire the per-shard `mutationLocks` lease inside mutating worker handlers (or reject in `mutationBlocked()` when any `queued`/`running` operation exists for that shard).
  - **Test:** Test that Start/Stop/Restore/File-write returns `409` while a `RESTORE` or `UPDATE` operation is active for the same shard.

- [x] **3.3 Fix `spawnProcess` SSE disconnect crashes, missing `SIGKILL`, and leaky SSE routes** *(New #11 + Prev #13 SSE expansion)* — `bdde152`
  - **Files:** `src/lib/server/adapters/runtime/process-runner.ts:116-129,247-283`, `src/routes/shards/[id]/logs/+server.ts:55-85`, `src/routes/shards/[id]/status/+server.ts:17-36`, `src/routes/shards/[id]/pull/+server.ts:28-55`
  - **Problem:**
    - `spawnProcess` sends `SIGTERM` on `cancel()` with no `SIGKILL` escalation and leaves `stdout`/`stderr`/`close` listeners calling `controller.enqueue()`/`controller.close()` after cancellation (uncaught `TypeError`s).
    - `logs/+server.ts` unconditionally calls `controller.enqueue()`/`controller.close()` in `finally`.
    - `status/+server.ts` has an empty `cancel()` and swallows closed-controller errors in `catch {}`, leaving zombie 2s `docker inspect` loops running after client disconnect.
    - `pull/+server.ts` lacks both `cancel()` and `request.signal` handling, and spins forever if `progress.done` is never set.
  - **Fix:**
    - In `spawnProcess`: track `closed`, guard every `controller.*` call, detach listeners on `cancel()`, and escalate `SIGTERM` → `SIGKILL` after a short grace timer (cleared on `close`/`exit`).
    - In `logs`, `status`, and `pull` SSE routes: track `closed` / `request.signal.aborted`, implement real `cancel()` that aborts/breaks the loop immediately, and guard `controller.enqueue`/`close`.
  - **Test:** Unit tests cancelling `spawnProcess` mid-stream (and with a process that ignores `SIGTERM`), plus disconnect tests for `/logs`, `/status`, and `/pull` verifying zero uncaught errors and loop/process termination.
  - **Follow-up:** `45d90df` — `cancel()` detaches the stdout/stderr/close listeners and `resume()`s both pipes until the SIGKILL escalation.

- [x] **3.4 Add random entropy to atomic write temp filenames** *(New #17g)* — `f60aad4`
  - **Files:** `src/lib/server/adapters/filesystem/atomic.ts:7,18`
  - **Problem:** Temp filenames use `${filePath}.tmp.${process.pid}.${Date.now()}`, which collide on concurrent writes to the same file within 1 ms.
  - **Fix:** Append `randomBytes(6).toString('hex')` (or `crypto.randomUUID()`).
  - **Test:** Unit test issuing parallel `writeJsonAtomic()` / `writeTextAtomic()` calls to the same path; assert no `ENOENT`/corruption.

---

## Phase 4 — Import Pipeline Reliability

- [x] **4.1 Fix browser archive upload on default plain-HTTP LAN installs** *(New #4)* — `3bb2159`
  - **Files:** `src/lib/client/import-upload.ts:32-46`, `src/hooks.server.ts:70`, `src/routes/imports/[id]/upload/+server.ts:10-20`
  - **Problem:** On non-localhost plain HTTP (default LAN setup), `crypto.subtle` is `undefined` in browsers and `Authorization: Bearer` is rejected with `400 Capability requests require HTTPS`, even though the browser already has an authenticated `session` cookie that `upload/+server.ts` accepts.
  - **Fix:**
    - In `uploadImportArchive()`, authenticate via the existing same-origin session cookie (do not send `Authorization: Bearer` from browser mode; reserve Bearer capability for remote CLI over HTTPS/localhost).
    - When `crypto.subtle` is unavailable on HTTP, compute SHA-256 with a tiny pure-JS fallback or omit `Upload-Checksum` (whole-archive digest is still verified on finalize).
  - **Test:** Integration test uploading and finalizing chunks via session cookie over non-localhost HTTP (no Bearer header), plus unit test for `uploadImportArchive()` when `crypto.subtle` is undefined.

- [x] **4.2 Align import review and extraction world paths for both `container` and `direct` layouts** *(Prev #6 + expansion)* — `d909ebd`
  - **Files:** `src/lib/server/adapters/import/preflight.ts:506-518,708-721`, `tests/unit/adapters/import-preflight.test.ts:201-212`
  - **Problem:** Review normalizes named worlds to `data/world/level.dat`, but `extractRootIntoData()` moves raw `source` children unchanged — putting `source: 'container'` worlds at `data/worlds/world/level.dat` and `mode: 'direct'` worlds at `data/level.dat` instead of `data/world/level.dat`. Existing test asserts the mismatched paths.
  - **Fix:** Drive extraction destination mapping from the **exact same normalization function** used during review (`normalizeImportEntries`), and fix the contradictory test expectation.
  - **Test:** End-to-end import apply tests for canonical `data/`, `worlds/world/` (`container`), and flat `level.dat` (`direct`) archives; assert `data/world/level.dat` (the runtime path) exists after apply in all cases.

- [x] **4.3 Fix import readiness probe targeting container loopback `127.0.0.1`** *(New #6)* — `6208583`
  - **Files:** `src/lib/server/adapters/runtime/readiness.ts:45`, `src/lib/server/operations/handlers/import-shard.ts:194`, `compose.yaml:69-169`
  - **Problem:** Under Docker bridge networking, `probePublishedPort` connects to `127.0.0.1:<hostPort>` inside the `worldweaver` container, never reaching the shard container and always timing out into `applied_unverified`.
  - **Fix:** Inspect the shard container's bridge IP (`NetworkSettings.Networks.*.IPAddress`) and probe `<containerIp>:<containerPort>` (falling back to `127.0.0.1:<hostPort>` only when running directly on the host outside a container).
  - **Test:** Unit test verifying container IP + `containerPort` is probed when `docker inspect` provides an IP, and host fallback when running natively.
  - **Follow-up:** real Docker (dind, Docker 29): from inside the worldweaver container a stand-in on the default bridge with a published port is reachable through the default gateway; loopback is refused. No code change. (Docker 29 no longer has top-level `NetworkSettings.IPAddress`.)

- [x] **4.4 Unwedge import sessions stuck in `creating_target`** *(New #7)* — `9383bf7`
  - **Files:** `src/lib/server/adapters/persistence/import-store.ts:102-112,355-373,444-451`, `src/routes/imports/[id]/+page.svelte:106,307,382`
  - **Problem:** `creating_target` is excluded from startup recovery and cancellation; a crash there wedges the session and its disk reservation until 24h expiry.
  - **Fix:** Include `creating_target` in `classifyImportSessionsOnStartup()` (transitioning interrupted ones back to `review_required` or `failed` + releasing reservation if cancelled) and allow cancellation in both store and UI.
  - **Test:** Persistence test seeding a session in `creating_target`, running startup classification, and verifying recovery/cancellation releases its `import_reservations` row.

- [x] **4.5 Stop non-ZIP import preflight from demanding 50+ GiB free disk for moderate archives** *(New #8)* — `053eb11`
  - **Files:** `src/lib/server/use-cases/imports/transfer.ts:29-31`, `src/lib/server/adapters/import/preflight.ts:7-16,624-631`
  - **Problem:** Upfront reservation and preflight compute `archiveSize + min(50 GiB, archiveSize * 200) + margin`, requiring ~50.3 GiB free space for any `.tar.zst` or `.tar` ≥ 256 MiB.
  - **Fix:**
    - For `.tar`, expanded size equals `archiveSize` (don't multiply by 200× or copy the tar file first).
    - For `.tar.zst`, inspect frame content size (`zstd -lv`) or stream-decompress into a tar header parser with a running byte cap instead of materializing a full uncompressed `.tar` copy and multiplying by 200× upfront.
    - Size `reservationBytes()` realistically (e.g. declared/bounded estimate, tightened once verified).
  - **Test:** Unit test verifying a 300 MiB `.tar.zst` (or simulated statfs with 10 GiB free) passes reservation and preflight while genuine zip/zstd bombs exceeding `maxExpandedBytes` or `maxCompressionRatio` still fail.

- [x] **4.6 Complete chunked upload recovery & allow finalization of fully received interrupted uploads** *(Prev #8)* — `3c68d8b`
  - **Files:** `src/lib/client/import-upload.ts:25-55`, `src/lib/server/adapters/persistence/import-store.ts:137-147,444`, `src/lib/server/use-cases/imports/transfer.ts:147-205`
  - **Problem:** Browser retry always creates a brand-new session (conflicting with the previous reservation) instead of resuming from the acknowledged offset. Separately, a server restart after the last chunk marks the session `transfer_interrupted`, which `finalizeImportSession()` rejects even when `receivedOffset === expectedSize`.
  - **Fix:**
    - Allow `finalizeTransfer()` / `finalizeImportSession()` to accept `transfer_interrupted` when on-disk size, `receivedOffset === expectedSize`, and full-file SHA-256 digest all match.
    - Retain session ID + offset in the browser uploader so retries resume the same session from its acknowledged offset (and support retrying an unacknowledged chunk cleanly).
  - **Test:** Tests for (a) lost HTTP response on the final chunk followed by retry, and (b) restart immediately after final chunk write followed by `POST /finalize` queuing exactly one verification operation.

---

## Phase 5 — Deployment, Self-Update, HTTPS & Storage Migration

- [x] **5.1 Fix Worldweaver self-update killing itself mid-recreate & permanent `'updating'` lock** *(New #5)* — `18ad94d`
  - **Files:** `src/lib/server/adapters/runtime/worldweaver-update.ts:75-114`, `src/lib/server/startup/init.ts`
  - **Problem:** Runs `docker compose up -d --no-deps worldweaver` from inside the `worldweaver` container (killing itself before starting the replacement), and `markWorldweaverUpdateReady()` only clears `'restarting'`, never `'updating'`, permanently locking updates behind `409`.
  - **Fix:**
    - Pull image, then launch recreate via a detached helper container (matching `https-settings.ts`, using the host `DOCKER_GID` and a unique/cleaned container name).
    - On startup, clear stale `'updating'` or `'restarting'` status when no update helper container is running.
  - **Test:** Unit tests verifying detached helper args, startup recovery from both `'updating'` and `'restarting'`, and non-locking failure recovery.
  - **Follow-up:** real Docker (dind, production `compose.yaml`, local registry): the detached helper recreated worldweaver on a new image and wrote the final status; stale `updating` → `failed` and `restarting` → `complete` on the first request after boot. `04c682c` — helpers forward `BODY_SIZE_LIMIT`/`WORLDWEAVER_TRUST_PROXY` (a recreate reset 80M to the image's 16M).

- [x] **5.2 Fix HTTPS settings missing `DOCKER_GID`, premature config persistence, and stuck `'applying'` state** *(Prev #10 + expansion)* — `8d553d4`
  - **Files:** `compose.yaml:85-87,135-150`, `src/lib/server/adapters/runtime/https-settings.ts:87,150-168,255-265`, `src/lib/server/startup/init.ts`
  - **Problem:**
    - `compose.yaml` passes `DOCKER_GID` to `group_add` but not into `worldweaver`'s `environment`, so the apply helper defaults to `998` (failing on hosts like GID `966`).
    - `requestHttpsSettingsApply()` writes `https-settings.{json,env}` *before* validation/launch succeeds, poisoning subsequent self-updates if apply fails.
    - Fixed container name `worldweaver-https-settings-apply` with no startup recovery leaves `state: 'applying'` stuck at `409` if the helper dies.
  - **Fix:**
    - Pass `DOCKER_GID: "${DOCKER_GID:-998}"` into `worldweaver`'s `environment` in `compose.yaml`.
    - Validate compose config against a staged temp env file before persisting `https-settings.{json,env}` (or commit only on success / rollback on failure).
    - Use a unique or pre-cleaned helper name and reconcile stale `'applying'` state on startup if the helper container is absent/exited.
  - **Test:** Extend Compose contract test with a non-default `DOCKER_GID` (e.g. `966`) verifying both manager env and helper args; unit tests for failed apply not poisoning persisted settings and startup clearing dead `'applying'` state.
  - **Follow-up:** real Docker: `DOCKER_GID` (2375) reaches the container and helper; pending files are promoted only after `up`; a failing apply (broken `compose.https.yaml`) leaves the old settings; enable and disable both work. `f5ac556` — the boot script no longer leaves the mktemp placeholder in `state/tls`; `04c682c` as in 5.1.

- [x] **5.3 Regenerate Compose mounts on storage migration & stop recreating legacy `shards/` dirs on boot** *(Prev #9 + expansion)* — `cbf1f93`
  - **Files:** `src/lib/server/adapters/filesystem/root.ts:53-70`, `src/lib/server/adapters/compose/render.ts:51-53`, `src/routes/shards/[id]/+page.server.ts:820-839`, `compose.yaml:43-45`, `compose.dev.yaml:33-34`
  - **Problem:** `migrateShardStorage()` moves `/shards` → `/servers`, leaving old absolute `data` and `.env` paths embedded in each shard's `compose.yaml`, while `needsComposeRegeneration()` doesn't check those paths. Worse, `compose.yaml:43-45` recreates `shards/minecraft` and `shards/corekeeper` every boot, re-triggering migration; `compose.dev.yaml` omits `servers/`.
  - **Fix:**
    - Regenerate each migrated shard's `compose.yaml` (and make `needsComposeRegeneration()` check the expected `env_file` and `volumes` data path).
    - Remove `shards/minecraft` and `shards/corekeeper` from `compose.yaml`'s `mkdir -p` list, and ensure `compose.dev.yaml` creates `servers/`.
  - **Test:** Migration test with a full legacy workspace (`shard.json`, `compose.yaml`, `.env`, `data/`) asserting regenerated `compose.yaml` references `/servers/...` mounts and `.env`.

- [x] **5.4 Stop boot permission script from clobbering `0o600` secrets and shard `/data` permissions** *(New #16)* — `dfd994b`
  - **Files:** `compose.yaml:56-58`, `src/routes/shards/[id]/+page.server.ts:721-727`
  - **Problem:** `worldweaver-permissions` runs `chmod -R u+rwX,g+rwX,o-rwx "${root}"` on every boot, weakening `0o600` secrets/`.env` to group `rw` and stripping `o+rwx` from `servers/*/*/data`. `runStart()` tries to fix `/data` with `mkdirSync(..., { mode: 0o777 })`, which is a no-op on existing directories (and masked by `umask 0002`), breaking UID-1000 game containers when `WORLDWEAVER_UID != 1000`.
  - **Fix:**
    - Scope `worldweaver-permissions` so `secrets/` stays `0o700` (`0o600` files), `.env` files stay `0o600`, and shard `data/` directories are not stripped of container writability (or set explicit owner/ACL/mode needed by game containers).
    - Replace `runStart()`'s dead `mkdirSync` else-branch with `chmodSync` if `0o777` is intended (or align container UID/GID cleanly).
  - **Test:** Compose contract / script test verifying `secrets/` stays `0600` and existing `data/` remains writable by UID 1000 after permissions init.
  - **Follow-up:** `aa16ed9` — `compose.dev.yaml` uses the same targeted modes (test covers both files). Real alpine:3.22 run with `WORLDWEAVER_UID=1500`: `secrets/` 0700, files 0600, `.env` 0600, shard `data/` writable by UID 1000, for both files.

- [x] **5.5 Emit `mem_limit` in rendered shard `compose.yaml`** *(New #14)* — `de22044`
  - **Files:** `src/lib/server/adapters/compose/render.ts:43-76`, `src/lib/server/adapters/compose/policy.ts:10-12`
  - **Problem:** `memoryMb` only sets JVM heap flags; `renderCompose()` emits `cpus` and `pids_limit` with no `mem_limit`, leaving native/off-heap container RAM uncapped.
  - **Fix:** Emit `mem_limit` in `renderCompose()` (accounting for JVM overhead above heap so the container isn't prematurely OOM-killed when heap approaches `memoryMb`, e.g., `memoryMb + headroom` or explicitly documented policy).
  - **Test:** Unit test on `renderCompose()` verifying `mem_limit` is present and valid Compose YAML.

- [x] **5.6 Disable proxy buffering and increase read timeout in Nginx HTTPS configs** *(New #15)* — `aa9db90`
  - **Files:** `nginx.https.conf:25-34`, `nginx.dev.https.conf:25-34`, SSE route handlers (`/logs`, `/status`, `/pull`)
  - **Problem:** Default `proxy_buffering on` stalls small SSE frames, and default `proxy_read_timeout 60s` kills quiet terminal WebSockets and log streams every minute.
  - **Fix:** Add `proxy_buffering off; proxy_read_timeout 3600s;` to both nginx configs and set `'X-Accel-Buffering': 'no'` on SSE responses.
  - **Test:** Config contract test asserting both directives in `nginx.https.conf` and `nginx.dev.https.conf`, plus SSE header check.
  - **Follow-up:** `nginx -t` passes for both configs in `nginx:alpine` (real Docker).

---

## Phase 6 — Drivers, Catalogs, Streaming & UI Polish

- [x] **6.1 Fix Modrinth shard update UI missing `platform=modrinth`** *(New #9)* — `e19f38c`
  - **Files:** `src/routes/shards/[id]/settings/+page.svelte:28`, `src/routes/shards/new/modrinth/versions/+server.ts:13`
  - **Problem:** Settings page requests `/shards/new/modrinth/versions?project=...` without `&platform=modrinth`, always receiving HTTP `400`.
  - **Fix:** Append `&platform=modrinth` in `settings/+page.svelte` (and verify CurseForge/FTB settings if applicable).
  - **Test:** Integration test calling the exact URL pattern from `settings/+page.svelte` against a stubbed catalog and asserting HTTP `200`.

- [x] **6.2 Fix pasted modpack URLs silently discarding loaded releases (`$state` proxy mismatch)** *(Earlier audit / re-confirmed)* — `fe35210`
  - **Files:** `src/routes/shards/new/modpacks/+page.svelte:31-32,104,162,175-178`
  - **Problem:** Strict identity comparison `selectedSource !== source` compares a Svelte 5 `$state` proxy against the raw JSON object passed into `selectSource()`, always returning `true` and discarding resolved versions.
  - **Fix:** Compare stable primitive source keys (`platform:projectId`) or a monotonic request generation counter instead of object reference identity.
  - **Test:** Component/browser test pasting a modpack URL and asserting the version picker populates.

- [x] **6.3 Fix File Copy/Move/Delete UI silently swallowing SvelteKit `fail()` errors** *(New #13)* — `e21e081`
  - **Files:** `src/routes/shards/[id]/files/+page.svelte:191-216`
  - **Problem:** Uses raw `fetch('?/copy|move|delete', { headers: { 'x-sveltekit-action': 'true' } })` and checks only `if (!response.ok)`. SvelteKit action failures return HTTP `200` with `{"type":"failure",...}`, so errors are ignored and clipboard/selection are cleared.
  - **Fix:** Parse responses with SvelteKit's `deserialize(await response.text())`, handle `result.type === 'failure' || result.type === 'error'` by surfacing `result.data?.message`, and only clear clipboard/selection on `result.type === 'success'`.
  - **Test:** Integration/UI test triggering a failing copy/move/delete (e.g., destination already exists) and verifying the error banner displays and clipboard/selection remain intact.

- [x] **6.4 Stream shard file downloads & uploads instead of buffering whole files in RAM** *(Prev #12 + expansion)* — `01289b8`
  - **Files:** `src/routes/shards/[id]/files/download/+server.ts:18-27`, `src/routes/shards/[id]/files/upload/+server.ts:28`
  - **Problem:** Download calls `readFileSync()` before sending; upload calls `await file.arrayBuffer()`, blocking the event loop and spiking memory on large files.
  - **Fix:**
    - In download: open a validated file handle (keeping all path/symlink checks), stream via `ReadableStream` / `fs.createReadStream`, and close the fd on `cancel()` or error.
    - In upload: stream `file.stream()` to a temp file (under size cap + `O_NOFOLLOW`) instead of `arrayBuffer()`.
  - **Test:** Integration test downloading and uploading a multi-MiB file verifying exact byte integrity and proper cleanup on aborted download.
  - **Follow-up:** `6777a90` — downloads are a file-backed Blob (`openAsBlob('/proc/self/fd/<fd>')`), so Bun sends `Content-Length` (it drops it on stream bodies, oven-sh/bun#10507); the validated fd is closed 10 s later. Uploads are the raw body (path in the query) piped into `saveShardDataStream`; the route cancels the adapter's unread tee branch, which otherwise buffered the whole upload. 64 MiB round trip: Content-Length + sha256 match, prod RSS +~11 MiB (Bun 1.4.4 host, 1.3.14 container). `BODY_SIZE_LIMIT` still caps uploads (Bun `maxRequestBodySize` applies to streamed bodies) but memory no longer scales with it. Dev (Vite) RSS is not flat.

- [x] **6.5 Eliminate unnecessary UI polling & discarded Docker inspections** *(Prev #13)* — `c2ac9fc`
  - **Files:** `src/routes/shards/[id]/+page.svelte:251-265,359-362`, `src/routes/shards/[id]/stats/+server.ts:6-10`, `src/routes/shards/[id]/status/+server.ts:18-32`, `src/lib/server/operations/handlers/create-shard.ts:94-108`
  - **Problem:** Open shard tabs poll `/stats` every 2s even when stopped or hidden (rescanning manifests + invoking Docker each time); `/status` separately inspects every 2s; `create-shard.ts` serially inspects every managed container and discards the results.
  - **Fix:**
    - Gate `/stats` polling on `document.visibilityState === 'visible'` AND shard state `=== 'running'`, triggering an immediate refresh when returning to visible/running.
    - Remove the dead serial `inspect` loop in `create-shard.ts` (or use a single listing if live published port checks are actually used).
  - **Test:** Fake-clock unit test verifying zero `/stats` requests while stopped or hidden and immediate refresh on visibility return; unit test on `create-shard` asserting zero per-shard `inspect` calls.

- [x] **6.6 Fix driver & catalog correctness bugs** *(New #17a-e)* — `82c0634`
  - **Files:** `src/lib/server/drivers/minecraft-shared.ts:188-189`, `src/lib/server/drivers/minecraft-mod-platform.ts:72`, `src/lib/server/adapters/catalogs/modrinth.ts:57-65,141`, `src/routes/shards/new/+page.server.ts:96`, `src/lib/server/adapters/catalogs/http.ts:4,30-56`, `src/lib/server/operations/handlers/update-shard.ts:189`
  - **Fixes:**
    - Emit `FABRIC_LOADER_VERSION` / `QUILT_LOADER_VERSION` when `loaderVersion` is set on Fabric/Quilt shards.
    - Use `ww-${id}` (matching `minecraft-shared.ts`) for CurseForge/FTB `projectName` and `containerName` instead of `ww-${input.slug}`.
    - In `ModrinthCatalog.toCatalogVersion()`, return `v.project_id` from the API payload (add `project_id` to `ModrinthVersion` + type guard) instead of echoing the caller-supplied `projectId`, so `shards/new/+page.server.ts:96` genuinely verifies version ownership.
    - In `fetchCatalogJson()`, keep the abort timer active until the body stream finishes (clear in outer `finally`), and raise/adjust the 512 KiB response cap for large Modrinth version lists (e.g., 4–8 MiB).
    - In `update-shard.ts`, record whether the shard was running before stopping it, and only call `runtime.up()` + readiness wait if it was previously running (or requested).
  - **Test:** Unit tests for each of the five fixes (Fabric/Quilt env vars, CF/FTB UUID container names, mismatched Modrinth `project_id` rejection, slow-body catalog timeout, updating a stopped shard leaves it stopped).

- [x] **6.7 Fix terminal socket init order, cookie decoding, and concurrent attach race** *(New #17f)* — `36ba25c`
  - **Files:** `src/hooks.server.ts:51-62`, `src/lib/server/terminal/socket.ts:53,72,268-296`
  - **Problem:** `/socket.io/` is handled before `initialize()` runs migrations (fresh DB has no `sessions` table); `decodeURIComponent()` throws uncaught `URIError` on malformed cookie `%` escapes; concurrent `terminal:attach` calls across two shards race and leak the first shard's `clients` entry and Docker attach session.
  - **Fix:**
    - Run `initialize()` before the `/socket.io/` branch in `hooks.server.ts`.
    - Wrap `decodeURIComponent()` in `try/catch` (returning `null`/`false` on `URIError`).
    - Sequence/serialize per-socket `attachSocket()` calls (e.g., attach generation counter) so stale attaches clean up instead of leaving a leaked client in the previous shard's session.
  - **Test:** Unit tests for malformed `%E0%A4%A` session cookie, fresh-DB `/socket.io/` auth check, and rapid back-to-back `terminal:attach` across two shards asserting zero leaked client entries.
  - **Follow-up:** `b45a7e1` — the dev Vite socket plugin calls `initialize()` before handshake auth (a fresh-root first `/socket.io/` request used to crash `bun run dev` with `no such table: sessions`) and is attached before the server listens.

---

### Final Release Gate (After All Phases)
- [ ] Run `bun run check` (0 errors, 0 warnings)
- [ ] Run `bun test` (0 failures, with Docker isolated)
- [ ] Run `rm -rf build/ && bun run build` (0 errors)
- [ ] Smoke-test key flows in both `bun run dev` (Vite SSR) and `bun ./build/index.js` (production), including plain HTTP LAN browser import, file editor/copy/download, start/cancel/backup/restore, and logout → terminal disconnect.

