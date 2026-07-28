import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// From: tests/helpers/migrate.ts
// Up 2 dirs to reach project root, then into migrations/
const MIGRATIONS_DIR = resolve(__dirname, '../../migrations');

export function applyTestMigrations(db: Database): void {
	db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at TEXT NOT NULL
	)`);

	const sql = readFileSync(resolve(MIGRATIONS_DIR, '0001_initial.sql'), 'utf-8');
	const statements = sql.split(';').map(s => s.trim()).filter(s => s.length > 0);
	for (const stmt of statements) {
		db.run(stmt);
	}

	db.run('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (1, datetime(\'now\'))');
}
