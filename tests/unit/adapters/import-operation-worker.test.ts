import { describe, it, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createOperation, completeOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { createOperationWorker } from '../../../src/lib/server/operations/worker';
import type { OperationKind } from '../../../src/lib/server/core/operation';

function db(): Database {
	const database = new Database(':memory:');
	database.run(`CREATE TABLE operations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, shard_id TEXT, shard_type TEXT, shard_slug TEXT,
		status TEXT NOT NULL, stage TEXT NOT NULL, message TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}', error_code TEXT,
		created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT)`);
	return database;
}

describe('import operation worker dispatch', () => {
	it('dispatches IMPORT_VERIFY and IMPORT_APPLY as regular bounded operations', async () => {
		const database = db();
		const handled: string[] = [];
		createOperation(database, 'verify-1', 'IMPORT_VERIFY', null, null, null);
		createOperation(database, 'apply-1', 'IMPORT_APPLY', 'shard-1', 'minecraft', 'world');
		const handlers = new Map<OperationKind, any>([
			['IMPORT_VERIFY', async (db: Database, op: { id: string }) => { handled.push('verify'); completeOperation(db, op.id, 'succeeded', 'verified'); }],
			['IMPORT_APPLY', async (db: Database, op: { id: string }) => { handled.push('apply'); completeOperation(db, op.id, 'succeeded', 'applied'); }]
		]);
		const worker = createOperationWorker({ db: database, handlers, pollIntervalMs: 10 });
		worker.start();
		await new Promise((resolve) => setTimeout(resolve, 100));
		worker.stop();
		expect(handled).toEqual(['verify', 'apply']);
		database.close();
	});
});
