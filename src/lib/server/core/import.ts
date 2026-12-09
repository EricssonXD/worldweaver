import { WorldweaverError } from '$lib/server/core/errors';

export type ImportSessionId = string;
export type ImportSourceMode = 'same_host' | 'remote_cli' | 'browser_upload';
export type ImportStartChoice = 'start' | 'stopped';

export type ImportSessionState =
	| 'queued'
	| 'transferring'
	| 'paused'
	| 'verifying'
	| 'root_selection_required'
	| 'preflight_failed'
	| 'ready_to_create'
	| 'creating_target'
	| 'target_create_failed'
	| 'ready_to_attach'
	| 'applying'
	| 'rolling_back'
	| 'succeeded'
	| 'applied_unverified'
	| 'failed'
	| 'cancelled'
	| 'expired'
	| 'transfer_interrupted'
	| 'apply_interrupted'
	| 'rollback_interrupted'
	| 'manual_recovery_required';

export interface ImportSession {
	id: ImportSessionId;
	ownerId: number;
	/** The operator's acknowledgement that the source was stopped before capture. */
	sourceStopped?: boolean;
	actorId: string | null;
	targetShardId: string | null;
	sourceMode: ImportSourceMode;
	stagingPath: string;
	detectedInventory: Record<string, unknown> | null;
	/** Bounded, server-derived root candidates retained for interactive recovery. */
	rootDetection: Record<string, unknown> | null;
	/** The exact archive-relative layout selected for this verification generation. */
	selectedLayout: Record<string, unknown> | null;
	/** Safe, public verification failure details (never raw diagnostics). */
	verificationError: Record<string, unknown> | null;
	revision: number;
	expectedSize: number | null;
	expectedDigest: string | null;
	receivedOffset: number;
	expiry: string;
	expiresAt: string;
	verifyOperationId: string | null;
	createOperationId: string | null;
	applyOperationId: string | null;
	reviewedTargetValues: Record<string, unknown> | null;
	autoApplyAfterCreate: boolean;
	startChoice: ImportStartChoice | null;
	reservationId: string | null;
	recoveryMetadata: Record<string, unknown> | null;
	state: ImportSessionState;
	createdAt: string;
	updatedAt: string;
}

export interface CreateImportSessionInput {
	id: string;
	ownerId: number;
	actorId?: string | null;
	targetShardId?: string | null;
	sourceMode: ImportSourceMode;
	stagingPath: string;
	expectedSize?: number | null;
	expectedDigest?: string | null;
	expiresAt: string;
	reservationId?: string | null;
}

const transitions: Record<ImportSessionState, readonly ImportSessionState[]> = {
	queued: ['transferring', 'cancelled', 'expired', 'transfer_interrupted'],
	transferring: ['paused', 'verifying', 'cancelled', 'expired', 'transfer_interrupted'],
	paused: ['transferring', 'cancelled', 'expired', 'transfer_interrupted'],
	verifying: ['root_selection_required', 'preflight_failed', 'ready_to_create', 'cancelled', 'expired'],
	root_selection_required: ['verifying', 'cancelled', 'expired'],
	preflight_failed: ['transferring', 'cancelled', 'expired'],
	ready_to_create: ['creating_target', 'cancelled', 'expired'],
	creating_target: ['ready_to_attach', 'target_create_failed', 'cancelled'],
	target_create_failed: ['ready_to_create', 'creating_target', 'cancelled'],
	ready_to_attach: ['applying', 'cancelled'],
	applying: ['succeeded', 'applied_unverified', 'rolling_back', 'apply_interrupted', 'failed'],
	rolling_back: ['failed', 'rollback_interrupted', 'manual_recovery_required'],
	succeeded: [],
	applied_unverified: [],
	failed: [],
	cancelled: [],
	expired: [],
	transfer_interrupted: ['transferring', 'verifying', 'expired', 'cancelled', 'manual_recovery_required'],
	apply_interrupted: ['rolling_back', 'manual_recovery_required'],
	rollback_interrupted: ['manual_recovery_required'],
	manual_recovery_required: []
};

export function canTransitionImportSession(from: ImportSessionState, to: ImportSessionState): boolean {
	return transitions[from]?.includes(to) ?? false;
}

export function transitionImportSession(session: ImportSession, to: ImportSessionState): ImportSession {
	if (!canTransitionImportSession(session.state, to)) {
		throw new WorldweaverError('IMPORT_STATE_INVALID', `Cannot transition import from ${session.state} to ${to}`);
	}
	return { ...session, state: to, updatedAt: new Date().toISOString() };
}

export function assertImportSessionAccess(session: ImportSession, ownerId: number, targetShardId?: string | null): void {
	if (session.ownerId !== ownerId || (targetShardId !== undefined && session.targetShardId !== targetShardId)) {
		throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	}
}

export function isImportTerminal(state: ImportSessionState): boolean {
	return ['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired', 'manual_recovery_required'].includes(state);
}

export function importStateForOperation(kind: 'IMPORT_VERIFY' | 'IMPORT_APPLY'): ImportSessionState {
	return kind === 'IMPORT_VERIFY' ? 'verifying' : 'applying';
}
