import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { getImportSessionByApplyOperation, getImportReservation, markImportReadinessFailed, saveImportRecovery, transitionImportSessionInStore, releaseImportReservation } from '$lib/server/adapters/persistence/import-store';
import { completeOperation, updateOperationStage } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { prepareExtraModsMount } from '$lib/server/adapters/filesystem/extra-mods';
import { extractImportArchive, preflightImportArchive, validateImportLayout, type ImportArchiveLayout, type ImportExtractionContext } from '$lib/server/adapters/import/preflight';
import { hashFile } from '$lib/server/adapters/backup/archive';
import { probePublishedPort, type HostTcpConnect } from '$lib/server/adapters/runtime/readiness';
import { WorldweaverError } from '$lib/server/core/errors';
import { assertImportMutationLease } from '$lib/server/use-cases/shards/mutation-lock';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';
import { createMutationLockStore } from '$lib/server/adapters/persistence/mutation-lock-store';
import { relative, resolve, join } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';

interface ReadinessConfig { hostPort?: number; timeoutMs?: number }

function isPrivateStaging(root: string, path: string): boolean {
	const base = resolve(root, 'tmp');
	const relativePath = relative(base, resolve(path));
	return relativePath !== '' && relativePath !== '..' && !relativePath.startsWith('..') && !relativePath.startsWith('/');
}

function safeFailure(error: unknown): { code: string; message: string } {
	if (error instanceof WorldweaverError) {
		const messages: Record<string, string> = {
			IMPORT_CHECKSUM_MISMATCH: 'Import archive verification failed',
			IMPORT_ARCHIVE_INVALID: 'Import archive failed preflight',
			IMPORT_ROOT_NOT_FOUND: 'No supported world folder was found',
			IMPORT_ARCHIVE_PATH_FORBIDDEN: 'Import archive contains forbidden content',
			IMPORT_DISK_SPACE: 'Insufficient disk space for import',
			IMPORT_RESERVATION_CONFLICT: 'Import disk reservation is insufficient',
			READINESS_TIMEOUT: 'Server readiness check timed out',
			READINESS_FAILED: 'Server readiness check failed',
			IMPORT_APPLY_FAILED: 'Import could not be applied'
		};
		return { code: error.code, message: messages[error.code] ?? 'Import could not be applied' };
	}
	return { code: 'IMPORT_APPLY_FAILED', message: 'Import could not be applied' };
}

function walkSafe(root: string): void {
	const stat = lstatSync(root);
	if (stat.isSymbolicLink() || stat.isCharacterDevice() || stat.isBlockDevice() || stat.isFIFO()) {
		throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import archive contains forbidden content');
	}
	if (!stat.isDirectory()) return;
	for (const entry of readdirSync(root, { withFileTypes: true })) walkSafe(join(root, entry.name));
}

function targetDataIsEmpty(path: string): boolean {
	if (!existsSync(path)) return true;
	const stat = lstatSync(path);
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw new WorldweaverError('IMPORT_APPLY_FAILED', 'Import target data is invalid');
	return readdirSync(path).length === 0;
}

function readinessFor(manifest: ShardManifestV1): ReadinessConfig {
	const runtime = manifest.runtime as ShardManifestV1['runtime'] & { readiness?: ReadinessConfig };
	const declared = runtime.readiness;
	const hostPort = declared?.hostPort ?? runtime.ports.find((port) => port.protocol === 'tcp')?.hostPort;
	return { hostPort, timeoutMs: declared?.timeoutMs };
}

export interface ImportShardHandlerOptions {
	/** Injectable connector for focused tests; production uses the host TCP adapter. */
	connect?: HostTcpConnect;
	mutationLocks?: MutationLockStore;
	locks?: MutationLockStore;
}

export function createImportShardHandler(root: string, runtime: ContainerRuntime, options: ImportShardHandlerOptions = {}) {
	return async (db: Database, operation: OperationRecord): Promise<void> => {
		const session = getImportSessionByApplyOperation(db, operation.id);
		const mutationLocks = options.locks ?? options.mutationLocks ?? createMutationLockStore(db);
		if (!session || session.state !== 'applying' || !session.targetShardId || !session.startChoice || !session.expectedDigest || session.expectedSize === null || !session.detectedInventory || !session.selectedLayout || !isPrivateStaging(root, session.stagingPath)) {
			console.warn('[import] apply-rejected', {
				operationId: operation.id,
				sessionId: session?.id,
				state: session?.state,
				reason: 'invalid-session-state'
			});
			completeOperation(db, operation.id, 'failed', 'Import could not be applied', 'IMPORT_APPLY_FAILED');
			if (session?.state === 'applying') {
				markFailed(db, session.id);
				mutationLocks.release(session.targetShardId ?? operation.shardId ?? '', session.id);
				cleanupTerminalImport(db, root, session);
			}
			return;
		}
		try {
			assertImportMutationLease(mutationLocks, session.targetShardId ?? operation.shardId ?? '', session.id, session.ownerId);
		} catch {
			completeOperation(db, operation.id, 'failed', 'Shard is busy', 'SHARD_BUSY');
			markFailed(db, session.id);
			cleanupTerminalImport(db, root, session);
			return;
		}

		console.info('[import] apply-start', {
			operationId: operation.id,
			sessionId: session.id,
			targetShardId: session.targetShardId,
			archiveBytes: session.expectedSize,
			startChoice: session.startChoice
		});
		let applyStage = 'validate';
		let swapped = false;
		let movedPrevious = false;
		let rolledBack = false;
		let previousDir = join(root, 'tmp', operation.id, 'previous-data');
		let currentData = '';
		let manifestForRecovery: ShardManifestV1 | null = null;
		let targetWasRunning = false;
		try {
			applyStage = 'verify-integrity';
			const persistedLayout = session.selectedLayout as Record<string, unknown>;
			const selectedLayout = validateImportLayout(persistedLayout) as ImportArchiveLayout;
			if (persistedLayout.digest !== session.expectedDigest) throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Selected import layout does not match the staged archive');
			const staged = lstatSync(session.stagingPath);
			if (!staged.isFile() || staged.isSymbolicLink()) throw new WorldweaverError('IMPORT_STAGING_FAILED', 'Staged import archive is unavailable');
			if (staged.size !== session.expectedSize || !/^[0-9a-f]{64}$/.test(session.expectedDigest) || await hashFile(session.stagingPath) !== session.expectedDigest) {
				throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive verification failed');
			}

			applyStage = 'preflight';
			updateOperationStage(db, operation.id, 'preflight', 'Verifying import archive');
			const preflight = await preflightImportArchive({ archivePath: session.stagingPath, diskRoot: root, reservedBytes: session.reservationId ? getImportReservation(db, session.reservationId)?.reserved_bytes : undefined, selectedLayout });
			if (preflight.status !== 'ready') throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Selected import layout could not be verified');
			console.info('[import] apply-preflight-succeeded', {
				operationId: operation.id,
				sessionId: session.id,
				compressedBytes: preflight.compressedBytes,
				expandedBytes: preflight.expandedBytes,
				requiredBytes: preflight.requiredBytes,
				fileCount: preflight.fileCount
			});

			applyStage = 'target-validation';
			if (!operation.shardType || !operation.shardSlug || !operation.shardId) throw new WorldweaverError('IMPORT_APPLY_FAILED', 'Import target is unavailable');
			const shardRoot = join(shardStorageRoot(root), operation.shardType, operation.shardSlug);
			const manifest = readManifest(shardRoot);
			if (!manifest || manifest.id !== operation.shardId || session.targetShardId !== manifest.id) throw new WorldweaverError('IMPORT_APPLY_FAILED', 'Import target is unavailable');
			manifestForRecovery = manifest;
			currentData = join(shardRoot, 'data');
			applyStage = 'target-data';
			if (!targetDataIsEmpty(currentData)) throw new WorldweaverError('IMPORT_APPLY_FAILED', 'Import target data is not empty');
			targetWasRunning = (await runtime.inspect(manifest.runtime.containerName))?.state === 'running';
			if (targetWasRunning) {
				applyStage = 'stop';
				updateOperationStage(db, operation.id, 'stop', 'Stopping server');
				await runtime.stop(join(shardRoot, 'compose.yaml'), manifest.runtime.projectName, 30);
			}

			const opTmp = join(root, 'tmp', operation.id);
			mkdirSync(opTmp, { recursive: true, mode: 0o700 });
			const restoredRoot = join(opTmp, 'restored-data');
			mkdirSync(restoredRoot, { recursive: true, mode: 0o700 });
			applyStage = 'extract';
			updateOperationStage(db, operation.id, 'extract', 'Extracting import data');
			const extractionContext: ImportExtractionContext = { operationId: operation.id, sessionId: session.id };
			await extractImportArchive(session.stagingPath, restoredRoot, preflight.layout, undefined, preflight.archiveEntries, true, extractionContext);
			const restoredData = join(restoredRoot, 'data');
			if (!existsSync(restoredData)) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive has no data directory');
			walkSafe(restoredRoot);

			// Journal both paths before either rename. The old tree is deliberately retained.
			applyStage = 'swap';
			updateOperationStage(db, operation.id, 'swap', 'Replacing shard data');
			saveImportRecovery(db, session.id, { phase: 'before-swap', operationId: operation.id }, previousDir, restoredData);
			if (existsSync(currentData)) {
				renameSync(currentData, previousDir);
				movedPrevious = true;
			}
			saveImportRecovery(db, session.id, { phase: 'previous-retained', operationId: operation.id }, previousDir, restoredData);
			renameSync(restoredData, currentData);
			swapped = true;

			let successMessage = 'Import applied; server remains stopped';
			let readinessFailureCode: string | undefined;
			if (session.startChoice === 'start') {
				applyStage = 'start';
				updateOperationStage(db, operation.id, 'start', 'Starting server');
				prepareExtraModsMount(currentData, manifest);
				await runtime.up(join(shardRoot, 'compose.yaml'), manifest.runtime.projectName);
				applyStage = 'readiness';
				updateOperationStage(db, operation.id, 'readiness', 'Checking server readiness');
				try {
					const readiness = readinessFor(manifest);
					if (readiness.hostPort === undefined) throw new WorldweaverError('READINESS_FAILED', 'Published readiness port is not configured');
					await probePublishedPort({ hostPort: readiness.hostPort, timeoutMs: readiness.timeoutMs, connect: options.connect });
				} catch (error) {
					readinessFailureCode = error instanceof WorldweaverError ? error.code : 'READINESS_FAILED';
				}
				if (readinessFailureCode) {
					console.warn('[import] readiness-failed', { operationId: operation.id, sessionId: session.id, code: readinessFailureCode });
					markImportReadinessFailed(db, session.id);
					markSession(db, session.id, 'applied_unverified');
					successMessage = 'Import applied, but server readiness check failed';
				} else {
					markSession(db, session.id, 'succeeded');
					successMessage = 'Import applied and server is ready';
				}
			} else {
				markSession(db, session.id, 'applied_unverified');
			}
			completeOperation(db, operation.id, 'succeeded', successMessage);
			mutationLocks.release(session.targetShardId!, session.id);
			cleanupTerminalImport(db, root, session);
			writeAuditEvent(db, 'shard.import.succeeded', manifest.slug, {
				shardId: manifest.id,
				operationId: operation.id,
				...(readinessFailureCode ? { readinessFailed: true, readinessCode: readinessFailureCode } : {})
			});
		} catch (error) {
			const failure = safeFailure(error);
			console.warn('[import] apply-failed', {
				operationId: operation.id,
				sessionId: session.id,
				stage: applyStage,
				code: failure.code,
				message: failure.message,
				internalMessage: error instanceof Error ? error.message : String(error),
				rolledBack
			});
			if ((swapped || movedPrevious) && !rolledBack) {
				try {
					if (manifestForRecovery) {
						const observation = await runtime.inspect(manifestForRecovery.runtime.containerName);
						if (observation?.state === 'running') await runtime.stop(join(shardStorageRoot(root), operation.shardType!, operation.shardSlug!, 'compose.yaml'), manifestForRecovery.runtime.projectName, 30);
					}
					transitionImportSessionInStore(db, session.id, 'rolling_back');
					saveImportRecovery(db, session.id, { phase: 'before-rollback', operationId: operation.id }, previousDir, currentData);
					if (existsSync(currentData)) renameSync(currentData, `${currentData}.failed-${operation.id}`);
					if (existsSync(previousDir)) renameSync(previousDir, currentData);
					rolledBack = true;
					markSession(db, session.id, 'failed');
				} catch {
					try { transitionImportSessionInStore(db, session.id, 'manual_recovery_required'); } catch { /* preserve terminal operation */ }
					completeOperation(db, operation.id, 'failed', 'Import requires manual recovery', 'IMPORT_APPLY_FAILED');
					return;
				}
			} else {
				if (targetWasRunning && manifestForRecovery && !rolledBack) {
					try { await runtime.up(join(shardStorageRoot(root), operation.shardType!, operation.shardSlug!, 'compose.yaml'), manifestForRecovery.runtime.projectName); }
					catch { /* preserve the original failure; the operation remains actionable */ }
				}
				try { markSession(db, session.id, 'failed'); } catch { /* preserve operation result */ }
			}
			if (targetWasRunning && manifestForRecovery && rolledBack) {
				try { await runtime.up(join(shardStorageRoot(root), operation.shardType!, operation.shardSlug!, 'compose.yaml'), manifestForRecovery.runtime.projectName); }
				catch { /* preserve manual-recovery handling for rollback failures */ }
			}
			completeOperation(db, operation.id, 'failed', failure.message, failure.code);
			mutationLocks.release(session.targetShardId!, session.id);
			cleanupTerminalImport(db, root, session);
			writeAuditEvent(db, 'shard.import.failed', operation.shardSlug, { operationId: operation.id, code: failure.code, rolledBack });
		}
	};
}

function markSession(db: Database, id: string, state: 'succeeded' | 'applied_unverified' | 'failed'): void {
	transitionImportSessionInStore(db, id, state);
}

function markFailed(db: Database, id: string): void {
	try { transitionImportSessionInStore(db, id, 'failed'); } catch { /* already terminal */ }
}

function cleanupTerminalImport(db: Database, root: string, session: { id: string; reservationId: string | null }): void {
	if (session.reservationId) releaseImportReservation(db, session.reservationId);
	if (/^[A-Za-z0-9_-]{1,128}$/.test(session.id)) rmSync(join(resolve(root, 'tmp', 'imports', session.id)), { recursive: true, force: true });
}
