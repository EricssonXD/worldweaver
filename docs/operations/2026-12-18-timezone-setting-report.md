# Timezone setting: report (2026-12-18)

## Summary

Minecraft servers ran in UTC while the host was in `Asia/Hong_Kong`. Worldweaver now has a Timezone setting
(auto-detect from the browser, manual override). Released as **v0.4.5**. After updating and pressing Save,
Sunlit Cobblemon and FTB Evolution 2 were recreated and now run in Hong Kong time.

## Problem

- Host: `Asia/Hong_Kong` (+0800). `society-sunlit-cobblemon` container: `TZ=UTC` (`compose.yaml` line 15).
  `ftb-evo-2-curseforge` had no `TZ` at all (image default, UTC).
- Cause: `renderCompose` set `TZ` from `Intl.DateTimeFormat().resolvedOptions().timeZone` of the Worldweaver
  process. The app runs in a container, so it reports UTC. The value was frozen into each shard's compose file.

## Change

| Part | Where |
|---|---|
| Stored setting `{override, detected}` in `<root>/timezone.json`; zone validated (charset + `Intl`) so it is safe in YAML | `src/lib/server/adapters/filesystem/timezone.ts` |
| Effective zone = override, else browser-detected, else process zone | `effectiveTimeZone()`; used by `hostTimeZone()` in `compose/render.ts` |
| Settings UI row + actions `saveTimeZone`, `detectTimeZone` (browser reports its zone on page load) | `src/routes/settings/+page.{svelte,server.ts}` |
| Apply on Save: rewrite compose, recreate running containers, skip shards busy with backup/restore/update/delete | `src/lib/server/use-cases/shards/apply-timezone.ts` |

## Verification

- `bun run check`: 0 errors. `bun test`: all passing, run twice (before commit and again by `scripts/release.sh`).
- New tests: `tests/unit/adapters/timezone.test.ts`, `tests/unit/use-cases/apply-timezone.test.ts`,
  `tests/integration/timezone.test.ts` (production build, fake Docker, real HTTP posts).
- Dev mode (`bun run dev`): saved a zone and a bad zone through the real route; the page showed the new zone.
- Production check on the server after Save: Sunlit `TZ: Asia/Hong_Kong`, container healthy, logs in HK time.
- Not tested: a real Docker recreate locally (only the fake Docker, plus the production server above).

## Release

- `c82485a` feat(settings): timezone setting with browser auto-detect and manual override.
- Second commit: removed an obsolete assertion in `tests/integration/smoke.test.ts` (port change with Docker
  unavailable no longer returns 503 since the "defer runtime restarts" commit). It was already an uncommitted local
  edit; without it `HEAD` failed the release test run.
- Tag/release `v0.4.5`; image publish workflow succeeded.

## Incident: servers restarted on Save

Pressing Save recreated every running server whose zone changed, with no confirmation. A container's `TZ` only
changes on recreate, so this was by design, but surprising:

- Sunlit Cobblemon went offline during the recreate. Boot takes about 80 s (`Dedicated server took 80.036 seconds
  to load`), so it looked down for a while. It was healthy afterwards (`Up ... (healthy)`).
- `ftb-evo-2-curseforge` was restarted the same way.
- Players were disconnected. No data loss was seen.
- Unrelated: `Invalid species: cobblemon:shayminsky` errors from the trainer mods at start-up (modpack content;
  `Registered 952 trainers` followed, so the server was not blocked).

## Follow-ups

1. **Confirm before restarting** (recommended): list the servers that will restart, with downtime, and offer
   "apply on next start" instead. Not done yet.
2. Settings page text says Save "restarts any running servers"; it should name them once (1) exists.
3. Add `docker`-level coverage of a real recreate if this area changes again.
4. Zone is global; no per-server override.
