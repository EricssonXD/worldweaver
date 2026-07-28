# Adapters — Concrete implementations of runtime, persistence, filesystem, and backup

**Allowed imports:** `$lib/server/core/`, `$lib/server/contracts/`, `$lib/shared/`, Bun, SQLite, Node builtins  
**Forbidden imports:** SvelteKit routes, UI components, SvelteKit server modules outside composition root

Adapters are the only code that uses Bun-specific APIs, SQLite, Docker CLI, or filesystem mutation. Each adapter module groups by concern (persistence, runtime, filesystem, compose, backup, catalogs).
