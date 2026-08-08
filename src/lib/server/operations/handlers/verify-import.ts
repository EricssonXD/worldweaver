import type { Database } from 'bun:sqlite';
import type { Catalog } from '$lib/server/contracts/catalog';
import type { OperationRecord } from '$lib/server/core/operation';
import { completeOperation, updateOperationStage } from '$lib/server/adapters/persistence/operation-store';
import { getImportSessionByVerifyOperation, getImportReservation, setImportDetection, setImportFailure, setImportInventory, expireImportSession, type ImportVerificationFence } from '$lib/server/adapters/persistence/import-store';
import { inspectImport } from '$lib/server/use-cases/imports/inspect';
import { WorldweaverError } from '$lib/server/core/errors';
import { relative, resolve } from 'node:path';
import { lstatSync } from 'node:fs';
import type { ImportArchiveLayout } from '$lib/server/adapters/import/preflight';

function safeFailure(err: unknown): { code: string; message: string } {
	if (err instanceof WorldweaverError) {
		const messages: Record<string, string> = {
			IMPORT_CHECKSUM_MISMATCH: 'Import archive verification failed',
			IMPORT_ARCHIVE_INVALID: 'Import archive failed preflight',
			IMPORT_ROOT_NOT_FOUND: 'No supported world folder was found',
			IMPORT_ARCHIVE_PATH_FORBIDDEN: 'Import archive contains forbidden content',
			IMPORT_DISK_SPACE: 'Insufficient disk space for import',
			IMPORT_RESERVATION_CONFLICT: 'Import disk reservation is insufficient',
			IMPORT_TARGET_INCOMPATIBLE: 'Selected import target is incompatible',
			IMPORT_TARGET_UNSUPPORTED: 'Selected import target is unsupported',
			IMPORT_LOADER_UNVERIFIED: 'Import target loader could not be verified'
			};
			return { code: err.code, message: messages[err.code] ?? 'Import verification failed' };
	}
	return { code: 'IMPORT_ARCHIVE_INVALID', message: 'Import verification failed' };
}

function isPrivateStaging(root: string, path: string): boolean {
	const base = resolve(root, 'tmp');
	const relativePath = relative(base, resolve(path));
	return relativePath !== '' && relativePath !== '..' && !relativePath.startsWith('..') && !relativePath.startsWith('/');
}

export function createVerifyImportHandler(root: string, catalog?: Catalog) {
	return async (db: Database, operation: OperationRecord): Promise<void> => {
		const session = getImportSessionByVerifyOperation(db, operation.id);
		if (!session || session.state !== 'verifying' || !isPrivateStaging(root, session.stagingPath) || !session.expectedDigest || session.expectedSize === null) {
			if (session?.state === 'verifying') setImportFailure(db, session.id, { code: 'IMPORT_ARCHIVE_INVALID', message: 'Import verification failed' }, { revision: session.revision, digest: session.expectedDigest, verifyOperationId: operation.id });
			completeOperation(db, operation.id, 'failed', 'Import verification failed', 'IMPORT_ARCHIVE_INVALID');
			return;
		}
		const reservedBytes = session.reservationId ? getImportReservation(db, session.reservationId)?.reserved_bytes : undefined;
		console.info('[import] verify-start', {
			operationId: operation.id,
			sessionId: session.id,
			archiveBytes: session.expectedSize,
			reservedBytes: reservedBytes ?? null
		});
		const fence: ImportVerificationFence = { revision: session.revision, digest: session.expectedDigest, verifyOperationId: operation.id };
		if (new Date(session.expiresAt) <= new Date()) {
			expireImportSession(db, session.id, session.revision, operation.id);
			completeOperation(db, operation.id, 'failed', 'Import session expired', 'IMPORT_EXPIRED');
			return;
		}
		try {
			const stagedStat = lstatSync(session.stagingPath);
			if (!stagedStat.isFile() || stagedStat.isSymbolicLink()) throw new WorldweaverError('IMPORT_STAGING_FAILED', 'Staged import archive is unavailable');
			updateOperationStage(db, operation.id, 'preflight', 'Verifying import archive');
			const persistedLayout = session.selectedLayout as (ImportArchiveLayout & Record<string, unknown>) | null;
			const inspection = await inspectImport({
				archivePath: session.stagingPath,
				expectedSize: session.expectedSize,
				expectedDigest: session.expectedDigest,
				diskRoot: root,
				reservedBytes,
				metadata: {},
				catalog,
				selectedLayout: persistedLayout ?? undefined
			});
			const detection = inspection.preflight.status === 'selection_required'
				? { status: inspection.preflight.status, method: 'manual', digest: session.expectedDigest, candidates: inspection.preflight.candidates }
				: { status: 'ready', method: persistedLayout ? 'selected' : 'automatic', digest: session.expectedDigest, candidates: [], ...(persistedLayout?.candidateId ? { selectedId: persistedLayout.candidateId } : {}) };
			const detected = setImportDetection(db, session.id, detection, inspection.preflight.status === 'ready' ? (persistedLayout ?? inspection.preflight.layout) : null, fence);
			if (inspection.preflight.status === 'selection_required') {
				console.info('[import] verify-selection-required', {
					operationId: operation.id,
					sessionId: session.id,
					compressedBytes: inspection.preflight.compressedBytes,
					expandedBytes: inspection.preflight.expandedBytes,
					requiredBytes: inspection.preflight.requiredBytes
				});
				completeOperation(db, operation.id, 'succeeded', 'Import root selection is required');
				return;
			}
			setImportInventory(db, session.id, inspection.inventory as unknown as Record<string, unknown>, {
				revision: detected.revision, digest: session.expectedDigest, verifyOperationId: operation.id
			});
			console.info('[import] verify-succeeded', {
				operationId: operation.id,
				sessionId: session.id,
				compressedBytes: inspection.preflight.compressedBytes,
				expandedBytes: inspection.preflight.expandedBytes,
				requiredBytes: inspection.preflight.requiredBytes
			});
			completeOperation(db, operation.id, 'succeeded', 'Import archive verified');
		} catch (err) {
			const failure = safeFailure(err);
			console.warn('[import] verify-failed', {
				operationId: operation.id,
				sessionId: session.id,
				code: failure.code
			});
			try { setImportFailure(db, session.id, failure, fence); } catch { /* keep the operation terminal */ }
			completeOperation(db, operation.id, 'failed', failure.message, failure.code);
		}
	};
}


export const createImportVerifyHandler = createVerifyImportHandler;
