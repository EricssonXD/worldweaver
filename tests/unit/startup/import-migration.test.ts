import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runEmbeddedMigrations } from '../../../src/lib/server/startup/init';

let db: Database;

let testRoot: string;

afterEach(() => { db?.close(); if (testRoot) rmSync(testRoot, { recursive: true, force: true }); });

describe('import schema migration', () => {
	it('upgrades the production v4 shape, backfills canonical layouts, and is idempotent', () => {
		testRoot = mkdtempSync('/tmp/worldweaver-migration-test-');
		const databasePath = join(testRoot, 'worldweaver.sqlite');
		db = new Database(databasePath);
		db.run('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
		for (const version of [1, 2, 3, 4]) db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, new Date().toISOString()]);
		db.run(`CREATE TABLE import_sessions (
			id TEXT PRIMARY KEY, owner_id INTEGER, actor_id TEXT, target_shard_id TEXT, source_mode TEXT,
			staging_path TEXT NOT NULL, detected_inventory_json TEXT, expected_size INTEGER, expected_digest TEXT,
			received_offset INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, verify_operation_id TEXT,
			create_operation_id TEXT, apply_operation_id TEXT, reviewed_target_json TEXT,
			auto_apply_after_create INTEGER NOT NULL DEFAULT 0, start_choice TEXT, reservation_id TEXT,
			recovery_metadata_json TEXT, state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
		)`);
		for (const [id, state] of [['ready', 'ready_to_create'], ['target-failed', 'target_create_failed'], ['creating', 'creating_target'], ['attach', 'ready_to_attach'], ['applying', 'applying'], ['interrupted', 'apply_interrupted']] as const) {
			db.run('INSERT INTO import_sessions (id, detected_inventory_json, expected_digest, state, staging_path, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, '{}', 'a'.repeat(64), state, `/tmp/${id}`, '2099-01-01T00:00:00.000Z', new Date().toISOString(), new Date().toISOString()]);
		}

		runEmbeddedMigrations(db, testRoot);
		db.close();
		db = new Database(databasePath);
		const columns = db.query('PRAGMA table_info(import_sessions)').all() as Array<{ name: string }>;
		expect(columns.map((column) => column.name)).toEqual(expect.arrayContaining(['root_detection_json', 'selected_layout_json', 'verification_error_json', 'revision']));
		for (const id of ['ready', 'target-failed', 'creating', 'attach', 'applying', 'interrupted']) {
			expect(db.query('SELECT selected_layout_json, revision FROM import_sessions WHERE id = ?').get(id)).toMatchObject({
				selected_layout_json: JSON.stringify({ kind: 'data', rootPath: 'data', digest: 'a'.repeat(64) }),
				revision: 0
			});
		}

		runEmbeddedMigrations(db, testRoot);
		expect((db.query('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 5').get() as { count: number }).count).toBe(1);
	});
});
