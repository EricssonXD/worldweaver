import type { Database } from 'bun:sqlite';
import { WORLDWEAVER_ROOT_DEFAULT } from '$lib/shared/constants';

let db: Database | null = null;

async function getDbModule(): Promise<typeof import('bun:sqlite')> {
	return await import('bun:sqlite');
}

export async function getDatabase(root?: string): Promise<Database> {
	if (db) return db;
	const { Database: DB } = await getDbModule();
	db = await initDb(DB, root);
	return db;
}

async function initDb(DB: new (path: string) => Database, root?: string): Promise<Database> {
	const dataRoot = root ?? process.env.WORLDWEAVER_ROOT ?? WORLDWEAVER_ROOT_DEFAULT;
	const dbPath = `${dataRoot}/worldweaver.db`;
	const instance = new DB(dbPath);
	instance.run('PRAGMA journal_mode = WAL');
	instance.run('PRAGMA foreign_keys = ON');
	instance.run('PRAGMA busy_timeout = 5000');
	instance.run('PRAGMA synchronous = FULL');
	return instance;
}

let _syncDb: Database | null = null;

function loadBunSqliteSync(): { Database: new (path: string) => Database } {
	// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
	return require('bun:sqlite');
}

export function getDatabaseSync(root?: string): Database {
	if (_syncDb) return _syncDb;
	const { Database: DB } = loadBunSqliteSync();
	_syncDb = initDbSync(DB, root);
	return _syncDb;
}

function initDbSync(DB: new (path: string) => Database, root?: string): Database {
	const dataRoot = root ?? process.env.WORLDWEAVER_ROOT ?? WORLDWEAVER_ROOT_DEFAULT;
	const dbPath = `${dataRoot}/worldweaver.db`;
	const instance = new DB(dbPath);
	instance.run('PRAGMA journal_mode = WAL');
	instance.run('PRAGMA foreign_keys = ON');
	instance.run('PRAGMA busy_timeout = 5000');
	instance.run('PRAGMA synchronous = FULL');
	return instance;
}

export function closeDatabase(): void {
	if (db) { db.close(); db = null; }
	if (_syncDb) { _syncDb.close(); _syncDb = null; }
}
