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

	// U2 tables mirror the embedded production migration. Tests use this helper
	// instead of loading production startup so they remain isolated and fast.
	db.run(`CREATE TABLE IF NOT EXISTS import_sessions (
		id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
		actor_id TEXT, target_shard_id TEXT,
		source_mode TEXT NOT NULL, staging_path TEXT NOT NULL, detected_inventory_json TEXT,
		expected_size INTEGER, expected_digest TEXT, received_offset INTEGER NOT NULL DEFAULT 0,
		expires_at TEXT NOT NULL, verify_operation_id TEXT UNIQUE, create_operation_id TEXT UNIQUE,
		apply_operation_id TEXT UNIQUE, reviewed_target_json TEXT,
		auto_apply_after_create INTEGER NOT NULL DEFAULT 0, start_choice TEXT, reservation_id TEXT,
		recovery_metadata_json TEXT, root_detection_json TEXT, selected_layout_json TEXT,
		verification_error_json TEXT, revision INTEGER NOT NULL DEFAULT 0,
		state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
	)`);
	db.run(`CREATE TABLE IF NOT EXISTS import_tokens (
		token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES import_sessions(id) ON DELETE CASCADE,
		owner_id INTEGER NOT NULL, expires_at TEXT NOT NULL, max_bytes INTEGER NOT NULL,
		allowed_methods TEXT NOT NULL, consumed_at TEXT, created_at TEXT NOT NULL
	)`);
	db.run(`CREATE TABLE IF NOT EXISTS import_chunks (
		id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES import_sessions(id) ON DELETE CASCADE,
		offset INTEGER NOT NULL, length INTEGER NOT NULL, digest TEXT, created_at TEXT NOT NULL,
		UNIQUE(session_id, offset)
	)`);
	db.run(`CREATE TABLE IF NOT EXISTS import_reservations (
		id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE REFERENCES import_sessions(id) ON DELETE CASCADE,
		reserved_bytes INTEGER NOT NULL, staged_bytes INTEGER NOT NULL DEFAULT 0,
		expanded_bytes INTEGER NOT NULL DEFAULT 0, recovery_bytes INTEGER NOT NULL DEFAULT 0,
		state TEXT NOT NULL, created_at TEXT NOT NULL, released_at TEXT
	)`);
	db.run(`CREATE TABLE IF NOT EXISTS mutation_leases (
		target_shard_id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE REFERENCES import_sessions(id) ON DELETE CASCADE,
		owner_id INTEGER NOT NULL, acquired_at TEXT NOT NULL, expires_at TEXT, released_at TEXT
	)`);
	db.run(`CREATE TABLE IF NOT EXISTS import_recovery (
		session_id TEXT PRIMARY KEY REFERENCES import_sessions(id) ON DELETE CASCADE,
		journal_json TEXT NOT NULL DEFAULT '{}', previous_tree_path TEXT, staged_tree_path TEXT, updated_at TEXT NOT NULL
	)`);
	db.run("CREATE UNIQUE INDEX IF NOT EXISTS import_one_active_reservation_idx ON import_reservations(state) WHERE state = 'active'");
	db.run("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (4, datetime('now'))");
	db.run("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (5, datetime('now'))");
}
