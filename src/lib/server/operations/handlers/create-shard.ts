import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import { WorldweaverError } from '$lib/server/core/errors';

import { readManifest, writeManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { writeTextAtomic, moveAtomic } from '$lib/server/adapters/filesystem/atomic';
import { renderCompose } from '$lib/server/adapters/compose/render';
import { validateDeploymentSpec } from '$lib/server/adapters/compose/policy';
import { selectFreePort } from '$lib/server/adapters/runtime/port-selection';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { getSettings } from '$lib/server/adapters/persistence/settings-store';
import { continueImportAfterCreate, getImportSessionByCreateOperation, markImportTargetCreateFailed } from '$lib/server/adapters/persistence/import-store';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';
import { existsSync, mkdirSync } from 'node:fs';

/**
 * Create the CREATE_SHARD operation handler with all dependencies injected.
 */
export function createCreateShardHandler(
	root: string,
	registry: DriverRegistry,
	runtime: ContainerRuntime,
	mutationLocks?: MutationLockStore
) {
	return async (db: Database, op: OperationRecord): Promise<void> => {
		if (!op.shardSlug || !op.shardType || !op.shardId) {
			completeOperation(db, op.id, 'failed', 'Missing shard metadata in operation');
			return;
		}

		if (mutationLocks) {
			const importSession = getImportSessionByCreateOperation(db, op.id);
			try { mutationLocks.assertAvailable(op.shardId, importSession?.id); }
			catch (error) {
				if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') {
					completeOperation(db, op.id, 'failed', 'Shard is busy', 'SHARD_BUSY');
					return;
				}
				throw error;
			}
		}

		try {
			await executeCreate(db, op, root, registry, runtime);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const importSession = getImportSessionByCreateOperation(db, op.id);
			if (importSession?.state === 'creating_target') {
				try { markImportTargetCreateFailed(db, importSession.id); } catch { /* preserve the operation failure */ }
			}
			completeOperation(db, op.id, 'failed', message, 'INTERNAL_ERROR');
		}
	};
}

async function executeCreate(
	db: Database,
	op: OperationRecord,
	root: string,
	registry: DriverRegistry,
	runtime: ContainerRuntime
): Promise<void> {
	const shardRoot = join(shardStorageRoot(root), op.shardType!, op.shardSlug!);

	// Stage: read manifest
	updateOperationStage(db, op.id, 'read-manifest', 'Reading shard manifest');
	const manifest = readManifest(shardRoot);
	if (!manifest) {
		completeOperation(db, op.id, 'failed', 'Shard manifest not found after creation');
		return;
	}

	// Stage: select port
	updateOperationStage(db, op.id, 'select-port', 'Selecting port');
	const settings = getSettings(db);

	// Collect existing ports from manifests
	const { scanManifests } = await import('$lib/server/adapters/filesystem/manifest-repo');
	const scan = scanManifests(root);
	const usedPorts: number[] = [];
	for (const entry of scan.valid) {
		for (const port of entry.manifest.runtime.ports) {
			if (port.hostPort > 0) usedPorts.push(port.hostPort);
		}
	}

	// Check Docker for live ports
	try {
		const managed = await runtime.listManaged();
		for (const container of managed) {
			const inspect = await runtime.inspect(container.containerName);
			// We can't easily parse ports from inspect output in v0.1
			// Rely on manifest scan + Docker published port scan
		}
	} catch {
		// Docker unavailable — continue with manifest-only scan
	}

	const port = selectFreePort({
		rangeStart: settings.tcp_port_start,
		rangeEnd: settings.tcp_port_end,
		usedPorts
	});

	// Update manifest with selected port
	const updatedManifest: ShardManifestV1 = {
		...manifest,
		runtime: {
			...manifest.runtime,
			ports: manifest.runtime.ports.map(p => ({
				...p,
				hostPort: p.hostPort > 0 ? p.hostPort : port
			}))
		}
	};

	writeManifest(shardRoot, updatedManifest);

	// Stage: create deployment spec
	updateOperationStage(db, op.id, 'build-deployment', 'Building deployment configuration');
	const rconPassword = crypto.randomUUID();
	const driver = registry.get(manifest.driver);
	const spec = driver.createDeployment(updatedManifest, { rconPassword });

	// Stage: validate deployment spec
	updateOperationStage(db, op.id, 'validate-spec', 'Validating deployment spec');
	validateDeploymentSpec(spec);

	// Stage: create data directory (writable by container UID 1000)
	updateOperationStage(db, op.id, 'create-data-dir', 'Creating data directory');
	const dataDir = join(shardRoot, 'data');
	if (!existsSync(dataDir)) {
		mkdirSync(dataDir, { recursive: true, mode: 0o777 });
	}

	// Stage: create temp workspace
	updateOperationStage(db, op.id, 'create-workspace', 'Creating workspace');
	const tmpDir = join(root, 'tmp', op.id);
	if (!existsSync(tmpDir)) {
		mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
	}

	// Stage: write artifacts
	updateOperationStage(db, op.id, 'write-artifacts', 'Writing docker-compose and env');
	const composeYaml = renderCompose({
		manifest: updatedManifest,
		spec,
		workspacePath: shardRoot,
		dataPath: join(shardRoot, 'data'),
		envFilePath: join(shardRoot, '.env')
	});

	writeTextAtomic(join(shardRoot, 'compose.yaml'), composeYaml);

	// Write .env
	const envLines = Object.entries(spec.environment).map(
		([key, value]) => `${key}=${value}`
	);
	envLines.push(`WORLDWEAVER_RESTART_POLICY=${updatedManifest.runtime.autoRestart === true ? 'unless-stopped' : 'no'}`);
	writeTextAtomic(join(shardRoot, '.env'), envLines.join('\n') + '\n', 0o600);

	// Stage: validate compose
	updateOperationStage(db, op.id, 'validate-compose', 'Validating docker-compose configuration');
	await runtime.validateCompose(join(shardRoot, 'compose.yaml'), updatedManifest.runtime.projectName);

	// Persisted import continuation is intentionally limited to the session that
	// owns this CREATE_SHARD operation. Ordinary shard creation is unchanged.
	continueImportAfterCreate(db, op.id, updatedManifest.id, op.shardType!, updatedManifest.slug);

	// Stage: complete — shards are started explicitly from the UI, never at create.
	updateOperationStage(db, op.id, 'completed', 'Shard created');
	completeOperation(db, op.id, 'succeeded', 'Shard created');
	writeAuditEvent(db, 'shard.create.succeeded', op.shardSlug!, {
		operationId: op.id
	});
}
