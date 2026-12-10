# Worldweaver UI/UX design guide

Rules every agent must follow when touching UI (`src/routes/**/*.svelte`, `src/lib/components/**`, `src/routes/layout.css`).
This complements AGENTS.md §5 (shadcn-svelte rules). When this doc and the code disagree, the code in the files cited here wins — then fix this doc.

Source of truth:

| What | Where |
|---|---|
| Tokens, themes, motion, focus | `src/routes/layout.css` |
| Theme list | `src/lib/client/themes.ts` |
| App shell (header, nav, toasts, confirm host) | `src/routes/+layout.svelte` |
| shadcn config (style `rhea`, base `neutral`, icons `lucide`) | `components.json` |
| Past audit + open items | `docs/plans/ui-polish-audit.md` |

---

## 1. Before you write UI

1. Look in `src/lib/components/ui/` (shadcn) and `src/lib/components/` (house) first. Installed shadcn parts: alert-dialog, badge, button, card, checkbox, dialog, dropdown-menu, field, input, label, radio-group, select, separator, skeleton, sonner, switch, textarea.
2. Need another shadcn part? `bunx --bun shadcn-svelte@latest add <name>` — never hand-roll one.
3. Copy the structure of the nearest existing page (e.g. `trash/+page.svelte` for lists, `settings/+page.svelte` for settings).
4. Never edit `src/lib/components/ui/*` to restyle one usage. Pass layout classes or pick a variant.

## 2. House components and helpers — use these, don't reinvent

| Need | Use |
|---|---|
| Submit button with pending spinner | `SubmitButton` (`pending`, `pendingLabel="Saving…"`) |
| Track in-flight form + toast result | `FormPending` from `$lib/client/form-pending.svelte` → `use:enhance={pending.enhance('key', submit, { success: 'Saved' })}` |
| Yes/no confirm | `await confirmDialog({ title, description, confirmLabel, destructive })` from `$lib/client/confirm.svelte`. **Never** `window.confirm()`. |
| Irreversible action (delete, purge, restore) | `TypedConfirmDialog` (user types the slug; `acknowledge` checkbox) |
| Label + description + control row | `SettingsRow`, inside a `divide-y` container in one card |
| Server state badge | `ShardStatus` |
| Shard sub-pages tabs | `ShardNavigation` |
| Success / error feedback after an action | sonner `toast` (via `FormPending`) |
| Conditional classes | `cn()` from `$lib/utils` |

## 3. Page shell

The root layout already renders the sticky header, `<main id="main">`, skip link, progress bar, `<Toaster>` and `<ConfirmHost>`. Pages must **not** add another `<main>`, header, `min-h-screen`, or toaster.

Every page:

```svelte
<svelte:head><title>Page name · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">          <!-- max-w-3xl for forms/settings -->
  <a href="/parent" class="mb-4 inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
    <ArrowLeft class="size-3.5" aria-hidden="true" />Parent
  </a>                                              <!-- optional back link -->
  <div class="mb-6">
    <h1 class="text-2xl font-semibold">Title</h1>
    <p class="text-sm text-muted-foreground">One-line purpose.</p>
  </div>
  …
</div>
```

- Widths: `max-w-6xl` for lists/dashboards (matches the header), `max-w-3xl` for settings and forms. Nothing else.
- Heading scale: page `h1` = `text-2xl font-semibold`; section heading = `h2 class="mb-2 text-sm font-medium text-muted-foreground"` above a card, linked with `aria-labelledby`. Don't introduce `text-3xl` or eyebrows.
- Group related small settings into **one card per section** with `divide-y` rows (`Card.Root class="py-1"`), not one card per value.
- Use inline strips for summary stats, not a card per number.

## 4. Color and theming

- Three themes × light/dark (`cartography`, `twilight` (default), `field-notes`) via `data-theme` + `.dark`. Any color you hard-code will be wrong in at least five of the six.
- Only semantic tokens: `background`, `foreground`, `card`, `muted(-foreground)`, `primary`, `secondary`, `accent`, `destructive`, `border`, `input`, `ring`, plus the project tokens **`brand`/`brand-foreground`**, **`success`**, **`warning`**.
- Forbidden: Tailwind palette colors (`emerald-*`, `amber-*`, `green-600`, `yellow-*`, `zinc-*`…), hex/rgb in markup, `dark:` variants.
- Tokens are **oklch/hex, not HSL**. Never write `hsl(var(--…))` — it is invalid and silently renders nothing. Use the utility (`bg-primary`) or `var(--primary)` directly.
- Tinted status surface pattern: `border-success/30 bg-success/10 text-success` (same for `warning`, `destructive`).
- Adding a token: define it in **every** theme block in `layout.css` (light + dark for each theme) and map it in `@theme inline`.

## 5. Typography and copy

- Font is Inter Variable (already global). Don't import fonts.
- Sentence case everywhere: buttons, labels, headings ("Save and apply", not "Save And Apply").
- Use the real ellipsis `…`: pending labels (`Saving…`), and buttons that open a further step (`Purge…`). Never `...`.
- Numbers that change or align: `tabular-nums`. Truncate long names with `min-w-0` + `truncate`.
- Pluralize correctly (`1 deleted shard`, `2 deleted shards`).
- Empty states: a bold one-liner + a muted sentence saying what will appear / what to do, centered `py-8`. Never a bare "No items."
- Error copy says what failed and, if possible, what to do next. Never show stack traces or raw enum values (map states to labels like `ShardStatus` does).

## 6. Feedback and state

Every action has visible pending, success and failure:

- **Pending:** `SubmitButton` with `pending` + `pendingLabel`. Spinners delay 150 ms (`animate-delayed-in`) so fast actions don't flicker. Loading content uses `Skeleton` shaped like the result, not "Loading…" text.
- **Success:** toast via `FormPending` options. Inline `role="status" aria-live="polite"` notes only for long-running state (updates, restarts).
- **Failure:** inline `role="alert"` block `rounded-md bg-destructive/10 p-3 text-sm text-destructive`, or a toast. If a modal is open, render the error **inside** the modal — anything behind it is invisible.
- Enhanced forms keep typed input after failure (`update({ reset: false })`).
- Destructive flows: `confirmDialog({ destructive: true })` for reversible ones, `TypedConfirmDialog` for irreversible ones. Destructive buttons use `variant="destructive"`.

## 7. Motion

Defined once in `layout.css`; reuse, don't add keyframes ad hoc.

- Durations: hover 150 ms, UI 250 ms, views ~300 ms. Easing `var(--ease-out)`.
- Animate only `transform`/`opacity`/colors. Never `transition-all` — list properties (`transition-colors duration-150`).
- List entrance: `class="animate-enter" style="--i: {index}"` (staggered, capped).
- The only infinite loop allowed is `animate-status-pulse` on status dots (and spinners).
- `prefers-reduced-motion` is handled globally; don't override it. Route cross-fades come from View Transitions in `+layout.svelte`.

## 8. Accessibility (non-negotiable)

- No interactive inside interactive: no `<a><Button>`. Use `<Button href=…>` or style the link.
- Icon-only buttons need `aria-label` (and `title`). Decorative icons get `aria-hidden="true"`. Icons in buttons use `data-icon="inline-start|inline-end"` on the icon.
- Every input has a label (`for`/`id`, `Field.FieldLabel`, or `aria-label`).
- Status is never color alone — always a text label next to the dot/tint.
- Active nav/tab uses `aria-current="page"`.
- Keep the global focus-visible ring; never `outline-none` without a replacement.
- Prefer shadcn `Dialog`/`DropdownMenu`/`Select`/`Switch`/`Checkbox` over native `<dialog>`, `<details>` menus, or raw `<select>`/checkbox — they bring keyboard and Escape handling.
- Layouts stack on mobile (`flex-col` → `sm:flex-row`) and must work at 360 px wide.

## 9. Tailwind rules (recap of AGENTS.md §5.5)

`gap-*` not `space-*`; `size-*` for squares; `class` on shadcn components for layout only; built-in variants before custom styles; `cn()` for conditionals.

## 10. Common mistakes caught in past audits

| Don't | Do |
|---|---|
| `hsl(var(--background))` | `bg-background` / `var(--background)` |
| `text-green-600 dark:text-green-400` | `text-success` |
| `window.confirm()` | `confirmDialog()` / `TypedConfirmDialog` |
| `<a href><Button>…</Button></a>` | `<Button href>` |
| Nested `<main>`, `min-h-screen` in a page | Page content only, layout owns the shell |
| Plain `<Button type="submit">` with no pending state | `SubmitButton` + `FormPending` |
| `"Loading..."` text | `Skeleton` / `…` |
| `transition-all` | `transition-colors` / `transition-[transform,opacity]` |
| Error shown behind an open modal | Render it inside the modal |
| Shared `<title>` | `<svelte:head><title>X · Worldweaver</title>` per page |
| Title Case labels | Sentence case |

## 11. Definition of done for UI changes

1. `bun run check`, `bun test`, `bun run build` pass (AGENTS.md §1).
2. Viewed in the browser (`bun run dev`) in **light and dark** and at least two themes, desktop and ~375 px mobile.
3. Keyboard-only pass: tab order, visible focus, Escape closes dialogs/menus.
4. Pending, success, failure and empty states all exercised.
5. If you fixed or deferred something from `docs/plans/ui-polish-audit.md`, update its checkbox.
