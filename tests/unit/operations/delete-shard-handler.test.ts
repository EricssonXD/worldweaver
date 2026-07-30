import { describe, it, expect } from 'bun:test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * Query helper that aliases snake_case columns to camelCase
 * so the result matches OperationRecord.
 */
function getOperation(db: any, id: string): any {
	return db.query(
		`SELECT id, kind, shard_id AS shardId, shard_type AS shardType, shard_slug AS shardSlug,
		        status, stage, message, details_json AS detailsJson, error_code AS errorCode,
		        created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt
		 FROM operations WHERE id = ?`
	).get(id);
}

function setupTestDb(db: any) {
	db.run(`CREATE TABLE operations (
		id TEXT PRIMARY KEY,
		kind TEXT NOT NULL,
		shard_id TEXT,
		shard_type TEXT,
		shard_slug TEXT,
		status TEXT NOT NULL,
		stage TEXT NOT NULL,
		message TEXT NOT NULL,
		details_json TEXT NOT NULL DEFAULT '{}',
		error_code TEXT,
		created_at TEXT NOT NULL,
		started_at TEXT,
		finished_at TEXT
	)`);

	db.run(`CREATE TABLE audit_log (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		action TEXT NOT NULL,
		target TEXT,
		details_json TEXT NOT NULL DEFAULT '{}',
		ip_address TEXT,
		created_at TEXT NOT NULL
	)`);
}

function insertOperation(
	db: any, id: string, shardId: string | null,
	shardType: string | null, shardSlug: string | null
) {
	const now = new Date().toISOString();
	db.run(
		`INSERT INTO operations (id, kind, shard_id, shard_type, shard_slug, status, stage, message, created_at)
     VALUES (?, 'DELETE_SHARD', ?, ?, ?, 'running', 'started', '', ?)`,
		[id, shardId, shardType, shardSlug, now]
	);
}

describe('deleteShardHandler', () => {
	it('rejects operation with missing slug', async () => {
		const root = mkdtempSync(join(tmpdir(), 'ww-test-del-'));
		const { createDeleteShardHandler } = await import('$lib/server/operations/handlers/delete-shard');
		const { createTestDatabase } = await import('$lib/server/adapters/persistence/database');
		const dbPath = join(root, 'test.db');
		const db = createTestDatabase(dbPath);
		setupTestDb(db);

		insertOperation(db, 'test-op-1', 'some-id', 'minecraft', null);

		const fakeRuntime = {
			execute: async () => { throw new Error('should not be called'); },
			inspect: async () => null,
			down: async () => {},
		};

		const handler = createDeleteShardHandler(root, fakeRuntime as any);
		const op = getOperation(db, 'test-op-1');
		await handler(db, op);

		const result = getOperation(db, 'test-op-1');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('Missing shard metadata');
	});

	it('fails when manifest is not found', async () => {
		const root = mkdtempSync(join(tmpdir(), 'ww-test-del-'));
		const { createDeleteShardHandler } = await import('$lib/server/operations/handlers/delete-shard');
		const { createTestDatabase } = await import('$lib/server/adapters/persistence/database');
		const dbPath = join(root, 'test.db');
		const db = createTestDatabase(dbPath);
		setupTestDb(db);

		mkdirSync(join(root, 'shards', 'minecraft', 'test-shard'), { recursive: true });
		insertOperation(db, 'test-op-2', 'test-id', 'minecraft', 'test-shard');

		const fakeRuntime = {
			execute: async () => { throw new Error('should not be called'); },
			inspect: async () => null,
			down: async () => {},
		};

		const handler = createDeleteShardHandler(root, fakeRuntime as any);
		const op = getOperation(db, 'test-op-2');
		await handler(db, op);

		const result = getOperation(db, 'test-op-2');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('not found');
	});
});
