import type { Database } from 'bun:sqlite';
import type { OperationKind, OperationStatus, OperationRecord } from '$lib/server/core/operation';

export function createOperation(
	db: Database,
	id: string,
	kind: OperationKind,
	shardId: string | null,
	shardType: string | null,
	shardSlug: string | null
): void {
	const now = new Date().toISOString();
	db.run(
		`INSERT INTO operations (id, kind, shard_id, shard_type, shard_slug, status, stage, message, created_at)
     VALUES (?, ?, ?, ?, ?, 'queued', 'pending', '', ?)`,
		[id, kind, shardId, shardType, shardSlug, now]
	);
}

export function claimOperation(db: Database, id: string): boolean {
	const now = new Date().toISOString();
	const result = db.run(
		`UPDATE operations SET status = 'running', stage = 'started', started_at = ?
     WHERE id = ? AND status = 'queued'`,
		[now, id]
	);
	return result.changes > 0;
}

export function updateOperationStage(
	db: Database,
	id: string,
	stage: string,
	message: string
): void {
	db.run(
		'UPDATE operations SET stage = ?, message = ? WHERE id = ?',
		[stage, message, id]
	);
}

export function completeOperation(
	db: Database,
	id: string,
	status: 'succeeded' | 'failed',
	message: string,
	errorCode?: string
): void {
	const now = new Date().toISOString();
	db.run(
		`UPDATE operations SET status = ?, stage = 'completed', message = ?, finished_at = ?, error_code = ?
     WHERE id = ?`,
		[status, message, now, errorCode ?? null, id]
	);
}

export function interruptRunningOperations(db: Database): void {
	const now = new Date().toISOString();
	db.run(
		`UPDATE operations SET status = 'interrupted', stage = 'interrupted', message = 'Worldweaver restarted', finished_at = ?
     WHERE status = 'running'`,
		[now]
	);
}

export function getOperation(db: Database, id: string): OperationRecord | null {
	return db.query('SELECT * FROM operations WHERE id = ?').get(id) as OperationRecord | null;
}

export function getLatestOperation(db: Database, shardId: string): OperationRecord | null {
	return db
		.query(
			'SELECT * FROM operations WHERE shard_id = ? ORDER BY created_at DESC LIMIT 1'
		)
		.get(shardId) as OperationRecord | null;
}

export function hasRunningOperation(db: Database, shardId?: string): boolean {
	return Boolean(shardId === undefined
		? db.query("SELECT 1 FROM operations WHERE status IN ('queued', 'running') LIMIT 1").get()
		: db.query("SELECT 1 FROM operations WHERE shard_id = ? AND status IN ('queued', 'running') LIMIT 1").get(shardId));
}

export function hasPendingBackupOrRestore(db: Database, shardId: string): boolean {
	return Boolean(db.query("SELECT 1 FROM operations WHERE shard_id = ? AND kind IN ('BACKUP', 'RESTORE') AND status IN ('queued', 'running') LIMIT 1").get(shardId));
}

export function getOperations(db: Database, limit = 50): OperationRecord[] {
	return db
		.query('SELECT * FROM operations ORDER BY created_at DESC LIMIT ?')
		.all(limit) as OperationRecord[];
}
