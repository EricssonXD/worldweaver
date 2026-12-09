import type { Database } from 'bun:sqlite';
import type {
	CreateImportSessionInput,
	ImportSession,
	ImportSessionState,
	ImportSourceMode,
	ImportStartChoice
} from '$lib/server/core/import';
import { canTransitionImportSession } from '$lib/server/core/import';
import { WorldweaverError } from '$lib/server/core/errors';
import { createOperation } from './operation-store';
import { rmSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';

type ImportRow = Record<string, unknown> & {
	id: string; owner_id: number; actor_id: string | null; target_shard_id: string | null;
	source_mode: ImportSourceMode; staging_path: string; detected_inventory_json: string | null;
	expected_size: number | null; expected_digest: string | null; received_offset: number;
	expires_at: string; verify_operation_id: string | null; create_operation_id: string | null;
	apply_operation_id: string | null; reviewed_target_json: string | null;
	auto_apply_after_create: number; start_choice: ImportStartChoice | null; reservation_id: string | null;
	recovery_metadata_json: string | null; root_detection_json: string | null; selected_layout_json: string | null;
	verification_error_json: string | null; revision: number; state: ImportSessionState; created_at: string; updated_at: string;
};

function json(value: string | null): Record<string, unknown> | null {
	if (!value) return null;
	try { return JSON.parse(value) as Record<string, unknown>; } catch { return null; }
}

function toSession(row: ImportRow | null): ImportSession | null {
	if (!row) return null;
	const metadata = json(row.recovery_metadata_json);
	return {
		id: row.id, ownerId: row.owner_id, sourceStopped: metadata?.sourceStopped === true, actorId: row.actor_id, targetShardId: row.target_shard_id,
		sourceMode: row.source_mode, stagingPath: row.staging_path, detectedInventory: json(row.detected_inventory_json),
		rootDetection: json(row.root_detection_json), selectedLayout: json(row.selected_layout_json),
		verificationError: json(row.verification_error_json), revision: Number.isSafeInteger(row.revision) ? row.revision : 0,
		expectedSize: row.expected_size, expectedDigest: row.expected_digest, receivedOffset: row.received_offset,
		expiry: row.expires_at, expiresAt: row.expires_at, verifyOperationId: row.verify_operation_id, createOperationId: row.create_operation_id, applyOperationId: row.apply_operation_id,
		reviewedTargetValues: json(row.reviewed_target_json), autoApplyAfterCreate: row.auto_apply_after_create === 1,
		startChoice: row.start_choice, reservationId: row.reservation_id, recoveryMetadata: json(row.recovery_metadata_json),
		state: row.state, createdAt: row.created_at, updatedAt: row.updated_at
	};
}

export function createImportSession(db: Database, input: CreateImportSessionInput): ImportSession {
	const now = new Date().toISOString();
	db.run(`INSERT INTO import_sessions
		(id, owner_id, actor_id, target_shard_id, source_mode, staging_path, expected_size, expected_digest,
		 expires_at, reservation_id, state, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
		[input.id, input.ownerId, input.actorId ?? null, input.targetShardId ?? null, input.sourceMode,
		 input.stagingPath, input.expectedSize ?? null, input.expectedDigest ?? null, input.expiresAt,
		 input.reservationId ?? null, now, now]);
	return getImportSession(db, input.id)!;
}

export function getImportSessionByVerifyOperation(db: Database, operationId: string): ImportSession | null {
	return toSession(db.query('SELECT * FROM import_sessions WHERE verify_operation_id = ?').get(operationId) as ImportRow | null);
}

export function getImportSessionByCreateOperation(db: Database, operationId: string): ImportSession | null {
	return toSession(db.query('SELECT * FROM import_sessions WHERE create_operation_id = ?').get(operationId) as ImportRow | null);
}

export function getImportSessionByApplyOperation(db: Database, operationId: string): ImportSession | null {
	return toSession(db.query('SELECT * FROM import_sessions WHERE apply_operation_id = ?').get(operationId) as ImportRow | null);
}

export function listImportSessions(db: Database, ownerId: number, limit = 100): ImportSession[] {
	return (db.query('SELECT * FROM import_sessions WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ?').all(ownerId, limit) as ImportRow[]).map((row) => toSession(row)!);
}

export function getImportSession(db: Database, id: string, ownerId?: number, targetShardId?: string | null): ImportSession | null {
	let sql = 'SELECT * FROM import_sessions WHERE id = ?';
	const params: unknown[] = [id];
	if (ownerId !== undefined) { sql += ' AND owner_id = ?'; params.push(ownerId); }
	if (targetShardId !== undefined) { sql += ' AND target_shard_id IS ?'; params.push(targetShardId); }
	return toSession(db.query(sql).get(...(params as never[])) as ImportRow | null);
}

export function transitionImportSessionInStore(db: Database, id: string, to: ImportSessionState): ImportSession {
	const current = getImportSession(db, id);
	if (!current) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	if (!canTransitionImportSession(current.state, to)) {
		throw new WorldweaverError('IMPORT_STATE_INVALID', `Cannot transition import from ${current.state} to ${to}`);
	}
	const now = new Date().toISOString();
	const result = db.run('UPDATE import_sessions SET state = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = ? AND revision = ?', [to, now, id, current.state, current.revision]);
	if (result.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import changed while the transition was being applied');
	return getImportSession(db, id)!;
}

export function updateImportSessionReview(
	db: Database, id: string, targetValues: Record<string, unknown>, autoApplyAfterCreate: boolean,
	startChoice: ImportStartChoice
): ImportSession {
	const now = new Date().toISOString();
	const result = db.run(`UPDATE import_sessions SET reviewed_target_json = ?, auto_apply_after_create = ?, start_choice = ?,
		state = 'creating_target', revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'ready_to_create' AND expires_at > ?`,
		[JSON.stringify(targetValues), autoApplyAfterCreate ? 1 : 0, startChoice, now, id, now]);
	if (result.changes === 0) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not ready to create');
	return getImportSession(db, id)!;
}

export function getImportChunk(db: Database, sessionId: string, offset: number): { offset: number; length: number; digest: string | null } | null {
	const row = db.query('SELECT offset, length, digest FROM import_chunks WHERE session_id = ? AND offset = ?').get(sessionId, offset) as { offset: number; length: number; digest: string | null } | null;
	return row;
}

export function updateImportOffset(db: Database, id: string, expectedOffset: number, nextOffset: number, chunkDigest?: string): ImportSession {
	if (!Number.isSafeInteger(expectedOffset) || !Number.isSafeInteger(nextOffset) || nextOffset <= expectedOffset) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Invalid import offset');
	}
	const now = new Date().toISOString();
	db.run('BEGIN TRANSACTION');
	try {
		const row = getImportSession(db, id);
		if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
		if (!['queued', 'transferring', 'paused', 'transfer_interrupted'].includes(row.state)) {
			throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import is not accepting transfer data');
		}
		if (row.receivedOffset !== expectedOffset) throw new WorldweaverError('VALIDATION_FAILED', 'Import offset does not match');
		if (row.expectedSize !== null && nextOffset > row.expectedSize) throw new WorldweaverError('VALIDATION_FAILED', 'Import exceeds the declared size');
		db.run('INSERT INTO import_chunks (session_id, offset, length, digest, created_at) VALUES (?, ?, ?, ?, ?)',
			[id, expectedOffset, nextOffset - expectedOffset, chunkDigest ?? null, now]);
		const updated = db.run("UPDATE import_sessions SET received_offset = ?, state = 'transferring', updated_at = ? WHERE id = ? AND received_offset = ? AND state IN ('queued', 'transferring', 'paused', 'transfer_interrupted')", [nextOffset, now, id, expectedOffset]);
		if (updated.changes !== 1) throw new WorldweaverError('VALIDATION_FAILED', 'Import offset changed while the chunk was being written');
		db.run('COMMIT');
	} catch (err) { db.run('ROLLBACK'); throw err; }
	return getImportSession(db, id)!;
}

/** Atomically marks a complete transfer verifying and creates its bounded worker operation. */
export function finalizeImportSession(db: Database, id: string, verifyOperationId: string, digest?: string): ImportSession {
	const now = new Date().toISOString();
	db.run('BEGIN TRANSACTION');
	try {
		const row = getImportSession(db, id);
		if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
		if (row.state === 'verifying') { db.run('COMMIT'); return row; }
		// transfer_interrupted: a restart after the last chunk; the caller re-verified the staged file.
		if (!['transferring', 'paused', 'transfer_interrupted'].includes(row.state)) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import cannot be finalized');
		if (row.expectedSize === null || row.receivedOffset !== row.expectedSize) throw new WorldweaverError('VALIDATION_FAILED', 'Import size is incomplete');
		const updated = db.run("UPDATE import_sessions SET expected_digest = COALESCE(?, expected_digest), received_offset = expected_size, state = 'verifying', verify_operation_id = ?, detected_inventory_json = NULL, root_detection_json = NULL, selected_layout_json = NULL, verification_error_json = NULL, revision = revision + 1, updated_at = ? WHERE id = ? AND state IN ('transferring', 'paused', 'transfer_interrupted') AND received_offset = expected_size", [digest ?? null, verifyOperationId, now, id]);
		if (updated.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import changed while it was being finalized');
		createOperation(db, verifyOperationId, 'IMPORT_VERIFY', null, null, null);
		db.run('COMMIT');
	} catch (err) { db.run('ROLLBACK'); throw err; }
	return getImportSession(db, id)!;
}

/** Idempotent CREATE_SHARD -> IMPORT_APPLY handoff. */
export function linkImportCreateOperation(db: Database, id: string, createOperationId: string): ImportSession {
	const row = getImportSession(db, id);
	if (!row || row.state !== 'creating_target') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not creating a target');
	if (row.createOperationId) {
		if (row.createOperationId !== createOperationId) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import already has a different create operation');
		return row;
	}
	const now = new Date().toISOString();
	db.run('UPDATE import_sessions SET create_operation_id = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = \'creating_target\' AND create_operation_id IS NULL', [createOperationId, now, id]);
	return getImportSession(db, id)!;
}

export function markImportTargetCreateFailed(db: Database, id: string): ImportSession {
	return transitionImportSessionInStore(db, id, 'target_create_failed');
}

export function markImportReadinessFailed(db: Database, id: string): ImportSession {
	const row = getImportSession(db, id);
	if (!row || row.state !== 'applying') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import is not being applied');
	const now = new Date().toISOString();
	const recoveryMetadata = { ...(row.recoveryMetadata ?? {}), readinessFailed: true };
	const result = db.run('UPDATE import_sessions SET recovery_metadata_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = ? AND revision = ?', [JSON.stringify(recoveryMetadata), now, id, row.state, row.revision]);
	if (result.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import changed while readiness was being recorded');
	return getImportSession(db, id)!;
}

export function markImportTargetReadyToAttach(db: Database, id: string, createOperationId: string): ImportSession {
	const row = getImportSession(db, id);
	if (!row || row.createOperationId !== createOperationId) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	return transitionImportSessionInStore(db, id, 'ready_to_attach');
}

/** Atomically bind a successful CREATE_SHARD to one apply operation and lease. */
export function continueImportAfterCreate(
	db: Database,
	createOperationId: string,
	targetShardId: string,
	shardType: string,
	shardSlug: string
): ImportSession | null {
	const row = getImportSessionByCreateOperation(db, createOperationId);
	if (!row || row.state !== 'creating_target' || !row.autoApplyAfterCreate) return null;
	if (row.targetShardId && row.targetShardId !== targetShardId) throw new WorldweaverError('IMPORT_LEASE_CONFLICT', 'Import target conflict');
	const applyOperationId = row.applyOperationId ?? crypto.randomUUID();
	const now = new Date().toISOString();
	db.run('BEGIN TRANSACTION');
	try {
		const current = getImportSessionByCreateOperation(db, createOperationId);
		if (!current || current.state !== 'creating_target' || !current.autoApplyAfterCreate) {
			db.run('COMMIT');
			return current;
		}
		const lease = db.query('SELECT session_id FROM mutation_leases WHERE target_shard_id = ?').get(targetShardId) as { session_id: string } | null;
		if (lease && lease.session_id !== current.id) throw new WorldweaverError('IMPORT_LEASE_CONFLICT', 'Import target is busy');
		if (!lease) db.run('INSERT INTO mutation_leases (target_shard_id, session_id, owner_id, acquired_at) VALUES (?, ?, ?, ?)', [targetShardId, current.id, current.ownerId, now]);
		db.run(`UPDATE import_sessions SET target_shard_id = ?, apply_operation_id = ?, state = 'applying', revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'creating_target'`, [targetShardId, applyOperationId, now, current.id]);
		if (!current.applyOperationId) createOperation(db, applyOperationId, 'IMPORT_APPLY', targetShardId, shardType, shardSlug);
		db.run('COMMIT');
	} catch (error) {
		try { db.run('ROLLBACK'); } catch { /* transaction may already be closed */ }
		throw error;
	}
	return getImportSession(db, row.id)!;
}

export function attachImportSession(
	db: Database, id: string, ownerId: number, targetShardId: string, applyOperationId: string,
	shardType = 'minecraft', shardSlug: string | null = null
): ImportSession {
	const now = new Date().toISOString();
	db.run('BEGIN TRANSACTION');
	try {
		const row = getImportSession(db, id, ownerId);
		if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
		if (row.targetShardId === targetShardId && row.applyOperationId === applyOperationId && row.state === 'applying') {
			db.run('COMMIT'); return row;
		}
		if (row.state !== 'ready_to_attach') {
			throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not ready to attach');
		}
		if (row.targetShardId && row.targetShardId !== targetShardId) throw new WorldweaverError('IMPORT_LEASE_CONFLICT', 'Import target conflict');
		const lease = db.query('SELECT session_id FROM mutation_leases WHERE target_shard_id = ?').get(targetShardId) as { session_id: string } | null;
		if (lease && lease.session_id !== id) throw new WorldweaverError('IMPORT_LEASE_CONFLICT', 'Import target is busy');
		if (!lease) {
			db.run(`INSERT INTO mutation_leases (target_shard_id, session_id, owner_id, acquired_at) VALUES (?, ?, ?, ?)`, [targetShardId, id, ownerId, now]);
		}
		db.run(`UPDATE import_sessions SET target_shard_id = ?, apply_operation_id = ?, state = 'applying', revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'ready_to_attach'`, [targetShardId, applyOperationId, now, id]);
		createOperation(db, applyOperationId, 'IMPORT_APPLY', targetShardId, shardType, shardSlug);
		db.run('COMMIT');
	} catch (err) { db.run('ROLLBACK'); throw err; }
	return getImportSession(db, id)!;
}

export interface ImportVerificationFence {
	revision: number;
	digest: string | null;
	verifyOperationId: string | null;
}

function fenceWhere(fence?: ImportVerificationFence): { sql: string; values: unknown[] } {
	const values: unknown[] = [new Date().toISOString()];
	if (!fence) return { sql: ' AND expires_at > ?', values };
	return { sql: ' AND expires_at > ? AND revision = ? AND expected_digest IS ? AND verify_operation_id IS ?', values: [...values, fence.revision, fence.digest, fence.verifyOperationId] };
}

function candidateId(digest: string | null, candidate: Record<string, unknown>): string {
	return createHash('sha256').update(`${digest ?? ''}\\0${JSON.stringify(candidate)}`).digest('hex').slice(0, 32);
}

/** Persist bounded discovery evidence, fencing the verification generation. */
export function setImportDetection(
	db: Database, id: string, detection: Record<string, unknown>, selectedLayout: Record<string, unknown> | null,
	fence?: ImportVerificationFence
): ImportSession {
	const row = getImportSession(db, id);
	if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	const bounded = { ...detection };
	if (Array.isArray(bounded.candidates)) {
		bounded.candidates = bounded.candidates.map((candidate) => ({ ...(candidate as Record<string, unknown>), id: (candidate as Record<string, unknown>).id ?? candidateId(row.expectedDigest, candidate as Record<string, unknown>) }));
	}
	const selectedId = selectedLayout ? String(bounded.selectedId ?? candidateId(row.expectedDigest, selectedLayout)) : null;
	if (selectedLayout) bounded.selectedId = selectedId;
	const where = fenceWhere(fence);
	const now = new Date().toISOString();
	const nextState = selectedLayout ? 'verifying' : 'root_selection_required';
	const result = db.run(`UPDATE import_sessions SET root_detection_json = ?, selected_layout_json = ?, state = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'verifying'${where.sql}`,
		[JSON.stringify(bounded), selectedLayout ? JSON.stringify({ ...selectedLayout, candidateId: selectedId, digest: row.expectedDigest }) : null, nextState, now, id, ...where.values] as never);
	if (result.changes !== 1) {
		const current = getImportSession(db, id);
		if (current && current.rootDetection && JSON.stringify(current.rootDetection) === JSON.stringify(bounded)) return current;
		throw new WorldweaverError('IMPORT_STATE_INVALID', 'Verification generation is stale');
	}
	return getImportSession(db, id)!;
}

/** Publish inventory only for the exact verification generation that produced it. */
export function setImportInventory(db: Database, id: string, inventory: Record<string, unknown>, fence?: ImportVerificationFence): ImportSession {
	const row = getImportSession(db, id);
	if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	if (row.state === 'ready_to_create') return row;
	if (row.state !== 'verifying') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import is not being verified');
	const where = fenceWhere(fence);
	const now = new Date().toISOString();
	const result = db.run(`UPDATE import_sessions SET detected_inventory_json = ?, state = 'ready_to_create', verification_error_json = NULL, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'verifying'${where.sql}`,
		[JSON.stringify(inventory), now, id, ...where.values] as never);
	if (result.changes !== 1) return getImportSession(db, id)!;
	return getImportSession(db, id)!;
}

/** Publish a safe failure only for the exact verification generation that produced it. */
export function setImportFailure(db: Database, id: string, failure: Record<string, unknown> = {}, fence?: ImportVerificationFence): ImportSession {
	const row = getImportSession(db, id);
	if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	if (row.state === 'preflight_failed') return row;
	if (row.state !== 'verifying') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import is not being verified');
	const where = fenceWhere(fence);
	const now = new Date().toISOString();
	db.run(`UPDATE import_sessions SET state = 'preflight_failed', verification_error_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'verifying'${where.sql}`,
		[JSON.stringify(failure), now, id, ...where.values] as never);
	return getImportSession(db, id)!;
}

/** Select a server-known candidate and create exactly one new verification operation. */
export function selectImportRoot(
	db: Database, id: string, candidate: string, expectedRevision: number, stagedDigest: string, verifyOperationId = crypto.randomUUID()
): ImportSession {
	const row = getImportSession(db, id);
	if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	if (new Date(row.expiresAt) <= new Date()) throw new WorldweaverError('IMPORT_EXPIRED', 'Import session has expired');
	if (['verifying', 'ready_to_create'].includes(row.state) && row.selectedLayout?.candidateId === candidate && row.selectedLayout?.digest === stagedDigest) return row;
	if (row.state !== 'root_selection_required') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import root selection is not required');
	if (row.revision !== expectedRevision || row.expectedDigest !== stagedDigest) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import selection is stale');
	const detection = row.rootDetection;
	const candidates = Array.isArray(detection?.candidates) ? detection.candidates as Array<Record<string, unknown>> : [];
	const selected = candidates.find((item) => item.id === candidate);
	if (!selected || !selected.layout || typeof selected.layout !== 'object') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import root candidate is invalid');
	const now = new Date().toISOString();
	db.run('BEGIN TRANSACTION');
	try {
		const updated = db.run("UPDATE import_sessions SET state = 'verifying', selected_layout_json = ?, detected_inventory_json = NULL, verification_error_json = NULL, verify_operation_id = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'root_selection_required' AND expires_at > ? AND revision = ? AND expected_digest = ? AND verify_operation_id IS ?", [JSON.stringify({ ...(selected.layout as Record<string, unknown>), candidateId: selected.id ?? candidate, digest: stagedDigest }), verifyOperationId, now, id, now, expectedRevision, stagedDigest, row.verifyOperationId]);
		if (updated.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import selection is stale');
		createOperation(db, verifyOperationId, 'IMPORT_VERIFY', null, null, null);
		db.run('COMMIT');
	} catch (err) { try { db.run('ROLLBACK'); } catch { /* transaction closed */ } throw err; }
	return getImportSession(db, id)!;
}

export function deleteImportSession(db: Database, id: string, ownerId: number): void {
	const row = getImportSession(db, id, ownerId);
	if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	if (!['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired'].includes(row.state)) {
		throw new WorldweaverError('IMPORT_STATE_INVALID', 'Only finished import sessions can be removed');
	}
	db.run('DELETE FROM import_sessions WHERE id = ? AND owner_id = ?', [id, ownerId]);
}

export function cancelImportSession(db: Database, id: string, expectedRevision?: number, verifyOperationId?: string | null): ImportSession {
	const row = getImportSession(db, id);
	if (!row) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	if (row.state === 'cancelled') return row;
	if (row.state === 'applying' || row.state === 'rolling_back' || row.state === 'apply_interrupted' || row.state === 'rollback_interrupted' || row.state === 'manual_recovery_required') {
		throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import cannot be cancelled after apply begins');
	}
	if (row.state === 'creating_target' && row.createOperationId) {
		const create = db.query('SELECT status FROM operations WHERE id = ?').get(row.createOperationId) as { status: string } | null;
		if (create?.status === 'queued' || create?.status === 'running') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import cannot be cancelled while its target shard is being created');
	}
	const now = new Date().toISOString();
	const revision = expectedRevision ?? row.revision;
	const op = verifyOperationId === undefined ? row.verifyOperationId : verifyOperationId;
	const result = db.run("UPDATE import_sessions SET state = 'cancelled', revision = revision + 1, updated_at = ? WHERE id = ? AND state NOT IN ('applying', 'rolling_back', 'apply_interrupted', 'rollback_interrupted', 'manual_recovery_required', 'succeeded', 'failed', 'expired') AND revision = ? AND verify_operation_id IS ?", [now, id, revision, op]);
	if (result.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import changed while cancellation was being applied');
	return getImportSession(db, id)!;
}

/** Expire one session only if the caller still owns its revision and generation. */
export function expireImportSession(db: Database, id: string, expectedRevision: number, verifyOperationId?: string | null): ImportSession | null {
	const now = new Date().toISOString();
	const result = db.run("UPDATE import_sessions SET state = 'expired', revision = revision + 1, updated_at = ? WHERE id = ? AND state NOT IN ('applying', 'rolling_back', 'apply_interrupted', 'rollback_interrupted', 'manual_recovery_required', 'succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired') AND NOT (state = 'creating_target' AND create_operation_id IS NOT NULL) AND revision = ? AND verify_operation_id IS ?", [now, id, expectedRevision, verifyOperationId ?? null]);
	return result.changes === 1 ? getImportSession(db, id) : null;
}

export interface ImportTokenRecord {
	tokenHash: string; sessionId: string; ownerId: number; expiresAt: string; maxBytes: number;
	allowedMethods: string[]; consumedAt: string | null;
}

export function createImportToken(db: Database, token: ImportTokenRecord): void {
	db.run(`INSERT INTO import_tokens (token_hash, session_id, owner_id, expires_at, max_bytes, allowed_methods, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`, [token.tokenHash, token.sessionId, token.ownerId, token.expiresAt, token.maxBytes, JSON.stringify(token.allowedMethods), new Date().toISOString()]);
}

export function getImportToken(db: Database, tokenHash: string, ownerId?: number, sessionId?: string): ImportTokenRecord | null {
	let sql = 'SELECT * FROM import_tokens WHERE token_hash = ? AND consumed_at IS NULL';
	const params: unknown[] = [tokenHash];
	if (ownerId !== undefined) { sql += ' AND owner_id = ?'; params.push(ownerId); }
	if (sessionId !== undefined) { sql += ' AND session_id = ?'; params.push(sessionId); }
	const row = db.query(sql).get(...(params as never[])) as Record<string, unknown> | null;
	if (!row) return null;
	return { tokenHash: row.token_hash as string, sessionId: row.session_id as string, ownerId: row.owner_id as number, expiresAt: row.expires_at as string, maxBytes: row.max_bytes as number, allowedMethods: JSON.parse(row.allowed_methods as string) as string[], consumedAt: row.consumed_at as string | null };
}

export function consumeImportToken(db: Database, tokenHash: string): boolean {
	return db.run('UPDATE import_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL', [new Date().toISOString(), tokenHash]).changes > 0;
}

export function updateImportReservationUsage(db: Database, id: string, usage: { stagedBytes?: number; expandedBytes?: number; recoveryBytes?: number }): void {
	const fields: string[] = []; const values: unknown[] = [];
	for (const [key, column] of [['stagedBytes', 'staged_bytes'], ['expandedBytes', 'expanded_bytes'], ['recoveryBytes', 'recovery_bytes']] as const) {
		if (usage[key] !== undefined) { fields.push(`${column} = ?`); values.push(usage[key]); }
	}
	if (!fields.length) return;
	values.push(id);
	db.run(`UPDATE import_reservations SET ${fields.join(', ')} WHERE id = ? AND state = 'active'`, values as never[]);
}

export function getImportRecovery(db: Database, sessionId: string): { journal: Record<string, unknown>; previousTreePath: string | null; stagedTreePath: string | null } | null {
	const row = db.query('SELECT * FROM import_recovery WHERE session_id = ?').get(sessionId) as { journal_json: string; previous_tree_path: string | null; staged_tree_path: string | null } | null;
	if (!row) return null;
	return { journal: JSON.parse(row.journal_json) as Record<string, unknown>, previousTreePath: row.previous_tree_path, stagedTreePath: row.staged_tree_path };
}

export function reserveImport(db: Database, id: string, sessionId: string, reservedBytes: number): void {
	if (!Number.isSafeInteger(reservedBytes) || reservedBytes < 0) throw new WorldweaverError('VALIDATION_FAILED', 'Invalid disk reservation');
	try {
		db.run(`INSERT INTO import_reservations (id, session_id, reserved_bytes, state, created_at) VALUES (?, ?, ?, 'active', ?)`, [id, sessionId, reservedBytes, new Date().toISOString()]);
	} catch (err) {
		throw new WorldweaverError('IMPORT_ALREADY_ACTIVE', 'Another import is already active', undefined, { cause: err as Error });
	}
}

export function releaseImportReservation(db: Database, id: string): void {
	db.run("UPDATE import_reservations SET state = 'released', released_at = ? WHERE id = ? AND state = 'active'", [new Date().toISOString(), id]);
}

export function getActiveImportReservation(db: Database): { id: string; session_id: string; reserved_bytes: number } | null {
	return db.query("SELECT id, session_id, reserved_bytes FROM import_reservations WHERE state = 'active' LIMIT 1").get() as { id: string; session_id: string; reserved_bytes: number } | null;
}

export function getImportReservation(db: Database, id: string): { id: string; session_id: string; reserved_bytes: number } | null {
	return db.query('SELECT id, session_id, reserved_bytes FROM import_reservations WHERE id = ? AND state = \'active\'').get(id) as { id: string; session_id: string; reserved_bytes: number } | null;
}

export function saveImportRecovery(db: Database, sessionId: string, journal: Record<string, unknown>, previousTreePath?: string, stagedTreePath?: string): void {
	db.run(`INSERT INTO import_recovery (session_id, journal_json, previous_tree_path, staged_tree_path, updated_at)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET journal_json=excluded.journal_json,
		previous_tree_path=excluded.previous_tree_path, staged_tree_path=excluded.staged_tree_path, updated_at=excluded.updated_at`,
		[sessionId, JSON.stringify(journal), previousTreePath ?? null, stagedTreePath ?? null, new Date().toISOString()]);
}

export function classifyImportSessionsOnStartup(db: Database): void {
	const now = new Date().toISOString();
	// Keep recovery paths and target leases; only classify work that was active at crash.
	db.run("UPDATE import_sessions SET state = 'transfer_interrupted', revision = revision + 1, updated_at = ? WHERE state IN ('transferring', 'paused')", [now]);
	db.run("UPDATE import_sessions SET state = 'apply_interrupted', revision = revision + 1, updated_at = ? WHERE state = 'applying'", [now]);
	db.run("UPDATE import_sessions SET state = 'rollback_interrupted', revision = revision + 1, updated_at = ? WHERE state = 'rolling_back'", [now]);
	// A CREATE_SHARD that died with the process (or failed without handing off) would wedge
	// creating_target and its reservation; send it back to review. Queued creates still run.
	db.run(`UPDATE import_sessions SET state = 'target_create_failed', revision = revision + 1, updated_at = ? WHERE state = 'creating_target' AND create_operation_id IS NOT NULL
		AND NOT EXISTS (SELECT 1 FROM operations WHERE operations.id = import_sessions.create_operation_id AND operations.status IN ('queued', 'succeeded'))`, [now]);

	// Expire every non-mutation state before requeueing verification. This prevents
	// an expired generation from receiving a fresh worker lease during startup.
	db.run("UPDATE import_sessions SET state = 'expired', revision = revision + 1, updated_at = ? WHERE expires_at <= ? AND (state IN ('queued', 'transferring', 'paused', 'transfer_interrupted', 'verifying', 'root_selection_required', 'preflight_failed', 'ready_to_create', 'target_create_failed', 'ready_to_attach') OR (state = 'creating_target' AND create_operation_id IS NULL))", [now, now]);

	// A queued/running verification operation is already the single recovery lease.
	// Interrupted/missing generations get one replacement; a malformed identity is
	// terminal rather than an endless restart loop.
	const verifying = db.query("SELECT id, revision, expected_size, expected_digest, staging_path, verify_operation_id FROM import_sessions WHERE state = 'verifying'").all() as Array<{ id: string; revision: number; expected_size: number | null; expected_digest: string | null; staging_path: string; verify_operation_id: string | null }>;
	for (const row of verifying) {
		const operation = row.verify_operation_id ? db.query('SELECT status FROM operations WHERE id = ?').get(row.verify_operation_id) as { status: string } | null : null;
		if (operation?.status === 'queued') continue;
		if (operation?.status === 'running') {
			db.run("UPDATE operations SET status = 'interrupted', stage = 'interrupted', message = 'Worldweaver restarted', finished_at = ? WHERE id = ? AND status = 'running'", [now, row.verify_operation_id]);
		}
		const completeIdentity = Boolean(row.staging_path) && Number.isSafeInteger(row.expected_size) && (row.expected_size ?? -1) >= 0 && /^[0-9a-f]{64}$/.test(row.expected_digest ?? '');
		if (!completeIdentity) {
			db.run("UPDATE import_sessions SET state = 'preflight_failed', verification_error_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'verifying' AND revision = ?", [JSON.stringify({ code: 'IMPORT_STAGING_FAILED', message: 'Import verification could not be resumed safely' }), now, row.id, row.revision]);
			continue;
		}
		const nextOperation = crypto.randomUUID();
		db.run('BEGIN TRANSACTION');
		try {
			const result = db.run("UPDATE import_sessions SET verify_operation_id = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'verifying' AND revision = ?", [nextOperation, now, row.id, row.revision]);
			if (result.changes === 1) createOperation(db, nextOperation, 'IMPORT_VERIFY', null, null, null);
			db.run('COMMIT');
		} catch (error) {
			try { db.run('ROLLBACK'); } catch { /* preserve the original startup error */ }
			throw error;
		}
	}
	// Selection-required sessions retain all detection metadata until expiry/cancel.
}

/** Remove only expired transfer staging; retained recovery trees are never inferred or deleted here. */
export function cleanupExpiredImportSessions(db: Database, root: string, limit = 25): number {
	const rows = db.query("SELECT id, staging_path, reservation_id, revision FROM import_sessions WHERE state = 'expired' ORDER BY updated_at ASC LIMIT ?").all(limit) as Array<{ id: string; staging_path: string; reservation_id: string | null; revision: number }>;
	let removed = 0;
	const base = resolve(root, 'tmp', 'imports');
	for (const row of rows) {
		const staging = resolve(row.staging_path);
		const rel = relative(base, staging);
		const parts = rel.split('/');
		if (parts.length !== 2 || parts[0] !== row.id || parts[1] !== 'archive.tar.zst') continue;
		db.run('BEGIN TRANSACTION');
		try {
			const current = db.query("SELECT revision, staging_path, reservation_id FROM import_sessions WHERE id = ? AND state = 'expired'").get(row.id) as { revision: number; staging_path: string; reservation_id: string | null } | null;
			if (!current || current.revision !== row.revision || resolve(current.staging_path) !== staging) { db.run('ROLLBACK'); continue; }
			try { rmSync(dirname(staging), { recursive: true, force: true }); } catch { db.run('ROLLBACK'); continue; }
			if (current.reservation_id) db.run("UPDATE import_reservations SET state = 'released', released_at = ? WHERE id = ? AND state = 'active'", [new Date().toISOString(), current.reservation_id]);
			const deleted = db.run("DELETE FROM import_sessions WHERE id = ? AND state = 'expired' AND revision = ?", [row.id, row.revision]);
			if (deleted.changes === 1) { db.run('COMMIT'); removed++; } else db.run('ROLLBACK');
		} catch (err) { try { db.run('ROLLBACK'); } catch { /* transaction closed */ } throw err; }
	}
	return removed;
}
