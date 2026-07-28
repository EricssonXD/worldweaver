import type { Database } from 'bun:sqlite';

export interface SessionRow {
	id_hash: string;
	owner_id: number;
	created_at: string;
	expires_at: string;
	last_seen_at: string;
}

export function createSession(
	db: Database,
	idHash: string,
	ownerId: number,
	expiresAt: string
): void {
	const now = new Date().toISOString();
	db.run(
		'INSERT INTO sessions (id_hash, owner_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
		[idHash, ownerId, now, expiresAt, now]
	);
}

export function getSession(db: Database, idHash: string): SessionRow | null {
	const row = db.query('SELECT * FROM sessions WHERE id_hash = ?').get(idHash) as SessionRow | null;
	return row ?? null;
}

export function deleteSession(db: Database, idHash: string): void {
	db.run('DELETE FROM sessions WHERE id_hash = ?', [idHash]);
}

export function touchSession(db: Database, idHash: string): void {
	const now = new Date().toISOString();
	db.run('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?', [now, idHash]);
}

export function deleteExpiredSessions(db: Database): void {
	const now = new Date().toISOString();
	db.run('DELETE FROM sessions WHERE expires_at < ?', [now]);
}

export function deleteAllSessions(db: Database, ownerId: number): void {
	db.run('DELETE FROM sessions WHERE owner_id = ?', [ownerId]);
}
