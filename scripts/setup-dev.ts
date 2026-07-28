import { hash } from '@node-rs/argon2';
import { mkdirSync } from 'node:fs';
import { Database } from 'bun:sqlite';

const ROOT = process.env.WORLDWEAVER_ROOT ?? '/tmp/worldweaver-dev';
const DB_PATH = `${ROOT}/worldweaver.db`;

mkdirSync(ROOT, { recursive: true, mode: 0o700 });

const db = new Database(DB_PATH);
db.run('PRAGMA journal_mode = WAL');
db.run('PRAGMA foreign_keys = ON');
db.run('PRAGMA busy_timeout = 5000');

// Run embedded migrations (mirrors src/lib/server/startup/init.ts)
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
		db.run('CREATE INDEX operations_status_created_idx ON operations(status, created_at)');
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
		db.run('INSERT INTO settings (id, tcp_port_start, tcp_port_end, udp_port_start, udp_port_end) VALUES (1, 25565, 26000, 25565, 26000)');
		db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)', [new Date().toISOString()]);
		db.run('COMMIT');
		console.log('Applied migration 0001 (initial schema)');
	} catch (err) {
		db.run('ROLLBACK');
		throw err;
	}
} else {
	console.log('Migration 0001 already applied');
}

// Create dev owner if none exists
const row = db.query('SELECT 1 FROM owner LIMIT 1').get();
if (row) {
	console.log('Owner already exists — skipping creation.');
} else {
	const passwordHash = await hash('admin', {
		// ponytail: hardcoded Argon2id (2) — const enum can't be imported with verbatimModuleSyntax
		algorithm: 2 as const,
		memoryCost: 65536,
		timeCost: 3,
	});
	const now = new Date().toISOString();
	db.run(
		'INSERT INTO owner (id, username, password_hash, created_at, password_changed_at) VALUES (1, ?, ?, ?, ?)',
		['admin', passwordHash, now, now]
	);
	console.log('Created owner account: admin / admin');
}

db.close();
console.log(`Database at ${DB_PATH}`);
