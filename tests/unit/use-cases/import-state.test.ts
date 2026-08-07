import { describe, it, expect } from 'bun:test';
import { transitionImportSession, canTransitionImportSession, type ImportSession } from '../../../src/lib/server/core/import';

const session: ImportSession = {
	id: 'imp-1', ownerId: 1, actorId: null, targetShardId: null, sourceMode: 'same_host',
	stagingPath: '/tmp/import', detectedInventory: null, expectedSize: null, expectedDigest: null,
	receivedOffset: 0, expiry: '2099-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', verifyOperationId: null,
	createOperationId: null, applyOperationId: null, reviewedTargetValues: null,
	autoApplyAfterCreate: false, startChoice: null, reservationId: null, recoveryMetadata: null,
	state: 'ready_to_create', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
};

describe('import session state', () => {
	it('allows unbound ready_to_create and rejects skipping target creation', () => {
		expect(canTransitionImportSession('ready_to_create', 'creating_target')).toBe(true);
		expect(canTransitionImportSession('ready_to_create', 'applying')).toBe(false);
		expect(transitionImportSession(session, 'creating_target').state).toBe('creating_target');
	});

	it('allows ready_to_attach before apply operation exists', () => {
		expect(canTransitionImportSession('creating_target', 'ready_to_attach')).toBe(true);
		expect(canTransitionImportSession('ready_to_attach', 'applying')).toBe(true);
	});
});
