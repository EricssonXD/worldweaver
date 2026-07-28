import type { Database } from 'bun:sqlite';

export interface OwnerRow {
	id: number;
	username: string;
	password_hash: string;
	created_at: string;
	password_changed_at: string;
}

export function ownerExists(db: Database): boolean {
	const row = db.query('SELECT 1 FROM owner LIMIT 1').get();
	return row !== null && row !== undefined;
}

export function getOwner(db: Database): OwnerRow | null {
	const row = db.query('SELECT * FROM owner WHERE id = 1').get() as OwnerRow | null;
	return row ?? null;
}

export function getOwnerByUsername(db: Database, username: string): OwnerRow | null {
	const row = db.query('SELECT * FROM owner WHERE username = ?').get(username) as OwnerRow | null;
	return row ?? null;
}

export function createOwner(
	db: Database,
	username: string,
	passwordHash: string
): void {
	const now = new Date().toISOString();
	db.run(
		'INSERT INTO owner (id, username, password_hash, created_at, password_changed_at) VALUES (1, ?, ?, ?, ?)',
		[username, passwordHash, now, now]
	);
}
