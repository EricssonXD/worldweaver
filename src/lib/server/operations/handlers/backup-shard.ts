import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';
import { readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { assertExtraModsReady } from '$lib/server/adapters/filesystem/extra-mods';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { createBackupArchive } from '$lib/server/adapters/backup/archive';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';

/**
 * BACKUP operation handler (WW-071).
 *
 * For Paper: driver prepare → save commands (or stop when online
 * consistency cannot be proven — RCON disabled/PTY mode) → archive
 * data/ → always re-enable saving in a finally path.
 */
export function createBackupShardHandler(root: string, registry: DriverRegistry, runtime: ContainerRuntime, mutationLocks?: MutationLockStore) {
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
			await executeBackup(db, op, root, registry, runtime);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			completeOperation(db, op.id, 'failed', message, 'BACKUP_FAILED');
		}
	};
}

async function executeBackup(
	db: Database,
	op: OperationRecord,
	root: string,
	registry: DriverRegistry,
	runtime: ContainerRuntime
): Promise<void> {
	const shardRoot = join(shardStorageRoot(root), op.shardType!, op.shardSlug!);

	updateOperationStage(db, op.id, 'read-manifest', 'Reading shard manifest');
	const manifest = readManifest(shardRoot);
	if (!manifest) {
		completeOperation(db, op.id, 'failed', 'Shard manifest not found');
		return;
	}

	const driver = registry.get(manifest.driver);
	const containerName = manifest.runtime.containerName;
	const wasRunning = (await runtime.inspect(containerName))?.state === 'running';

	updateOperationStage(db, op.id, 'prepare', 'Preparing backup');
	const prep = await driver.prepareBackup(manifest, runtime);

	const saveCommands = prep.saveCommands ?? [];
	const needsStop =
		prep.needsStop === true ||
		// Without RCON the worker cannot send save commands to an
		// unattached container; a clean stop is the only provable
		// consistency method.
		isPtyTerminalEnabled();

	let savingDisabled = false;
	let stoppedForBackup = false;
	let created: Awaited<ReturnType<typeof createBackupArchive>>;
	let cleanupError: unknown;

	try {
		if (needsStop && wasRunning) {
			updateOperationStage(db, op.id, 'stop', 'Stopping server for consistent backup');
			const composeFile = join(shardRoot, 'compose.yaml');
			await runtime.stop(composeFile, manifest.runtime.projectName, 30);
			stoppedForBackup = true;
		} else if (wasRunning && saveCommands.length > 0) {
			updateOperationStage(db, op.id, 'save', 'Sending save commands');
			for (const cmd of saveCommands) {
				const result = await runtime.execute(containerName, ['rcon-cli', ...cmd.split(' ')]);
				if (result.exitCode !== 0) {
					throw new Error(`Save command failed (${cmd}): ${result.stderr || result.stdout}`);
				}
				savingDisabled = cmd.toLowerCase().includes('save-off');
			}
			// Bounded wait for the flush before archiving.
			await new Promise((r) => setTimeout(r, 3000));
		}

		updateOperationStage(db, op.id, 'archive', 'Creating archive');
		created = await createBackupArchive({
			shardRoot,
			manifest,
			consistencyMethod: stoppedForBackup ? 'stopped' : 'save-commands',
			tmpWorkspace: join(root, 'tmp', op.id)
		});
	} finally {
		if (savingDisabled && wasRunning) {
			try {
				const result = await runtime.execute(containerName, ['rcon-cli', 'save-on']);
				if (result.exitCode !== 0) throw new Error(`Could not re-enable saving: ${result.stderr || result.stdout}`);
			} catch (error) {
				cleanupError = error;
				writeAuditEvent(db, 'shard.backup.save-reenable-failed', manifest.slug, { shardId: manifest.id });
			}
		}
		if (stoppedForBackup) {
			try {
				updateOperationStage(db, op.id, 'restart', 'Restarting server');
				assertExtraModsReady(join(shardRoot, 'data'), manifest);
				await runtime.up(join(shardRoot, 'compose.yaml'), manifest.runtime.projectName);
			} catch (error) {
				cleanupError = error;
				writeAuditEvent(db, 'shard.backup.restart-failed', manifest.slug, { shardId: manifest.id });
			}
		}
	}
	// Only reached if archive creation did not throw; never mask that failure with cleanup failure.
	if (cleanupError) throw cleanupError;
	writeAuditEvent(db, 'shard.backup.succeeded', manifest.slug, {
		shardId: manifest.id,
		backupId: created.backupId,
		archiveSizeBytes: created.backupManifest.archiveSizeBytes
	});
	completeOperation(db, op.id, 'succeeded', 'Backup created');
}
