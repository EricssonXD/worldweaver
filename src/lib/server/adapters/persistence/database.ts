import type { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { WORLDWEAVER_ROOT_DEFAULT } from '$lib/shared/constants';

let db: Database | null = null;

// Vite's SSR transforms static require() calls through its own module resolution,
// which fails on bun: protocol. We smuggle the require past Vite by constructing
// it at runtime via the module system, and only when we know Bun is the runtime.
function loadBunSqlite(): { Database: new (path: string) => Database } {
	// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
	const m = require('bun:sqlite');
	return m;
}

export function getDatabase(root?: string): Database {
	if (db) return db;
	const mod = loadBunSqlite();
	db = initDb(mod.Database, root);
	return db;
}

export { getDatabase as getDatabaseSync };

function initDb(DB: new (path: string) => Database, root?: string): Database {
	const dataRoot = root ?? process.env.WORLDWEAVER_ROOT ?? WORLDWEAVER_ROOT_DEFAULT;
	const dbPath = `${dataRoot}/worldweaver.db`;
	// Ensure the directory exists
	try { mkdirSync(dataRoot, { recursive: true, mode: 0o700 }); } catch { /* directory exists */ }
	const instance = new DB(dbPath);
	instance.run('PRAGMA journal_mode = WAL');
	instance.run('PRAGMA foreign_keys = ON');
	instance.run('PRAGMA busy_timeout = 5000');
	instance.run('PRAGMA synchronous = FULL');
	return instance;
}

export function createTestDatabase(dbPath: string): Database {
	const mod = loadBunSqlite();
	const testDb = new mod.Database(dbPath);
	testDb.run('PRAGMA journal_mode = WAL');
	testDb.run('PRAGMA foreign_keys = ON');
	testDb.run('PRAGMA busy_timeout = 5000');
	testDb.run('PRAGMA synchronous = FULL');
	return testDb;
}

export function closeDatabase(): void {
	if (db) { db.close(); db = null; }
}
