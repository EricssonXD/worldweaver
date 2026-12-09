import type { Database } from 'bun:sqlite';
import { getDatabase } from '$lib/server/adapters/persistence/database';
import { resolveRoot, ensureDirectories, migrateShardStorage } from '$lib/server/adapters/filesystem/root';
import { readCurseforgeApiKey, writeCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { markWorldweaverUpdateReady } from '$lib/server/adapters/runtime/worldweaver-update';
import { reconcileHttpsSettingsApplyStatus } from '$lib/server/adapters/runtime/https-settings';
import { interruptRunningOperations } from '$lib/server/adapters/persistence/operation-store';
import { classifyImportSessionsOnStartup, cleanupExpiredImportSessions } from '$lib/server/adapters/persistence/import-store';
import { createAppServices } from '$lib/server/composition';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { autoCleanupReconciliation } from '$lib/server/use-cases/shards/reconcile';
import { recoverInterruptedRestores } from '$lib/server/operations/handlers/restore-shard';

let initialized = false;

export function initialize(): void {
	if (initialized) return;
	initialized = true;

	const root = resolveRoot();
	migrateShardStorage(root);
	ensureDirectories(root);
	markWorldweaverUpdateReady(root);
	void reconcileHttpsSettingsApplyStatus(root).catch(() => undefined);

	const db = getDatabase(root);
	runEmbeddedMigrations(db, root);

	// Import sessions own staging and recovery paths; classify them before generic
	// operation interruption/temp cleanup can treat those paths as abandoned.
	classifyImportSessionsOnStartup(db);
	cleanupExpiredImportSessions(db, root);

	// Operations left 'running' by a crash are stale; the worker only claims 'queued'.
	interruptRunningOperations(db);
	// A restore that crashed between its renames left data/ missing; put the old world back.
	recoverInterruptedRestores(db, root);

	// Start background operation worker
	createAppServices(db, root);

	// Remove only stale tmp workspaces; unmatched containers are reported, never auto-removed. Docker may be unavailable.
	void autoCleanupReconciliation(root, db, new DockerCliRuntime()).catch((error) => {
		console.warn('[reconcile] automatic cleanup skipped:', error instanceof Error ? error.message : error);
	});
}

function hasColumn(db: Database, table: string, column: string): boolean {
		return (db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((entry) => entry.name === column);
}

export function runEmbeddedMigrations(db: Database, root: string): void {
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
		db.run('BEGIN TRANSACTION');
		try {
			if (!hasColumn(db, 'settings', 'curseforge_api_key')) db.run('ALTER TABLE settings ADD COLUMN curseforge_api_key TEXT');
			db.run('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, ?)', [new Date().toISOString()]);
			db.run('COMMIT');
		} catch (err) { db.run('ROLLBACK'); throw err; }
	}

	if (!applied.has(3)) {
		db.run('BEGIN TRANSACTION');
		try {
			if (hasColumn(db, 'settings', 'curseforge_api_key')) {
				const legacy = db.query('SELECT curseforge_api_key FROM settings WHERE id = 1').get() as { curseforge_api_key?: string | null } | null;
				if (!readCurseforgeApiKey(root)) {
					const key = legacy?.curseforge_api_key?.trim() || process.env.CF_API_KEY?.trim();
					if (key) writeCurseforgeApiKey(root, key);
				}
				db.run('ALTER TABLE settings DROP COLUMN curseforge_api_key');
			}
			db.run('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, ?)', [new Date().toISOString()]);
			db.run('COMMIT');
		} catch (err) { db.run('ROLLBACK'); throw err; }
	}

	if (!applied.has(4)) {
		db.run('BEGIN TRANSACTION');
		try {
			db.run(`CREATE TABLE import_sessions (
				id TEXT PRIMARY KEY,
				owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
				actor_id TEXT,
				target_shard_id TEXT,
				source_mode TEXT NOT NULL CHECK (source_mode IN ('same_host', 'remote_cli', 'browser_upload')),
				staging_path TEXT NOT NULL,
				detected_inventory_json TEXT,
				expected_size INTEGER,
				expected_digest TEXT,
				received_offset INTEGER NOT NULL DEFAULT 0 CHECK (received_offset >= 0),
				expires_at TEXT NOT NULL,
				verify_operation_id TEXT UNIQUE,
				create_operation_id TEXT UNIQUE,
				apply_operation_id TEXT UNIQUE,
				reviewed_target_json TEXT,
				auto_apply_after_create INTEGER NOT NULL DEFAULT 0 CHECK (auto_apply_after_create IN (0, 1)),
				start_choice TEXT CHECK (start_choice IN ('start', 'stopped')),
				reservation_id TEXT,
				recovery_metadata_json TEXT,
				state TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`);
			db.run('CREATE INDEX import_sessions_owner_idx ON import_sessions(owner_id, created_at)');
			db.run('CREATE INDEX import_sessions_target_idx ON import_sessions(target_shard_id)');
			db.run(`CREATE TABLE import_tokens (
				token_hash TEXT PRIMARY KEY,
				session_id TEXT NOT NULL REFERENCES import_sessions(id) ON DELETE CASCADE,
				owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
				expires_at TEXT NOT NULL,
				max_bytes INTEGER NOT NULL,
				allowed_methods TEXT NOT NULL,
				consumed_at TEXT,
				created_at TEXT NOT NULL
			)`);
			db.run('CREATE INDEX import_tokens_session_idx ON import_tokens(session_id)');
			db.run(`CREATE TABLE import_chunks (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				session_id TEXT NOT NULL REFERENCES import_sessions(id) ON DELETE CASCADE,
				offset INTEGER NOT NULL CHECK (offset >= 0),
				length INTEGER NOT NULL CHECK (length > 0),
				digest TEXT,
				created_at TEXT NOT NULL,
				UNIQUE(session_id, offset)
			)`);
			db.run(`CREATE TABLE import_reservations (
				id TEXT PRIMARY KEY,
				session_id TEXT NOT NULL UNIQUE REFERENCES import_sessions(id) ON DELETE CASCADE,
				reserved_bytes INTEGER NOT NULL CHECK (reserved_bytes >= 0),
				staged_bytes INTEGER NOT NULL DEFAULT 0,
				expanded_bytes INTEGER NOT NULL DEFAULT 0,
				recovery_bytes INTEGER NOT NULL DEFAULT 0,
				state TEXT NOT NULL CHECK (state IN ('active', 'released')),
				created_at TEXT NOT NULL,
				released_at TEXT
			)`);
			db.run("CREATE UNIQUE INDEX import_one_active_reservation_idx ON import_reservations(state) WHERE state = 'active'");
			db.run(`CREATE TABLE mutation_leases (
				target_shard_id TEXT PRIMARY KEY,
				session_id TEXT NOT NULL UNIQUE REFERENCES import_sessions(id) ON DELETE CASCADE,
				owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
				acquired_at TEXT NOT NULL,
				expires_at TEXT,
				released_at TEXT
			)`);
			db.run(`CREATE TABLE import_recovery (
				session_id TEXT PRIMARY KEY REFERENCES import_sessions(id) ON DELETE CASCADE,
				journal_json TEXT NOT NULL DEFAULT '{}',
				previous_tree_path TEXT,
				staged_tree_path TEXT,
				updated_at TEXT NOT NULL
			)`);
			db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (4, ?)', [new Date().toISOString()]);
			db.run('COMMIT');
		} catch (err) {
			db.run('ROLLBACK');
			throw err;
		}
	}

	if (!applied.has(5)) {
		db.run('BEGIN TRANSACTION');
	try {
		db.run('ALTER TABLE import_sessions ADD COLUMN root_detection_json TEXT');
		db.run('ALTER TABLE import_sessions ADD COLUMN selected_layout_json TEXT');
		db.run('ALTER TABLE import_sessions ADD COLUMN verification_error_json TEXT');
		db.run('ALTER TABLE import_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
		// Pre-root-selection imports only accepted the canonical data/ envelope.
		// Preserve those in-flight sessions by reconstructing their safe layout.
		db.run(`UPDATE import_sessions SET selected_layout_json = '{"kind":"data","rootPath":"data","digest":"' || expected_digest || '"}'
			WHERE selected_layout_json IS NULL AND detected_inventory_json IS NOT NULL AND expected_digest IS NOT NULL
			AND state IN ('ready_to_create', 'target_create_failed', 'creating_target', 'ready_to_attach', 'applying', 'apply_interrupted')`);
		db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (5, ?)', [new Date().toISOString()]);
		db.run('COMMIT');
	} catch (err) {
		db.run('ROLLBACK');
		throw err;
	}
	}
}
