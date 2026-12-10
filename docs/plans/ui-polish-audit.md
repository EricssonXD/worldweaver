# UI polish audit (2026-12)

Scope: dashboard UI only (routes, layout, shared components). Server code, routes and data flow unchanged.
Status: `[x]` fixed in this pass, `[ ]` left open.

## Global
- [x] `layout.css`: stock neutral palette, no accent, no status tokens, so pages hard-coded `emerald/amber/yellow/green-600` with `dark:` overrides. Added `--brand`, `--success`, `--warning` (light + dark), `color-scheme`, `theme-color`.
- [x] No motion system: added ease-out token, enter/stagger/pulse/progress keyframes, view-transition styles, and one `prefers-reduced-motion` guard that keeps spinners.
- [x] `ui/button`, `ui/badge`: `transition-all`. Now lists properties.
- [x] Focus-visible: native links, summaries, checkboxes and selects had no visible ring. Added a base rule.
- [x] Every page shares one `<title>`. Each page now sets its own.

## Layout / navigation
- [x] `+layout.svelte`: plain text links, no active state, not sticky, no brand mark, no skip link, nav width (5xl) didn't match the content width (6xl).
- [x] No feedback while navigating. Added a delayed top progress bar (`navigating`) and a route cross-fade (View Transitions, pathname changes only).
- [x] Sign out was only on the home page. It's now in the header.
- [x] `shard-navigation.svelte`: active style used `hsl(var(--background))` on oklch tokens (invalid, so the active tab looked like the rest). Rebuilt as underline tabs with `aria-current`.

## Feedback
- [x] No submit pending states anywhere. Added `FormPending` + `SubmitButton` (delayed spinner, "…" label, disabled while in flight).
- [x] No success confirmation after actions. Added sonner toasts (polite live region).
- [x] `shards/+page`: native `confirm()` for container/tmp removal. `shards/[id]/files`: `confirm()` for delete. Both now use an alert dialog (`confirmDialog`).
- [x] `shards/[id]/settings` delete, `trash` purge and `shards/new` create were plain posts. Delete showed no error on failure. Now enhanced with `reset: false`.
- [x] `shards/[id]/files`: action/editor errors rendered behind the open modal `<dialog>`. They now render inside it.

## Per page
- [x] `+page`: "No shards created yet." was hard-coded and false. Replaced with a live status line (skeleton, error copy) and nav cards.
- [x] `shards/+page`: `<a><Button>` nested interactive elements, `transition-all`, numbers not tabular, duplicated footer copy.
- [x] `shards/[id]/+page`: raw `runtimeState` badge text; `hsl(var(--…))` hid the connection dot, the console border and the history-chip styling; "..." instead of "…".
- [x] `imports/+page`, `imports/[id]/+page`: nested `<main>` inside the layout's `<main>`; text-only upload progress; amber utilities.
- [x] `login`, `setup`: `min-h-screen` under a header, `text-green-600`, Title Case copy.
- [x] `shards/new`, `modpacks`: `space-y-4`, `data-icon` on Button instead of the icon, text-only loading (modpacks now uses skeleton cards), yellow utilities.
- [x] `backups`, `trash`: one-line empty states; "MiB" vs "MB".

## Left open
- [x] Console: xterm leaves a black band around the canvas (pre-existing renderer padding vs `#1e1e1e`).
- [x] `shards/[id]/+page` stop menu and `files` "New/Upload/More" menus are custom `<details>` dropdowns. A shadcn dropdown-menu would add keyboard roving and Escape handling.
- [x] Native checkboxes/selects (`settings`, `imports`) are restyled but are not shadcn Checkbox/Switch/Select.
- [x] Shard detail stat labels use uppercase tracking while the list page uses sentence case. The mix is deliberate but could be unified.

## Density pass (2026-12)
- [x] Settings rows (`settings-row.svelte`): shard settings, global settings and the new-server toggles group small settings into one card per section; Save shows only when a value changed.
- [x] Pack mods: search, All/Enabled/Disabled filter, bounded list, staged switches applied in one `toggleMod` request (repeated `filename`, one restart).
- [x] Delete / restore / purge use `typed-confirm-dialog.svelte`; Backups and Trash are single cards of rows.
- [x] Overview health stats and the server-list summary are inline strips instead of one-value cards.
- [ ] `shards/new`: "Server Type" / "Minecraft Version" / "Java Version" labels are Title Case; Minecraft and Java could share a row.
- [ ] `shards/+page`: "Control center" eyebrow and 3xl heading are larger than other pages.
- [ ] `shards/new/modpacks`, `imports/[id]` review form: not reworked beyond the inventory list.
- [ ] Files: the action and editor dialogs are native `<dialog>` rather than shadcn Dialog.
