import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import type { Catalog } from '$lib/server/contracts/catalog';
import { readManifest, writeManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { writeTextAtomic } from '$lib/server/adapters/filesystem/atomic';
import { formatEnvFile, renderCompose } from '$lib/server/adapters/compose/render';
import { assertExtraModsAllowPackUpdate, prepareExtraModsMount } from '$lib/server/adapters/filesystem/extra-mods';
import { validateDeploymentSpec } from '$lib/server/adapters/compose/policy';
import { createBackupArchive } from '$lib/server/adapters/backup/archive';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { WorldweaverError } from '$lib/server/core/errors';
import { minecraftImage } from '$lib/server/core/policies/validation';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { resolveMissingModUrls } from '$lib/server/adapters/catalogs/modrinth-missing-mods';
import { startWithClientModRetry, containerOutcomeWaiter, containerLogReader } from '$lib/server/operations/client-mod-retry';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';

/**
 * UPDATE_SHARD operation handler (WW-084).
 *
 * Flow: validate target version → mandatory pre-update backup → stop →
 * render candidate config in tmp → validate candidate Compose → atomically
 * publish → start → verify readiness. The previous manifest is recorded in
 * the operation details so the owner has an explicit rollback point.
 */
type OutcomeWaiterFactory = (manifest: ShardManifestV1) => () => Promise<'ready' | 'exited'>;

export function createUpdateShardHandler(
	root: string,
	registry: DriverRegistry,
	runtime: ContainerRuntime,
	catalog: Catalog,
	options?: { readinessTimeoutMs?: number; mutationLocks?: MutationLockStore; resolveMissingMods?: (versionId: string) => Promise<string[]>; waitOutcome?: OutcomeWaiterFactory }
) {
	return async (db: Database, op: OperationRecord): Promise<void> => {
		if (!op.shardSlug || !op.shardType || !op.shardId) {
			completeOperation(db, op.id, 'failed', 'Missing shard metadata in operation');
			return;
		}

		if (options?.mutationLocks) {
			try { options.mutationLocks.assertAvailable(op.shardId); }
			catch (error) {
				if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') {
					completeOperation(db, op.id, 'failed', 'Shard is busy', 'SHARD_BUSY');
					return;
				}
				throw error;
			}
		}

		try {
			await executeUpdate(db, op, root, registry, runtime, catalog, options?.readinessTimeoutMs ?? 600_000, options?.resolveMissingMods ?? resolveMissingModUrls, options?.waitOutcome);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			completeOperation(db, op.id, 'failed', message, err instanceof WorldweaverError ? err.code : 'INTERNAL_ERROR');
			writeAuditEvent(db, 'shard.update.failed', op.shardSlug, {
				shardId: op.shardId,
				message
			});
		}
	};
}

async function executeUpdate(
	db: Database,
	op: OperationRecord,
	root: string,
	registry: DriverRegistry,
	runtime: ContainerRuntime,
	catalog: Catalog,
	readinessTimeoutMs: number,
	resolveMissingMods: (versionId: string) => Promise<string[]>,
	waitOutcome?: OutcomeWaiterFactory
): Promise<void> {
	const shardRoot = join(shardStorageRoot(root), op.shardType!, op.shardSlug!);

	// Stage: read manifest
	updateOperationStage(db, op.id, 'read-manifest', 'Reading shard manifest');
	const manifest = readManifest(shardRoot);
	if (!manifest) {
		completeOperation(db, op.id, 'failed', 'Shard manifest not found');
		return;
	}
	if (manifest.driver !== 'minecraft.modrinth') {
		completeOperation(db, op.id, 'failed', 'Updates are only supported for Modrinth shards');
		return;
	}

	// Stage: validate target version
	let details: { targetVersionId?: unknown; targetMinecraftVersion?: unknown };
	try {
		details = JSON.parse(op.detailsJson) as { targetVersionId?: unknown; targetMinecraftVersion?: unknown };
	} catch {
		details = {};
	}
	const targetVersionId = details.targetVersionId;
	const currentVersionId = manifest.game.modpackVersionId as string;
	if (typeof targetVersionId !== 'string' || targetVersionId.length === 0) {
		completeOperation(db, op.id, 'failed', 'No target version in operation details');
		return;
	}
	if (targetVersionId === currentVersionId) {
		completeOperation(db, op.id, 'failed', 'Target version is the currently installed version');
		return;
	}

	assertExtraModsAllowPackUpdate(join(shardRoot, 'data'), manifest);
	const projectId = manifest.game.modpackProjectId as string;
	updateOperationStage(db, op.id, 'validate-version', 'Verifying target version');
	// The target version is authoritative: its Minecraft version is baked into
	// the modpack version, so it is re-derived here. The mod loader is left to
	// the image, which installs the loader declared in the target mrpack.
	let targetMinecraftVersion: string;
	try {
		const versions = await catalog.getVersions(projectId);
		const target = versions.find((v) => v.versionId === targetVersionId);
		if (!target) {
			completeOperation(db, op.id, 'failed', 'Target version does not exist for this modpack');
			return;
		}
		targetMinecraftVersion = target.gameVersions[0] ?? 'LATEST';
	} catch {
		// Catalog unreachable — fail closed; the owner can retry.
		completeOperation(db, op.id, 'failed', 'Could not verify target version with Modrinth — try again later');
		return;
	}

	// Stage: stop the shard (update requires a stopped container).
	const composeFile = join(shardRoot, 'compose.yaml');
	const wasRunning = (await runtime.inspect(manifest.runtime.containerName))?.state === 'running';
	if (wasRunning) {
		updateOperationStage(db, op.id, 'stop', 'Stopping server');
		await runtime.stop(composeFile, manifest.runtime.projectName, 30);
	}

	// Stage: mandatory pre-update backup (rollback point).
	updateOperationStage(db, op.id, 'backup', 'Creating pre-update backup');
	const backup = await createBackupArchive({
		shardRoot,
		manifest,
		consistencyMethod: 'stopped',
		tmpWorkspace: join(root, 'tmp', op.id)
	});

	// Stage: build candidate config in tmp (never touches live files yet).
	const driver = registry.get(manifest.driver);
	// Re-resolved per version: a pack update can add or drop non-redistributable mods.
	const { missingModUrls: _previous, ...game } = manifest.game;
	const missingModUrls = await resolveMissingMods(targetVersionId);
	const candidateManifest: ShardManifestV1 = {
		...manifest,
		runtime: {
			...manifest.runtime,
			image: minecraftImage(targetMinecraftVersion, manifest.runtime.javaVersion, manifest.runtime.image)
		},
		game: {
			...game,
			modpackVersionId: targetVersionId,
			version: targetMinecraftVersion,
			...(missingModUrls.length > 0 ? { missingModUrls } : {})
		}
	};

	updateOperationStage(db, op.id, 'render-candidate', 'Rendering candidate configuration');
	const rconPassword = crypto.randomUUID();
	const spec = driver.createDeployment(candidateManifest, { rconPassword });
	validateDeploymentSpec(spec);

	const candidateCompose = renderCompose({
		manifest: candidateManifest,
		spec,
		workspacePath: shardRoot,
		dataPath: join(shardRoot, 'data'),
		envFilePath: join(shardRoot, '.env')
	});
	// Format before anything is published so a rejected value leaves the live shard untouched.
	const envFile = formatEnvFile({
		...spec.environment,
		WORLDWEAVER_RESTART_POLICY: candidateManifest.runtime.autoRestart === true ? 'unless-stopped' : 'no'
	});

	const opTmp = join(root, 'tmp', op.id);
	const candidateComposePath = join(opTmp, 'compose.yaml');
	writeTextAtomic(candidateComposePath, candidateCompose);

	// Stage: validate candidate Compose against Docker.
	updateOperationStage(db, op.id, 'validate-candidate', 'Validating candidate configuration');
	await runtime.validateCompose(candidateComposePath, manifest.runtime.projectName);

	// Stage: atomically publish configuration.
	updateOperationStage(db, op.id, 'publish', 'Publishing new configuration');
	writeManifest(shardRoot, candidateManifest);
	writeTextAtomic(join(shardRoot, '.env'), envFile, 0o600);
	writeTextAtomic(composeFile, candidateCompose);

	// Stage: start and verify readiness — only if the shard was running; a stopped shard stays stopped.
	if (wasRunning) {
		updateOperationStage(db, op.id, 'start', 'Starting updated server');
		prepareExtraModsMount(join(shardRoot, 'data'), candidateManifest);
		if (candidateManifest.driver === 'minecraft.modrinth') {
			// A client-only jar in the new pack version can crash the server while loading; exclude it and retry.
			try {
				await startWithClientModRetry({
					shardRoot, driver, runtime,
					waitOutcome: (waitOutcome ?? ((m) => containerOutcomeWaiter(runtime, m, { readLog: containerLogReader(runtime, m.runtime.containerName), timeoutMs: readinessTimeoutMs })))(candidateManifest),
					readLog: containerLogReader(runtime, manifest.runtime.containerName),
					onStage: (text) => updateOperationStage(db, op.id, 'start', text)
				});
			} catch (err) {
				throw new WorldweaverError('READINESS_TIMEOUT', `Updated server did not become ready. ${err instanceof Error ? err.message : String(err)}`);
			}
		} else {
			await runtime.up(composeFile, manifest.runtime.projectName);
			const deadline = Date.now() + readinessTimeoutMs; // modpack install can take minutes
			while (Date.now() < deadline) {
				if ((await runtime.inspect(manifest.runtime.containerName))?.state === 'running') break;
				await new Promise((r) => setTimeout(r, 2000));
			}
			const state = (await runtime.inspect(manifest.runtime.containerName))?.state;
			if (state !== 'running') {
				throw new WorldweaverError('READINESS_TIMEOUT', 'Updated server did not become ready');
			}
		}
	}

	updateOperationStage(db, op.id, 'completed', 'Update complete');
	completeOperation(db, op.id, 'succeeded', 'Modpack updated');
	writeAuditEvent(db, 'shard.update.succeeded', manifest.slug, {
		shardId: manifest.id,
		previousVersionId: currentVersionId,
		targetVersionId,
		preUpdateBackupId: backup.backupId,
		previousManifestHash: backup.backupManifest.manifestHash
	});
}
