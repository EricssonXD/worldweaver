import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createOperationWorker } from '../../../src/lib/server/operations/worker';
import type { OperationKind } from '../../../src/lib/server/core/operation';

function createTestDb(): Database {
	const db = new Database(':memory:');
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
	return db;
}

describe('createOperationWorker', () => {
	let db: Database;

	beforeEach(() => {
		db = createTestDb();
	});

	afterEach(() => {
		db.close();
	});

	it('returns a worker with start and stop methods', () => {
		const worker = createOperationWorker({
			db,
			handlers: new Map()
		});
		expect(worker).toHaveProperty('start');
		expect(worker).toHaveProperty('stop');
		expect(typeof worker.start).toBe('function');
		expect(typeof worker.stop).toBe('function');
		worker.stop();
	});

	it('is not running initially', () => {
		const worker = createOperationWorker({ db, handlers: new Map() });
		expect(worker.isRunning()).toBe(false);
		worker.stop();
	});

	it('becomes running after start', () => {
		const worker = createOperationWorker({ db, handlers: new Map() });
		worker.start();
		try {
			expect(worker.isRunning()).toBe(true);
		} finally {
			worker.stop();
		}
	});

	it('becomes stopped after stop', () => {
		const worker = createOperationWorker({ db, handlers: new Map() });
		worker.start();
		worker.stop();
		expect(worker.isRunning()).toBe(false);
	});

	it('start is idempotent', () => {
		const worker = createOperationWorker({ db, handlers: new Map() });
		worker.start();
		worker.start(); // should not throw
		expect(worker.isRunning()).toBe(true);
		worker.stop();
	});

	it('stop is idempotent', () => {
		const worker = createOperationWorker({ db, handlers: new Map() });
		worker.stop();
		expect(worker.isRunning()).toBe(false);
	});

	it('claims and dispatches a queued operation', async () => {
		let handled: string | null = null;

		const handlers = new Map<OperationKind, (db: Database, op: any) => Promise<void>>();
		handlers.set('CREATE_SHARD' as OperationKind, async (_db, op) => {
			handled = op.id;
		});

		// Insert a queued operation
		db.run(
			`INSERT INTO operations (id, kind, shard_id, shard_type, shard_slug, status, stage, message, created_at)
       VALUES ('op-1', 'CREATE_SHARD', 's-1', 'minecraft', 'my-world', 'queued', 'pending', '', ?)`,
			[new Date().toISOString()]
		);

		const worker = createOperationWorker({ db, handlers, pollIntervalMs: 50 });
		worker.start();

		// Wait for the worker to process
		await new Promise<void>(resolve => {
			const check = setInterval(() => {
				if (handled) {
					clearInterval(check);
					worker.stop();
					resolve();
				}
			}, 20);
			// Safety timeout
			setTimeout(() => { clearInterval(check); worker.stop(); resolve(); }, 2000);
		});

		expect(handled).toBe('op-1');

		// Verify operation status changed
		const op = db.query('SELECT * FROM operations WHERE id = ?').get('op-1') as any;
		expect(op.status).toBe('running');
	});

	it('only runs one operation at a time', async () => {
		const handled: string[] = [];

		const handlers = new Map<OperationKind, (db: Database, op: any) => Promise<void>>();
		handlers.set('CREATE_SHARD' as OperationKind, async (_db, op) => {
			// Simulate slow operation
			await new Promise(r => setTimeout(r, 200));
			handled.push(op.id);
		});

		// Insert two queued operations
		const now = new Date().toISOString();
		db.run(
			`INSERT INTO operations (id, kind, shard_id, status, stage, message, created_at)
       VALUES ('slow-1', 'CREATE_SHARD', 's-1', 'queued', 'pending', '', ?)`, [now]);
		db.run(
			`INSERT INTO operations (id, kind, shard_id, status, stage, message, created_at)
       VALUES ('slow-2', 'CREATE_SHARD', 's-2', 'queued', 'pending', '', ?)`, [now]);

		const worker = createOperationWorker({ db, handlers, pollIntervalMs: 50 });
		worker.start();

		// Wait for at most 1 second
		await new Promise<void>(resolve => {
			setTimeout(() => { worker.stop(); resolve(); }, 600);
		});

		// Only one should have been claimed (second is queued or running)
		const ops = db.query('SELECT * FROM operations ORDER BY created_at ASC').all() as any[];
		const runningCount = ops.filter((o: any) => o.status === 'running').length;
		expect(runningCount).toBeLessThanOrEqual(1);
		worker.stop();
	});

	it('marks operation as failed when no handler is registered', async () => {
		const now = new Date().toISOString();
		db.run(
			`INSERT INTO operations (id, kind, shard_id, status, stage, message, created_at)
       VALUES ('no-handler', 'CREATE_SHARD', 's-1', 'queued', 'pending', '', ?)`, [now]);

		const worker = createOperationWorker({ db, handlers: new Map(), pollIntervalMs: 50 });
		worker.start();

		await new Promise<void>(resolve => {
			const check = setInterval(() => {
				const op = db.query('SELECT * FROM operations WHERE id = ?').get('no-handler') as any;
				if (op && op.status !== 'queued') {
					clearInterval(check);
					worker.stop();
					resolve();
				}
			}, 20);
			setTimeout(() => { clearInterval(check); worker.stop(); resolve(); }, 2000);
		});

		const op = db.query('SELECT * FROM operations WHERE id = ?').get('no-handler') as any;
		expect(op.status).toBe('failed');
		expect(op.error_code).toBe('DRIVER_NOT_FOUND');
	});
});
