# Core — Domain types, errors, and policies

**Allowed imports:** `src/lib/shared/`, TypeScript stdlib  
**Forbidden imports:** SvelteKit, Bun, SQLite, Docker, any adapter or UI module

This directory contains pure domain types, error codes, validation policies, and state models. No framework-specific code, no side effects, no import of concrete adapters.
