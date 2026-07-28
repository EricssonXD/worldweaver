# Drivers — Built-in game-specific behavior

**Allowed imports:** `$lib/server/core/`, `$lib/server/contracts/`, `$lib/shared/`, TypeScript stdlib  
**Forbidden imports:** SvelteKit, Bun, SQLite, Docker, persistence adapters, UI modules

Each driver implements `ServerDriver` for one game type. Drivers own game-specific decisions: input validation, manifest configuration, environment values, port requirements, readiness rules, and backup preparation. Drivers do not access the database, execute Docker commands, or emit raw Compose.
