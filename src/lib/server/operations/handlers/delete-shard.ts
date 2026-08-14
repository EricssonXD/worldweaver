import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';
import { readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { getAppServices } from '$lib/server/composition';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';
import { existsSync, renameSync } from 'node:fs';

/**
 * Create the DELETE_SHARD operation handler with all dependencies injected.
 */
export function createDeleteShardHandler(
	root: string,
	runtime: ContainerRuntime,
	mutationLocks?: MutationLockStore
) {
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
			await executeDelete(db, op, root, runtime);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			completeOperation(db, op.id, 'failed', message, 'INTERNAL_ERROR');
		}
	};
}

async function executeDelete(
	db: Database,
	op: OperationRecord,
	root: string,
	runtime: ContainerRuntime
): Promise<void> {
	const shardRoot = join(shardStorageRoot(root), op.shardType!, op.shardSlug!);

	// Stage: read manifest
	updateOperationStage(db, op.id, 'read-manifest', 'Reading shard manifest');
	const manifest = readManifest(shardRoot);
	if (!manifest) {
		completeOperation(db, op.id, 'failed', 'Shard manifest not found');
		return;
	}

	const composeFile = join(shardRoot, 'compose.yaml');
	const containerName = manifest.runtime.containerName;
	const projectName = manifest.runtime.projectName;

	// Stage: graceful stop
	updateOperationStage(db, op.id, 'graceful-stop', 'Stopping server gracefully');
	try {
		const services = getAppServices();
		const driver = services.drivers.get(manifest.driver);
		const cmd = driver.gracefulStopCommand(manifest);
		if (cmd && await runtime.inspect(containerName)) {
			await runtime.execute(containerName, cmd.split(' '));
			await new Promise(r => setTimeout(r, 5000));
		}
	} catch {
		// Graceful stop may fail if container is already stopped — continue
	}

	// Stage: compose down
	updateOperationStage(db, op.id, 'compose-down', 'Stopping and removing container');
	if (existsSync(composeFile)) {
		try {
			await runtime.down(composeFile, projectName);
		} catch {
			// down may fail if container already removed — continue
		}
	}

	// Stage: move to trash
	updateOperationStage(db, op.id, 'move-trash', 'Moving workspace to trash');
	const trashDir = join(root, 'trash');
	const trashPath = join(trashDir, `${Date.now()}-${manifest.id}-${manifest.slug}`);

	if (!existsSync(trashDir)) {
		const { mkdirSync } = await import('node:fs');
		mkdirSync(trashDir, { recursive: true, mode: 0o700 });
	}

	renameSync(shardRoot, trashPath);

	// Stage: complete
	completeOperation(db, op.id, 'succeeded', 'Shard deleted and moved to trash');
	writeAuditEvent(db, 'shard.deleted_to_trash', manifest.slug, {
		shardId: manifest.id,
		driver: manifest.driver,
		trashPath
	});
}
