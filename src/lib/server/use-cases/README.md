# Use Cases — Application operations called from routes

**Allowed imports:** `$lib/server/core/`, `$lib/server/contracts/`, `$lib/shared/`, TypeScript stdlib  
**Forbidden imports:** SvelteKit, Bun, SQLite, Docker, concrete adapters

Use cases orchestrate domain logic by calling contracts and returning results to route handlers. They never import SvelteKit modules directly.
