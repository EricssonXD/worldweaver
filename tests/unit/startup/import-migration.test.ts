import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { runEmbeddedMigrations } from '../../../src/lib/server/startup/init';

let db: Database;

afterEach(() => db?.close());

describe('import schema migration', () => {
	it('upgrades the production v4 shape, backfills canonical layouts, and is idempotent', () => {
		db = new Database(':memory:');
		db.run('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
		for (const version of [1, 2, 3, 4]) db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, new Date().toISOString()]);
		db.run(`CREATE TABLE import_sessions (
			id TEXT PRIMARY KEY,
			detected_inventory_json TEXT,
			expected_digest TEXT,
			state TEXT NOT NULL
		)`);
		db.run("INSERT INTO import_sessions (id, detected_inventory_json, expected_digest, state) VALUES ('legacy', '{}', ?, 'ready_to_create')", ['a'.repeat(64)]);

		runEmbeddedMigrations(db, '/tmp/worldweaver-migration-test');
		const columns = db.query('PRAGMA table_info(import_sessions)').all() as Array<{ name: string }>;
		expect(columns.map((column) => column.name)).toEqual(expect.arrayContaining(['root_detection_json', 'selected_layout_json', 'verification_error_json', 'revision']));
		expect(db.query('SELECT selected_layout_json, revision FROM import_sessions WHERE id = ?').get('legacy')).toMatchObject({
			selected_layout_json: JSON.stringify({ kind: 'data', rootPath: 'data', digest: 'a'.repeat(64) }),
			revision: 0
		});

		runEmbeddedMigrations(db, '/tmp/worldweaver-migration-test');
		expect((db.query('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 5').get() as { count: number }).count).toBe(1);
	});
});
