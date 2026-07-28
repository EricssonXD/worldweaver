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

### 1.2 Make meaningful commits, not single huge ones

Commit each logical unit of work independently. A good commit:

- Is **one concern** (e.g., "add validation policies" not "add everything")
- Has a descriptive message explaining **what and why**
- Includes **tests** for everything it adds
- Passes all checks (`bun run check && bun test`) at commit time

Bad commits:
- `"WIP"` or `"fix stuff"` — unclear what changed
- One commit adding 40 files across 6 concerns
- Committing code without tests

### 1.3 Commit order for phases

For each implementation phase:
1. Write the implementation code
2. Write the tests for that code
3. Run `bun run check && bun test` — fix any failures
4. Only then commit with `git add -A`

### 1.4 Always verify the production build works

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
- Real Bun.password for auth tests where practical

Use fakes only for external dependencies (Docker, network, Modrinth API).

### 2.5 Integration tests need the production build

The dev server (`bun run dev`) uses Vite's SSR which can't resolve `bun:sqlite`. Integration tests MUST:
1. Build with `bun run build`
2. Start the production server (`bun ./build/index.js`)
3. Test against the production server

### 2.6 Test isolation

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

### 3.2 Never use `require('bun:sqlite')` inside route handlers

The database module uses `require('bun:sqlite')` inside a lazily-called function. This works because:
- Production: built server runs under Bun, `require` works
- Dev: won't work (Vite SSR uses Node.js), use `bun run build && bun ./build/index.js` instead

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

## 5. Bootstrap reference

To recreate this project from scratch:

```bash
bun x sv create worldweaver --add tailwindcss
cd worldweaver
bun x shadcn-svelte init --preset b1VlItuK
bun add -d svelte-adapter-bun @types/bun @types/node
```

Then configure `svelte.config.js` with `svelte-adapter-bun` and `vite.config.ts` with `ssr.external: ['bun:sqlite']`.
