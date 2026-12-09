import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';

const activeShardActions = new Set<string>();

export async function withShardAction<T>(shardId: string, run: () => Promise<T>): Promise<T> {
	if (activeShardActions.has(shardId)) throw new WorldweaverError('SHARD_BUSY', 'Another shard action is in progress');
	activeShardActions.add(shardId);
	try { return await run(); }
	finally { activeShardActions.delete(shardId); }
}

export function acquireShardMutation(options: {
	locks: MutationLockStore;
	shardId: string;
	sessionId: string;
	ownerId: number;
	expiresAt?: string | null;
}) {
	return options.locks.acquire(options.shardId, options.sessionId, options.ownerId, options.expiresAt);
}

export function assertShardMutationAllowed(locks: MutationLockStore, shardId: string, sessionId?: string): void {
	locks.assertAvailable(shardId, sessionId);
}

export function releaseShardMutation(locks: MutationLockStore, shardId: string, sessionId: string): void {
	locks.release(shardId, sessionId);
}

/** Import apply may proceed only while its persisted lease still names this session and owner. */
export function assertImportMutationLease(locks: MutationLockStore, shardId: string, sessionId: string, ownerId: number): void {
	const lease = locks.get(shardId);
	if (!lease || lease.sessionId !== sessionId || lease.ownerId !== ownerId) {
		throw new WorldweaverError('SHARD_BUSY', 'Shard is busy');
	}
}
