export interface MutationLease {
	targetShardId: string;
	sessionId: string;
	ownerId: number;
	acquiredAt: string;
	expiresAt: string | null;
	releasedAt: string | null;
}

export interface MutationLockStore {
	acquire(targetShardId: string, sessionId: string, ownerId: number, expiresAt?: string | null): MutationLease;
	get(targetShardId: string): MutationLease | null;
	assertAvailable(targetShardId: string, sessionId?: string): void;
	release(targetShardId: string, sessionId: string): void;
}
