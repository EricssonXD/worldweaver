import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';
import { readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { prepareExtraModsMount } from '$lib/server/adapters/filesystem/extra-mods';
import { generateCompose } from '$lib/server/adapters/compose/write-shard';
import { supportsExtraMods } from '$lib/server/core/extra-mods';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { readBackupManifest } from '$lib/server/adapters/backup/archive';
import { preflightBackupArchive } from '$lib/server/adapters/backup/preflight';
import { runProcess } from '$lib/server/adapters/runtime/process-runner';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';
import { existsSync, mkdirSync, renameSync, readdirSync, lstatSync } from 'node:fs';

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

type RestoreRuntime = ContainerRuntime & { assertStopped(containerName: string): Promise<void> };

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
	const archivePath = join(backupsDir, `${backupId}.tar.zst`);
	const backupManifest = readBackupManifest(backupsDir, backupId);
	if (!backupManifest) {
		completeOperation(db, op.id, 'failed', 'Backup manifest is missing or invalid');
		return;
	}
	if (backupManifest.shardId !== manifest.id) {
		completeOperation(db, op.id, 'failed', 'Backup belongs to a different shard');
		return;
	}

	// Stage: preflight — nothing is touched before this passes.
	updateOperationStage(db, op.id, 'preflight', 'Verifying backup archive');
	await preflightBackupArchive(archivePath, manifest.id, backupManifest.sha256, shardRoot);

	const dataDir = join(shardRoot, 'data');

	// Stage: extract into an isolated temp directory (never into live data/).
	const opTmp = join(root, 'tmp', op.id);
	const restoredDir = join(opTmp, 'restored-data');
	const previousDir = join(opTmp, 'previous-data');
	mkdirSync(restoredDir, { recursive: true, mode: 0o700 });

	updateOperationStage(db, op.id, 'extract', 'Extracting backup');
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
	const wasRunning = (await runtime.inspect(manifest.runtime.containerName))?.state === 'running';
	if (wasRunning) {
		updateOperationStage(db, op.id, 'stop', 'Stopping server');
		await runtime.stop(join(shardRoot, 'compose.yaml'), manifest.runtime.projectName, 30);
	}
	await runtime.assertStopped(manifest.runtime.containerName);

	// Stage: atomic swap — data -> previous-data, restored-data -> data.
	updateOperationStage(db, op.id, 'swap', 'Replacing shard data');
	if (existsSync(dataDir)) renameSync(dataDir, previousDir);
	renameSync(restoredDir, dataDir);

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
		safetyBackupPath: previousDir
	});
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
