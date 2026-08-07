import type { Database } from 'bun:sqlite';
import type { OperationKind, OperationRecord } from '$lib/server/core/operation';
import { WorldweaverError } from '$lib/server/core/errors';

/**
 * A handler function for one operation kind.
 * Receives the database and the claimed operation record.
 * Should call updateOperationStage, completeOperation, etc.
 * as it progresses.
 */
export type OperationHandler = (
	db: Database,
	operation: OperationRecord
) => Promise<void>;

/**
 * Options for creating the operation worker.
 */
export interface OperationWorkerOptions {
	db: Database;
	handlers: Map<OperationKind, OperationHandler>;
	/** Poll interval in ms (default: 1000) */
	pollIntervalMs?: number;
}

/**
 * The operation worker interface.
 */
export interface OperationWorker {
	start(): void;
	stop(): void;
	isRunning(): boolean;
}

/**
 * Create a single destructive-operation worker.
 *
 * Runs one in-process loop that polls for queued operations.
 * Claims one at a time transactionally and dispatches to
 * the registered handler for that operation kind.
 *
 * ponytail: single global worker loop; replace with per-shard queues
 * only when real concurrent usage requires it.
 */
export function createOperationWorker(options: OperationWorkerOptions): OperationWorker {
	const { db, handlers, pollIntervalMs = 1000 } = options;
	let running = false;
	let timerId: ReturnType<typeof setInterval> | null = null;

	function tick(): void {
		if (!running) return;

		// Check if there's already a running operation
		const active = db
			.query("SELECT 1 FROM operations WHERE status = 'running' LIMIT 1")
			.get();
		if (active) return;

		// Claim the next queued operation
		const queued = db
			.query("SELECT id, kind, shard_id AS shardId, shard_type AS shardType, shard_slug AS shardSlug, status, stage, message, details_json AS detailsJson, error_code AS errorCode, created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt FROM operations WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1")
			.get() as OperationRecord | null;

		if (!queued) return;

		// Try to claim it
		const now = new Date().toISOString();
		const result = db.run(
			`UPDATE operations SET status = 'running', stage = 'started', started_at = ?
       WHERE id = ? AND status = 'queued'`,
			[now, queued.id]
		);

		if (result.changes === 0) return; // Another worker or restart claimed it

		// Refresh to get the claimed record
		const claimed = db
			.query('SELECT id, kind, shard_id AS shardId, shard_type AS shardType, shard_slug AS shardSlug, status, stage, message, details_json AS detailsJson, error_code AS errorCode, created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt FROM operations WHERE id = ?')
			.get(queued.id) as OperationRecord | null;

		if (!claimed) return;

		// Dispatch to handler
		const handler = handlers.get(claimed.kind as OperationKind);
		if (!handler) {
			// No handler — mark as failed
			db.run(
				`UPDATE operations SET status = 'failed', stage = 'completed', message = ?, finished_at = ?, error_code = ?
         WHERE id = ?`,
				[`No handler registered for operation kind: ${claimed.kind}`, now, 'DRIVER_NOT_FOUND', claimed.id]
			);
			return;
		}

		// Execute handler (fire and forget — errors are caught inside)
		handler(db, claimed).catch((err) => {
			const failTime = new Date().toISOString();
			const importOperation = claimed.kind === 'IMPORT_VERIFY' || claimed.kind === 'IMPORT_APPLY';
			const code = err instanceof WorldweaverError ? err.code : 'INTERNAL_ERROR';
			const message = importOperation ? 'Import operation failed' : err instanceof WorldweaverError ? err.message : 'Operation failed';
			db.run(
				`UPDATE operations SET status = 'failed', stage = 'completed', message = ?, finished_at = ?, error_code = ?
         WHERE id = ?`,
				[message, failTime, code, claimed.id]
			);
		});
	}

	return {
		start() {
			if (running) return;
			running = true;
			timerId = setInterval(tick, pollIntervalMs);
			// Also run immediately
			tick();
		},

		stop() {
			running = false;
			if (timerId !== null) {
				clearInterval(timerId);
				timerId = null;
			}
		},

		isRunning() {
			return running;
		}
	};
}
