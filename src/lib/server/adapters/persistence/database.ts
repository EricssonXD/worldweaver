import type { Database } from 'bun:sqlite';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { WORLDWEAVER_ROOT_DEFAULT } from '$lib/shared/constants';

const runtimeRequire = createRequire(import.meta.url);
let db: Database | null = null;

export function getDatabase(root?: string): Database {
	if (db) return db;
	db = initDb(root);
	return db;
}

export { getDatabase as getDatabaseSync };

function initDb(root?: string): Database {
	const dataRoot = root ?? process.env.WORLDWEAVER_ROOT ?? WORLDWEAVER_ROOT_DEFAULT;
	const dbPath = `${dataRoot}/worldweaver.db`;
	try { mkdirSync(dataRoot, { recursive: true, mode: 0o700 }); } catch { /* directory exists */ }

	const instance = process.versions.bun
		? new (runtimeRequire('bun:sqlite').Database)(dbPath)
		: createNodeDatabase(dbPath);
	instance.run('PRAGMA journal_mode = WAL');
	instance.run('PRAGMA foreign_keys = ON');
	instance.run('PRAGMA busy_timeout = 5000');
	instance.run('PRAGMA synchronous = FULL');
	return instance as Database;
}

function createNodeDatabase(dbPath: string) {
	const instance = new (runtimeRequire('node:sqlite').DatabaseSync)(dbPath);
	return {
		run(sql: string, params: unknown[] = []) {
			return { changes: Number(instance.prepare(sql).run(...params).changes) };
		},
		query(sql: string) {
			return {
				get: (...params: unknown[]) => instance.prepare(sql).get(...params),
				all: (...params: unknown[]) => instance.prepare(sql).all(...params)
			};
		},
		close: () => instance.close()
	};
}

export function createTestDatabase(dbPath: string): Database {
	const testDb = new (runtimeRequire('bun:sqlite').Database)(dbPath);
	testDb.run('PRAGMA journal_mode = WAL');
	testDb.run('PRAGMA foreign_keys = ON');
	testDb.run('PRAGMA busy_timeout = 5000');
	testDb.run('PRAGMA synchronous = FULL');
	return testDb;
}

export function closeDatabase(): void {
	if (db) { db.close(); db = null; }
}
