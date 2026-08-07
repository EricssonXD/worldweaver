import type { Database } from 'bun:sqlite';
import type { MutationLease, MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';

function rowLease(row: Record<string, unknown> | null): MutationLease | null {
	if (!row) return null;
	return {
		targetShardId: row.target_shard_id as string,
		sessionId: row.session_id as string,
		ownerId: row.owner_id as number,
		acquiredAt: row.acquired_at as string,
		expiresAt: row.expires_at as string | null,
		releasedAt: row.released_at as string | null
	};
}

export function createMutationLockStore(db: Database): MutationLockStore {
	return {
		acquire(targetShardId, sessionId, ownerId, expiresAt = null) {
			const existing = rowLease(db.query('SELECT * FROM mutation_leases WHERE target_shard_id = ?').get(targetShardId) as Record<string, unknown> | null);
			if (existing && existing.sessionId === sessionId) return existing;
			if (existing && (!existing.expiresAt || existing.expiresAt > new Date().toISOString())) {
				throw new WorldweaverError('IMPORT_LEASE_CONFLICT', 'Shard is busy');
			}
			if (existing) db.run('DELETE FROM mutation_leases WHERE target_shard_id = ?', [targetShardId]);
			try {
				db.run(`INSERT INTO mutation_leases (target_shard_id, session_id, owner_id, acquired_at, expires_at)
					VALUES (?, ?, ?, ?, ?)`, [targetShardId, sessionId, ownerId, new Date().toISOString(), expiresAt]);
			} catch (err) {
				throw new WorldweaverError('IMPORT_LEASE_CONFLICT', 'Shard is busy', undefined, { cause: err as Error });
			}
			return rowLease(db.query('SELECT * FROM mutation_leases WHERE target_shard_id = ?').get(targetShardId) as Record<string, unknown>)!;
		},
		get(targetShardId) {
			return rowLease(db.query('SELECT * FROM mutation_leases WHERE target_shard_id = ?').get(targetShardId) as Record<string, unknown> | null);
		},
		assertAvailable(targetShardId, sessionId) {
			const lease = rowLease(db.query('SELECT * FROM mutation_leases WHERE target_shard_id = ?').get(targetShardId) as Record<string, unknown> | null);
			if (lease && lease.sessionId !== sessionId && (!lease.expiresAt || lease.expiresAt > new Date().toISOString())) {
				throw new WorldweaverError('SHARD_BUSY', 'Shard is busy');
			}
		},
		release(targetShardId, sessionId) {
			db.run('DELETE FROM mutation_leases WHERE target_shard_id = ? AND session_id = ?', [targetShardId, sessionId]);
		}
	};
}

export function acquireMutationLease(db: Database, targetShardId: string, sessionId: string, ownerId: number, expiresAt?: string | null): MutationLease {
	return createMutationLockStore(db).acquire(targetShardId, sessionId, ownerId, expiresAt);
}

export function mutationBlocked(db: Database, targetShardId: string, sessionId?: string): boolean {
	try { createMutationLockStore(db).assertAvailable(targetShardId, sessionId); return false; }
	catch (err) { if (err instanceof WorldweaverError && err.code === 'SHARD_BUSY') return true; throw err; }
}
