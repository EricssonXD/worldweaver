# Worldweaver — Agent Instructions

This file defines the rules that coding agents must follow when working on the Worldweaver project.

---

## 1. Development workflow

### 1.1 Always test before calling something done

No task is complete until its tests pass. The required verification commands are:

```bash
bun install --frozen-lockfile   # if dependencies changed
bun run check                   # TypeScript + Svelte check — 0 errors required
bun test                        # all unit/integration tests — 0 failures required
bun run build                   # production build — must succeed
```

### 1.2 Trace the full user flow before writing code

Before writing a single line, read every file the change touches from request
entry to response. For a route change this means: the SvelteKit page/action,
every use-case function it calls, every adapter function those call, and the
runtime context (dev SSR vs production Bun) each runs in. Do NOT skip this
step. The smallest diff in the wrong file ships two bugs.

After writing, verify the end-to-end flow in EVERY mode the user will run:
- `bun run dev` (Vite SSR dev server — most restrictive, Bun globals absent)
- `bun run build && bun ./build/index.js` (production — full Bun runtime)
- Standalone scripts (`bun run scripts/...`) if applicable

A change that works in production but breaks in dev mode is not done. A change
that passes isolated unit tests but fails when the user clicks a button is
not done.

### 1.3 Make meaningful commits, not single huge ones

Commit each logical unit of work independently. A good commit:

- Is **one concern** (e.g., "add validation policies" not "add everything")
- Has a descriptive message explaining **what and why**
- Includes **tests** for everything it adds
- Passes all checks (`bun run check && bun test`) at commit time

Bad commits:
- `"WIP"` or `"fix stuff"` — unclear what changed
- One commit adding 40 files across 6 concerns
- Committing code without tests

### 1.4 Commit order for phases

For each implementation phase:
1. Write the implementation code
2. Write the tests for that code
3. Run `bun run check && bun test` — fix any failures
4. Only then commit with `git add -A`

### 1.5 Always verify the production build works

```bash
bun run build
```

The production build uses `svelte-adapter-bun` and must succeed. Watch for `MISSING_EXPORT` errors — they mean a route imports something that doesn't exist.

---

## 2. Testing rules

### 2.1 Every non-trivial function needs a test

"Non-trivial" means: any logic with branches, loops, validation, state transitions, or I/O.

Exceptions: trivial getters, simple passthrough re-exports, Svelte component boilerplate.

### 2.2 Place tests in the correct directory

| Test type | Location |
|---|---|
| Unit tests (pure functions) | `tests/unit/<module>/` |
| Adapter tests (SQLite, filesystem) | `tests/unit/adapters/` |
| Docker integration tests | `tests/docker/` |
| Browser/E2E tests | `tests/e2e/` |
| Integration/smoke tests | `tests/integration/` |
| Test helpers | `tests/helpers/` |

### 2.3 Use relative imports in tests

Do not use `$lib` aliases in test files. Use relative `../../src/lib/...` paths instead. Bun resolves them correctly at runtime.

### 2.4 Never mock what you can test with real implementations

Prefer:
- Real SQLite with temp database files for persistence tests
- Real filesystem with temp directories for filesystem tests
- Real password hashing for auth tests where practical

Use fakes only for external dependencies (Docker, network, Modrinth API).

### 2.5 Every route change needs an integration test that posts real data

When modifying a route handler or any function in its call chain, add or update
an integration test (in `tests/integration/`) that:
1. Seeds the database with test data
2. Starts the production server
3. Sends a real HTTP request with the relevant payload
4. Asserts the response status, body shape, and side effects (cookies, DB state)

Unit tests with mocked dependencies are necessary but not sufficient — they
cannot catch runtime issues like missing Bun globals, wrong import paths, or
CSRF misconfiguration. The integration test is the proof that the full stack
works.

### 2.6 Integration tests need the production build

The dev server (`bun run dev`) uses Vite's SSR which can't resolve `bun:sqlite`. Integration tests MUST:
1. Build with `bun run build`
2. Start the production server (`bun ./build/index.js`)
3. Test against the production server

### 2.7 Test isolation

- Every test creates its own temp directory (`/tmp/worldweaver-test-*`)
- Cleanup removes temp files in `afterEach`/`afterAll`
- Never use `/srv/worldweaver` in tests (the `isTestRoot()` check rejects it)

---

## 3. Production build caveats

### 3.1 bun:sqlite must be externalized

The `vite.config.ts` has:
```ts
ssr: { external: ['bun:sqlite'] }
```

This is REQUIRED. Do not remove it. The `bun:` protocol can't be resolved by Node.js.

### 3.2 The `Bun` global does not exist in Vite SSR dev mode

Vite 8's dev-mode module runner creates an isolated execution context where
Bun globals (`Bun`, `Bun.password`, `Bun.file`, etc.) are NOT available.
`process.versions.bun` IS set, and `import('bun:sqlite')` works when
externalized, but `Bun` itself is undefined.

This applies to:
- Every route handler (`src/routes/**/*.server.ts`)
- Every module imported by a route handler
- Every SvelteKit hook (`src/hooks.server.ts`)

**Rules for Bun-specific APIs:**
1. NEVER use `Bun.<anything>` directly in route handlers or their imports.
   The `Bun` identifier is undefined in Vite SSR module scope.
2. If you need `Bun.password`, `Bun.file`, `Bun.write`, or any other Bun API
   in a route handler, import it from a third-party library that works in
   both Bun and Node.js, or externalize the call site (see rule 3.2a).
3. Always verify the fix in `bun run dev`, not just `bun ./build/index.js`.
   Production-only testing hides these bugs.

### 3.2a Externalizing Bun modules for Vite SSR

The database module (`src/lib/server/adapters/persistence/database.ts`)
demonstrates the correct pattern for using Bun-specific modules in Vite SSR:

```ts
import { createRequire } from 'node:module';
const runtimeRequire = createRequire(import.meta.url);
// vite.config.ts has ssr.external: ['bun:sqlite'], so Vite leaves this
// require() intact and Bun resolves 'bun:sqlite' natively at runtime.
const db = new (runtimeRequire('bun:sqlite').Database)(path);
```

If you MUST use a Bun built-in in a route handler, follow this pattern:
1. Add the module name to `ssr.external` in `vite.config.ts`
2. Use `createRequire(import.meta.url)('module-name')` to load it
3. Verify the module can actually be resolved by Node.js's CJS loader
   (not all Bun built-ins accept this — test in `bun run dev` first)

**But prefer using a cross-runtime library** (`@node-rs/argon2`, `better-sqlite3`,
etc.) over the `createRequire` pattern whenever one exists. It's simpler,
types correctly, and works without vite config changes.

### 3.2b Never use `require('bun')` — the module exists in Bun but not in Node's CJS resolver

Unlike `bun:sqlite`, the `bun` module (without colon) cannot be loaded via
`createRequire` in Vite SSR. Node.js's CJS module resolver has no hook for
bare `bun`. Even adding it to `ssr.external` won't help. Use a
cross-runtime library instead.

### 3.3 Migrations are embedded in startup code

The migration SQL is in `src/lib/server/startup/init.ts`, not in separate SQL files loaded at runtime. This is intentional — filesystem path resolution fails in the built production bundle. Add new migrations by appending to the `runEmbeddedMigrations()` function.

### 3.4 Always rebuild after changing server code

```bash
rm -rf build/ && bun run build
```

---

## 4. Architecture constraints

### 4.1 Dependency direction

```
routes → use-cases → core/contracts
adapters → core/contracts
drivers → core/contracts
composition root → everything concrete
```

Forbidden:
- `core/` imports SvelteKit, Bun, SQLite, Docker, or UI modules
- `use-cases/` imports SvelteKit route modules
- `routes/` directly calls SQLite, Docker, or filesystem mutation
- `drivers/` accesses the database or executes Docker commands

### 4.2 Module boundaries

Each module directory has a `README.md` stating allowed/forbidden imports. Read it before adding a new file to that module.

### 4.3 Error handling

All expected errors use `WorldweaverError` with stable error codes. Browser responses expose only `code`, `message`, and optional `details` — never stack traces.

### 4.4 Bun runtime features and `bun:` builtins

All code using `bun:sqlite` or other `bun:` protocol modules MUST be isolated in `src/lib/server/adapters/persistence/database.ts`. No other file should import `bun:sqlite` directly.

---

## 5. shadcn-svelte UI components

This project uses [shadcn-svelte](https://shadcn-svelte.com) (style: `rhea`, icons: `lucide`).

**Before any UI work, read [`docs/DESIGN.md`](docs/DESIGN.md)** — page shell, tokens/themes, house components, feedback states, motion, accessibility and the definition of done for UI changes.

### 5.1 Use existing components first

Check `src/lib/components/ui/` before writing custom UI. Run `bunx --bun shadcn-svelte@latest add` (no args) to browse available components.

### 5.2 Import conventions

```ts
// Multi-part components (card, field, dialog, select, tabs)
import * as Card from "$lib/components/ui/card";
import * as Field from "$lib/components/ui/field";

// Single-component barrels (button, input, badge, label, separator, skeleton)
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { Badge } from "$lib/components/ui/badge";
```

### 5.3 Form layout

```svelte
<Field.FieldGroup class="gap-4">
  <Field.Field>
    <Field.FieldLabel for="email">Email</Field.FieldLabel>
    <Input id="email" name="email" type="email" required />
  </Field.Field>
</Field.FieldGroup>
<Button type="submit">Submit</Button>
```

### 5.4 Card composition

```svelte
<Card.Root>
  <Card.Header>
    <Card.Title>Title</Card.Title>
    <Card.Description>Description</Card.Description>
  </Card.Header>
  <Card.Content>Body content</Card.Content>
</Card.Root>
```

### 5.5 Rules

- **`class` for layout, not styling.** Never override component colors or typography.
- **No `space-x-*` or `space-y-*`.** Use `flex` with `gap-*`.
- **Use `size-*` when width and height are equal.** `size-10` not `w-10 h-10`.
- **No manual `dark:` overrides.** Use semantic tokens (`bg-background`, `text-muted-foreground`).
- **Use `cn()` for conditional classes.**
- **Icons in buttons use `data-icon`.** `data-icon="inline-start"` or `data-icon="inline-end"`.
- **Use semantic colors.** `bg-primary`, `text-muted-foreground`, `variant="outline"`, etc.
- **Prefer built-in variants before custom styles.**

### 5.6 Adding new components

```bash
bunx --bun shadcn-svelte@latest add <name>
bunx --bun shadcn-svelte@latest add --all   # add everything
```

After adding, read the `.svelte` files to understand the API. Verify imports use the project's `$lib/components/ui/` alias.

---

## 6. Bootstrap reference

To recreate this project from scratch:

```bash
bun x sv create worldweaver --add tailwindcss
cd worldweaver
bun x shadcn-svelte init --preset b1VlItuK
bun add -d svelte-adapter-bun @types/bun @types/node
```

Then configure `svelte.config.js` with `svelte-adapter-bun` and `vite.config.ts` with `ssr.external: ['bun:sqlite']`.
