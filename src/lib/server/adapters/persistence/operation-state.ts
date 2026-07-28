import type { OperationStatus } from '$lib/server/core/operation';
import { WorldweaverError } from '$lib/server/core/errors';

/**
 * Map of allowed state transitions.
 * Keys are the current status, values are the set of allowed next statuses.
 */
const _transitions: Array<[OperationStatus, Set<OperationStatus>]> = [
	['queued', new Set<OperationStatus>(['running'])],
	['running', new Set<OperationStatus>(['succeeded', 'failed', 'interrupted'])],
	['succeeded', new Set<OperationStatus>()],
	['failed', new Set<OperationStatus>()],
	['interrupted', new Set<OperationStatus>()],
];

export const ALLOWED_TRANSITIONS: Map<OperationStatus, Set<OperationStatus>> = new Map(_transitions);

/**
 * Statuses that are still in progress (not yet finished).
 */
export function isActive(status: OperationStatus): boolean {
	return status === 'queued' || status === 'running';
}

/**
 * Statuses that are finished and cannot transition.
 */
export function isTerminal(status: OperationStatus): boolean {
	return status === 'succeeded' || status === 'failed' || status === 'interrupted';
}

/**
 * Assert that a transition from `current` to `next` is legal.
 * Throws `SHARD_STATE_CONFLICT` if not.
 */
export function assertValidTransition(current: OperationStatus, next: OperationStatus): void {
	const allowed = ALLOWED_TRANSITIONS.get(current);
	if (!allowed) {
		throw new WorldweaverError(
			'SHARD_STATE_CONFLICT',
			`Unknown operation status: "${current}"`
		);
	}

	if (!allowed.has(next)) {
		throw new WorldweaverError(
			'SHARD_STATE_CONFLICT',
			`Cannot transition operation from "${current}" to "${next}"`
		);
	}
}
