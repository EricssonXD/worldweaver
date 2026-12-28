import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';
import { readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { prepareExtraModsMount } from '$lib/server/adapters/filesystem/extra-mods';
import { generateCompose } from '$lib/server/adapters/compose/write-shard';
import { supportsExtraMods } from '$lib/server/core/extra-mods';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { backupArchivePath, readBackupManifest } from '$lib/server/adapters/backup/archive';
import { preflightBackupArchive } from '$lib/server/adapters/backup/preflight';
import { runProcess } from '$lib/server/adapters/runtime/process-runner';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';
import { existsSync, mkdirSync, renameSync, readdirSync, lstatSync, rmSync } from 'node:fs';

/**
 * RESTORE operation handler (WW-074).
 *
 * Preflight → extract into an isolated temp dir → stop → atomic swap →
 * start → verify readiness. On failure everything is retained and nothing
 * is rolled back automatically.
 */
export function createRestoreShardHandler(root: string, runtime: RestoreRuntime, mutationLocks?: MutationLockStore, registry?: DriverRegistry) {
	return async (db: Database, op: OperationRecord): Promise<void> => {
		if (!op.shardSlug || !op.shardType || !op.shardId) {
			completeOperation(db, op.id, 'failed', 'Missing shard metadata in operation');
			return;
		}

		if (mutationLocks) {
			try { mutationLocks.assertAvailable(op.shardId); }
			catch (error) {
				if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') {
					completeOperation(db, op.id, 'failed', 'Shard is busy', 'SHARD_BUSY');
					return;
				}
				throw error;
			}
		}

		try {
			await executeRestore(db, op, root, runtime, registry);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			completeOperation(db, op.id, 'failed', message, 'RESTORE_FAILED');
			writeAuditEvent(db, 'shard.restore.failed', op.shardSlug, {
				shardId: op.shardId,
				message
			});
		}
	};
}

export type RestoreRuntime = ContainerRuntime & { assertStopped(containerName: string): Promise<void> };

async function executeRestore(
	db: Database,
	op: OperationRecord,
	root: string,
	runtime: RestoreRuntime,
	registry?: DriverRegistry
): Promise<void> {
	const shardRoot = join(shardStorageRoot(root), op.shardType!, op.shardSlug!);

	updateOperationStage(db, op.id, 'read-manifest', 'Reading shard manifest');
	const manifest = readManifest(shardRoot);
	if (!manifest) {
		completeOperation(db, op.id, 'failed', 'Shard manifest not found');
		return;
	}

	let backupId: string;
	try {
		backupId = (JSON.parse(op.detailsJson) as { backupId?: unknown }).backupId as string;
	} catch {
		backupId = '';
	}
	if (!backupId) {
		completeOperation(db, op.id, 'failed', 'No backup id in operation details');
		return;
	}

	const backupsDir = join(shardRoot, 'backups');
	const backupManifest = readBackupManifest(backupsDir, backupId);
	if (!backupManifest) {
		completeOperation(db, op.id, 'failed', 'Backup manifest is missing or invalid');
		return;
	}
	const archivePath = backupArchivePath(backupsDir, backupId);
	if (backupManifest.shardId !== manifest.id) {
		completeOperation(db, op.id, 'failed', 'Backup belongs to a different shard');
		return;
	}

	const dataDir = join(shardRoot, 'data');
	const previousDir = previousDataDir(shardRoot, op.id);
	const restoredDir = await extractBackupData(db, op.id, root, shardRoot, manifest, archivePath, backupManifest.sha256);
	const wasRunning = (await runtime.inspect(manifest.runtime.containerName))?.state === 'running';
	if (wasRunning) {
		updateOperationStage(db, op.id, 'stop', 'Stopping server');
		await runtime.stop(join(shardRoot, 'compose.yaml'), manifest.runtime.projectName, 30);
	}
	await runtime.assertStopped(manifest.runtime.containerName);

	// Stage: atomic swap — data -> data.pre-restore-<op-id>, restored-data -> data.
	updateOperationStage(db, op.id, 'swap', 'Replacing shard data');
	swapShardData(dataDir, restoredDir, previousDir);

	// Stage: start and verify readiness.
	if (wasRunning) {
		updateOperationStage(db, op.id, 'start', 'Starting server');
		if (registry && supportsExtraMods(manifest)) generateCompose(shardRoot, manifest, registry.get(manifest.driver));
		await runtime.up(join(shardRoot, 'compose.yaml'), manifest.runtime.projectName);
		await waitForRunning(runtime, manifest.runtime.containerName);
	}

	updateOperationStage(db, op.id, 'completed', 'Restore complete');
	completeOperation(db, op.id, 'succeeded', 'Shard restored');
	writeAuditEvent(db, 'shard.restore.succeeded', manifest.slug, {
		shardId: manifest.id,
		backupId,
		safetyBackupPath: previousDir,
		prunedSafetyBackups: pruneSucceededRestoreCopies(db, shardRoot, op.id)
	});
}

/**
 * Where a swap keeps the replaced data. It lives beside data/, never under tmp/: startup tmp
 * cleanup deletes tmp/<op-id> once the operation is interrupted or finished.
 */
export function previousDataDir(shardRoot: string, opId: string): string {
	return join(shardRoot, `data.pre-restore-${opId}`);
}

/** Verify a backup and extract it into an isolated temp directory; live data/ is never touched. */
export async function extractBackupData(
	db: Database,
	opId: string,
	root: string,
	shardRoot: string,
	manifest: ShardManifestV1,
	archivePath: string,
	sha256: string
): Promise<string> {
	updateOperationStage(db, opId, 'preflight', 'Verifying backup archive');
	await preflightBackupArchive(archivePath, manifest.id, sha256, shardRoot);

	const restoredDir = join(root, 'tmp', opId, 'restored-data');
	mkdirSync(restoredDir, { recursive: true, mode: 0o700 });

	updateOperationStage(db, opId, 'extract', 'Extracting backup');
	// Preflight already rejected every entry outside `data/`, so extraction
	// cannot escape the target dir; --strip-components=1 drops the `data/` prefix.
	const extract = await runProcess({
		executable: 'tar',
		args: ['-xf', archivePath, '--strip-components=1', '-C', restoredDir],
		timeoutMs: 600_000
	});
	if (extract.exitCode !== 0) {
		throw new WorldweaverError('RESTORE_FAILED', `Extraction failed: ${extract.stderr || extract.stdout}`);
	}

	// Guard: extracted tree must not contain symlinks or devices.
	for (const entry of walkEntries(restoredDir)) {
		const stat = lstatSync(entry);
		if (stat.isSymbolicLink() || stat.isCharacterDevice() || stat.isBlockDevice() || stat.isFIFO()) {
			throw new WorldweaverError('RESTORE_FAILED', `Extracted entry is a link or device: ${entry}`);
		}
	}

	// Validate extra-mod ownership against the current pin before replacing any data.
	prepareExtraModsMount(restoredDir, manifest);
	return restoredDir;
}

/** data -> previousDir, restoredDir -> data. A crash in between is undone by recoverInterruptedRestores. */
export function swapShardData(dataDir: string, restoredDir: string, previousDir: string): void {
	if (existsSync(dataDir)) renameSync(dataDir, previousDir);
	renameSync(restoredDir, dataDir);
}

/**
 * After a successful restore, drop pre-restore copies left by OTHER restores that
 * also succeeded. Copies from failed, interrupted or unknown operations are kept:
 * they may be the only copy of a world. Best effort; the restore already succeeded.
 */
function pruneSucceededRestoreCopies(db: Database, shardRoot: string, currentOpId: string): string[] {
	const pruned: string[] = [];
	for (const name of readdirSync(shardRoot)) {
		const opId = /^data\.pre-restore-(.+)$/.exec(name)?.[1];
		if (!opId || opId === currentOpId) continue;
		const op = db.query("SELECT 1 FROM operations WHERE id = ? AND kind = 'RESTORE' AND status = 'succeeded'").get(opId);
		if (!op) continue;
		try {
			rmSync(join(shardRoot, name), { recursive: true, force: true });
			pruned.push(name);
		} catch (error) {
			console.warn(`[restore] could not prune ${name}:`, error instanceof Error ? error.message : error);
		}
	}
	return pruned;
}

/**
 * Startup recovery for a restore (or a failed update's rollback) that crashed between its two renames: data/ was
 * moved to data.pre-restore-<op-id> but the restored tree never replaced it.
 * Put the pre-restore world back so the shard is not left without data/.
 */
export function recoverInterruptedRestores(db: Database, root: string): void {
	const ops = db.query("SELECT id, shard_type AS shardType, shard_slug AS shardSlug FROM operations WHERE kind IN ('RESTORE', 'UPDATE_SHARD') AND status = 'interrupted' AND shard_type IS NOT NULL AND shard_slug IS NOT NULL")
		.all() as Array<{ id: string; shardType: string; shardSlug: string }>;
	for (const op of ops) {
		const shardRoot = join(shardStorageRoot(root), op.shardType, op.shardSlug);
		const dataDir = join(shardRoot, 'data');
		const previousDir = previousDataDir(shardRoot, op.id);
		if (existsSync(dataDir) || !existsSync(previousDir)) continue;
		renameSync(previousDir, dataDir);
		writeAuditEvent(db, 'shard.restore.recovered', op.shardSlug, { operationId: op.id, restoredFrom: previousDir });
	}
}

async function waitForRunning(runtime: ContainerRuntime, containerName: string): Promise<void> {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		if ((await runtime.inspect(containerName))?.state === 'running') return;
		await new Promise((r) => setTimeout(r, 1000));
	}
	throw new WorldweaverError('READINESS_TIMEOUT', 'Server did not become ready after restore');
}

function walkEntries(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkEntries(path));
		else out.push(path);
	}
	return out;
}
