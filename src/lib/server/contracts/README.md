# Contracts — Narrow interfaces at security-sensitive or volatile boundaries

**Allowed imports:** `$lib/server/core/`, `$lib/shared/`, TypeScript stdlib  
**Forbidden imports:** SvelteKit, Bun, SQLite, Docker, concrete adapters, UI modules

Contracts define the narrow interfaces that adapters implement. Add a contract only when the boundary touches an external system, carries host-level privilege, or needs deterministic substitutes in tests.
