import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { createDeleteShardHandler } from '../../../src/lib/server/operations/handlers/delete-shard';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import { createImportSession } from '../../../src/lib/server/adapters/persistence/import-store';
import { createMutationLockStore } from '../../../src/lib/server/adapters/persistence/mutation-lock-store';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { acquireShardMutation, assertShardMutationAllowed, releaseShardMutation } from '../../../src/lib/server/use-cases/shards/mutation-lock';

let db: Database;
beforeEach(() => {
	db = new Database(':memory:');
	applyTestMigrations(db);
	createOwner(db, 'admin', 'hash');
	for (const id of ['imp-1', 'imp-2']) createImportSession(db, { id, ownerId: 1, sourceMode: 'same_host', stagingPath: `/tmp/${id}`, expiresAt: '2099-01-01T00:00:00.000Z' });
});
afterEach(() => db.close());

describe('shard mutation lock', () => {
	it('blocks another mutation and permits the owning session', () => {
		const locks = createMutationLockStore(db);
		acquireShardMutation({ locks, shardId: 'shard-1', sessionId: 'imp-1', ownerId: 1 });
		assertShardMutationAllowed(locks, 'shard-1', 'imp-1');
		expect(() => assertShardMutationAllowed(locks, 'shard-1', 'other')).toThrow();
		releaseShardMutation(locks, 'shard-1', 'imp-1');
		assertShardMutationAllowed(locks, 'shard-1');
	});

	it('reacquiring the same lease is idempotent', () => {
		const locks = createMutationLockStore(db);
		const first = locks.acquire('shard-1', 'imp-1', 1);
		const second = locks.acquire('shard-1', 'imp-1', 1);
		expect(second.acquiredAt).toBe(first.acquiredAt);
	});

	it('replaces an expired lease', () => {
		db.run(`INSERT INTO mutation_leases (target_shard_id, session_id, owner_id, acquired_at, expires_at)
			VALUES ('shard-1', 'imp-1', 1, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')`);
		const lease = createMutationLockStore(db).acquire('shard-1', 'imp-2', 1);
		expect(lease.sessionId).toBe('imp-2');
	});

	it('blocks a queued handler before it can mutate the target', async () => {
		const root = `/tmp/worldweaver-lock-handler-${process.pid}`;
		const shardRoot = join(root, 'shards', 'minecraft', 'locked');
		mkdirSync(shardRoot, { recursive: true });
		writeFileSync(join(shardRoot, 'shard.json'), JSON.stringify({ id: 'shard-1', slug: 'locked', driver: 'minecraft.paper', runtime: { containerName: 'locked', projectName: 'locked', ports: [], resources: {} }, game: {} }));
		const locks = createMutationLockStore(db);
		locks.acquire('shard-1', 'imp-1', 1);
		createOperation(db, 'op-locked', 'DELETE_SHARD', 'shard-1', 'minecraft', 'locked');
		const handler = createDeleteShardHandler(root, {} as never, locks);
		await handler(db, { id: 'op-locked', kind: 'DELETE_SHARD', shardId: 'shard-1', shardType: 'minecraft', shardSlug: 'locked' } as never);
		const operation = db.query('SELECT status, error_code FROM operations WHERE id = ?').get('op-locked') as { status: string; error_code: string };
		expect(operation).toEqual({ status: 'failed', error_code: 'SHARD_BUSY' });
		rmSync(root, { recursive: true, force: true });
	});

	it('can release a lock during caller error cleanup', () => {
		const locks = createMutationLockStore(db);
		try {
			locks.acquire('shard-1', 'imp-1', 1);
			throw new Error('simulated mutation failure');
		} catch {
			// The caller's error path still releases its lease.
		} finally {
			locks.release('shard-1', 'imp-1');
		}
		expect(locks.get('shard-1')).toBeNull();
	});
});
