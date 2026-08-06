import type { Database } from 'bun:sqlite';
import { getDatabase } from '$lib/server/adapters/persistence/database';
import { resolveRoot, ensureDirectories } from '$lib/server/adapters/filesystem/root';
import { readCurseforgeApiKey, writeCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { interruptRunningOperations } from '$lib/server/adapters/persistence/operation-store';
import { createAppServices } from '$lib/server/composition';

let initialized = false;

export function initialize(): void {
	if (initialized) return;
	initialized = true;

	const root = resolveRoot();
	ensureDirectories(root);

	const db = getDatabase(root);
	runEmbeddedMigrations(db, root);

	// Operations left 'running' by a crash are stale; the worker only claims 'queued'.
	interruptRunningOperations(db);

	// Start background operation worker
	createAppServices(db, root);
}

function runEmbeddedMigrations(db: Database, root: string): void {
	// Ensure schema_migrations table exists
	db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at TEXT NOT NULL
	)`);

	const applied = new Set(
		(db.query('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[])
			.map(r => r.version)
	);

	if (!applied.has(1)) {
		db.run('BEGIN TRANSACTION');
		try {
			db.run(`CREATE TABLE owner (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				username TEXT NOT NULL UNIQUE,
				password_hash TEXT NOT NULL,
				created_at TEXT NOT NULL,
				password_changed_at TEXT NOT NULL
			)`);

			db.run(`CREATE TABLE sessions (
				id_hash TEXT PRIMARY KEY,
				owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
				created_at TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL
			)`);

			db.run(`CREATE TABLE operations (
				id TEXT PRIMARY KEY,
				kind TEXT NOT NULL,
				shard_id TEXT,
				shard_type TEXT,
				shard_slug TEXT,
				status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'interrupted')),
				stage TEXT NOT NULL,
				message TEXT NOT NULL,
				details_json TEXT NOT NULL DEFAULT '{}',
				error_code TEXT,
				created_at TEXT NOT NULL,
				started_at TEXT,
				finished_at TEXT
			)`);

			db.run(`CREATE INDEX operations_status_created_idx ON operations(status, created_at)`);

			db.run(`CREATE TABLE audit_log (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				action TEXT NOT NULL,
				target TEXT,
				details_json TEXT NOT NULL DEFAULT '{}',
				ip_address TEXT,
				created_at TEXT NOT NULL
			)`);

			db.run(`CREATE TABLE settings (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				tcp_port_start INTEGER NOT NULL DEFAULT 25565,
				tcp_port_end INTEGER NOT NULL DEFAULT 26000,
				udp_port_start INTEGER NOT NULL DEFAULT 25565,
				udp_port_end INTEGER NOT NULL DEFAULT 26000
			)`);

			db.run(`INSERT INTO settings (id, tcp_port_start, tcp_port_end, udp_port_start, udp_port_end)
				VALUES (1, 25565, 26000, 25565, 26000)`);

			db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)', [
				new Date().toISOString()
			]);

			db.run('COMMIT');
		} catch (err) {
			db.run('ROLLBACK');
			throw err;
		}
	}

	if (!applied.has(2)) {
		db.run('ALTER TABLE settings ADD COLUMN curseforge_api_key TEXT');
		db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?)', [new Date().toISOString()]);
	}

	if (!applied.has(3)) {
		const legacy = db.query('SELECT curseforge_api_key FROM settings WHERE id = 1').get() as { curseforge_api_key?: string | null } | null;
		if (!readCurseforgeApiKey(root)) {
			const key = legacy?.curseforge_api_key?.trim() || process.env.CF_API_KEY?.trim();
			if (key) writeCurseforgeApiKey(root, key);
		}
		db.run('ALTER TABLE settings DROP COLUMN curseforge_api_key');
		db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (3, ?)', [new Date().toISOString()]);
	}
}
