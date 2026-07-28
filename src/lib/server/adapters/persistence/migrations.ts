import type { Database } from 'bun:sqlite';
import { readFileSync, existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// From: src/lib/server/adapters/persistence/migrations.ts
// Up 5 dirs to reach project root, then into migrations/
const MIGRATIONS_DIR = resolve(__dirname, '../../../../../migrations');

export interface MigrationRecord {
	version: number;
	applied_at: string;
}

export function ensureMigrationsTable(db: Database): void {
	db.run(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at TEXT NOT NULL
		)
	`);
}

export function getAppliedVersions(db: Database): Set<number> {
	const rows = db.query('SELECT version FROM schema_migrations ORDER BY version').all() as MigrationRecord[];
	return new Set(rows.map(r => r.version));
}

export function backupBeforeMigration(root: string, version: number): void {
	const dbPath = `${root}/worldweaver.db`;
	if (!existsSync(dbPath)) return;

	const backupDir = `${root}/migration-backups`;
	if (!existsSync(backupDir)) {
		mkdirSync(backupDir, { recursive: true, mode: 0o700 });
	}

	const backupPath = `${backupDir}/pre-migration-${version}.db`;
	copyFileSync(dbPath, backupPath);
}

export function runMigrations(db: Database, root: string): void {
	ensureMigrationsTable(db);
	const applied = getAppliedVersions(db);

	const migrations = getAvailableMigrations();
	migrations.sort((a, b) => a.version - b.version);

	for (const migration of migrations) {
		if (applied.has(migration.version)) continue;

		backupBeforeMigration(root, migration.version);

		const statements = migration.sql.split(';').map(s => s.trim()).filter(s => s.length > 0);

		try {
			db.run('BEGIN TRANSACTION');
			for (const stmt of statements) {
				db.run(stmt);
			}
			db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
				migration.version,
				new Date().toISOString()
			]);
			db.run('COMMIT');
		} catch (err) {
			db.run('ROLLBACK');
			throw new Error(
				`Migration ${migration.version} failed: ${err instanceof Error ? err.message : String(err)}`
			);
		}
	}
}

export function migrateTestDatabase(db: Database): void {
	ensureMigrationsTable(db);

	const migrations = getAvailableMigrations();
	migrations.sort((a, b) => a.version - b.version);

	for (const migration of migrations) {
		const statements = migration.sql.split(';').map(s => s.trim()).filter(s => s.length > 0);
		for (const stmt of statements) {
			db.run(stmt);
		}
		db.run('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
			migration.version,
			new Date().toISOString()
		]);
	}
}

interface MigrationFile {
	version: number;
	sql: string;
}

function getAvailableMigrations(): MigrationFile[] {
	const migrations: MigrationFile[] = [];

	try {
		if (!existsSync(MIGRATIONS_DIR)) return migrations;

		const files = readdirSync(MIGRATIONS_DIR).filter((f: string) => f.endsWith('.sql'));

		for (const file of files) {
			const match = file.match(/^(\d{4})_/);
			if (!match) continue;

			const version = parseInt(match[1], 10);
			const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf-8');
			migrations.push({ version, sql });
		}
	} catch {
		// Migrations directory may not exist yet
	}

	return migrations;
}
