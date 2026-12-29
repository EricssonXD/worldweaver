import type { Database } from 'bun:sqlite';
import type { OperationRecord } from '$lib/server/core/operation';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import type { MutationLockStore } from '$lib/server/contracts/mutation-lock';
import type { Catalog, CatalogPlatform } from '$lib/server/contracts/catalog';
import { readManifest, writeManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { writeTextAtomic } from '$lib/server/adapters/filesystem/atomic';
import { formatEnvFile, renderCompose } from '$lib/server/adapters/compose/render';
import { assertExtraModsAllowPackUpdate, prepareExtraModsMount, resetInstalledPack } from '$lib/server/adapters/filesystem/extra-mods';
import { validateDeploymentSpec } from '$lib/server/adapters/compose/policy';
import { createBackupArchive, type CreatedBackup } from '$lib/server/adapters/backup/archive';
import { updateOperationStage, completeOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { WorldweaverError } from '$lib/server/core/errors';
import { minecraftImage } from '$lib/server/core/policies/validation';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { minecraftRelease, pinnedPack } from '$lib/server/core/pinned-pack';
import { resolveMissingModUrls } from '$lib/server/adapters/catalogs/modrinth-missing-mods';
import { extractBackupData, previousDataDir, swapShardData, type RestoreRuntime } from '$lib/server/operations/handlers/restore-shard';
import { startWithClientModRetry, containerOutcomeWaiter, containerLogReader, type StartOutcome } from '$lib/server/operations/client-mod-retry';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';

/**
 * UPDATE_SHARD operation handler (WW-084).
 *
 * Flow: validate target version → mandatory pre-update backup → stop →
 * render candidate config in tmp → validate candidate Compose → (reinstall only)
 * reset the installed pack files → atomically publish → start → verify readiness.
 * A failure after the stop puts the previous version back; a server that is only
 * slow to load keeps the new version.
 */
type OutcomeWaiterFactory = (manifest: ShardManifestV1) => () => Promise<StartOutcome>;

export function createUpdateShardHandler(
	root: string,
	registry: DriverRegistry,
	runtime: RestoreRuntime,
	catalogs: Record<CatalogPlatform, Catalog>,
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
			await executeUpdate(db, op, root, registry, runtime, catalogs, options?.readinessTimeoutMs ?? 600_000, options?.resolveMissingMods ?? resolveMissingModUrls, options?.waitOutcome);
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
	runtime: RestoreRuntime,
	catalogs: Record<CatalogPlatform, Catalog>,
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
	const pack = pinnedPack(manifest);
	if (!pack) {
		completeOperation(db, op.id, 'failed', 'Updates need a modpack shard pinned to an exact version');
		return;
	}

	// Stage: validate target version
	let details: { targetVersionId?: unknown; reinstall?: unknown };
	try {
		details = JSON.parse(op.detailsJson) as { targetVersionId?: unknown; reinstall?: unknown };
	} catch {
		details = {};
	}
	const targetVersionId = details.targetVersionId;
	const currentVersionId = pack.versionId;
	if (typeof targetVersionId !== 'string' || targetVersionId.length === 0) {
		completeOperation(db, op.id, 'failed', 'No target version in operation details');
		return;
	}
	const reinstall = details.reinstall === true;
	if (!reinstall && targetVersionId === currentVersionId) {
		completeOperation(db, op.id, 'failed', 'Target version is the currently installed version');
		return;
	}
	if (reinstall && targetVersionId !== currentVersionId) {
		completeOperation(db, op.id, 'failed', 'Only the currently installed version can be reinstalled');
		return;
	}

	assertExtraModsAllowPackUpdate(join(shardRoot, 'data'), manifest);
	updateOperationStage(db, op.id, 'validate-version', 'Verifying target version');
	// The target version is authoritative: its Minecraft version is baked into
	// the modpack version, so it is re-derived here. The mod loader is left to
	// the image, which installs the loader declared in the target pack.
	let targetMinecraftVersion: string;
	try {
		const catalog = catalogs[pack.platform];
		const projectId = (await catalog.resolveProjectId?.(pack.project)) ?? pack.project;
		const versions = await catalog.getVersions(projectId);
		// Withdrawn versions are no update target, but one that is already installed can be installed again.
		const target = versions.find((v) => v.versionId === targetVersionId && (reinstall || !v.archived))
			?? (reinstall ? await catalog.getVersion(targetVersionId, projectId) : undefined);
		if (!target) {
			completeOperation(db, op.id, 'failed', 'Target version does not exist for this modpack');
			return;
		}
		targetMinecraftVersion = minecraftRelease(target.gameVersions) ?? 'LATEST';
	} catch {
		// Catalog unreachable — fail closed; the owner can retry.
		completeOperation(db, op.id, 'failed', 'Could not verify target version with the modpack catalog — try again later');
		return;
	}

	// Resolved before the stop so an unknown driver fails with nothing touched.
	const driver = registry.get(manifest.driver);

	// Stage: stop the shard (update requires a stopped container).
	const composeFile = join(shardRoot, 'compose.yaml');
	const wasRunning = (await runtime.inspect(manifest.runtime.containerName))?.state === 'running';
	const previousFiles = ([['shard.json', 0o640], ['.env', 0o600], ['compose.yaml', 0o640]] as const).map(([name, mode]) => {
		const path = join(shardRoot, name);
		return { path, mode, content: existsSync(path) ? readFileSync(path, 'utf8') : null };
	});
	let backup: CreatedBackup | undefined;
	/** From here on the data directory may differ from the backup. */
	let dataTouched = false;
	let timedOut = false;
	try {
		if (wasRunning) {
			updateOperationStage(db, op.id, 'stop', 'Stopping server');
			await runtime.stop(composeFile, manifest.runtime.projectName, 30);
		}

		// Stage: mandatory pre-update backup (rollback point).
		updateOperationStage(db, op.id, 'backup', 'Creating pre-update backup');
		backup = await createBackupArchive({
			shardRoot,
			manifest,
			consistencyMethod: 'stopped',
			tmpWorkspace: join(root, 'tmp', op.id)
		});

		// Stage: build candidate config in tmp (never touches live files yet).
		// Re-resolved per version: a pack update can add or drop non-redistributable mods.
		const { missingModUrls: installedUrls, previousMissingModUrls: olderUrls, ...game } = manifest.game;
		// Kept so jars of earlier versions are not mistaken for user-added extras before the container removes them.
		const previousMissingModUrls = [...new Set([installedUrls, olderUrls].flatMap((urls) => (Array.isArray(urls) ? urls : [])))];
		const missingModUrls = pack.platform === 'modrinth' ? await resolveMissingMods(targetVersionId) : [];
		const candidateManifest: ShardManifestV1 = {
			...manifest,
			runtime: {
				...manifest.runtime,
				image: minecraftImage(targetMinecraftVersion, manifest.runtime.javaVersion, manifest.runtime.image)
			},
			game: {
				...game,
				[pack.versionField]: targetVersionId,
				version: targetMinecraftVersion,
				...(missingModUrls.length > 0 ? { missingModUrls } : {}),
				...(previousMissingModUrls.length > 0 ? { previousMissingModUrls } : {})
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

		if (reinstall) {
			updateOperationStage(db, op.id, 'reset-pack', 'Removing installed pack files');
			dataTouched = true;
			resetInstalledPack(join(shardRoot, 'data'), manifest);
		}

		// Stage: atomically publish configuration.
		updateOperationStage(db, op.id, 'publish', 'Publishing new configuration');
		writeManifest(shardRoot, candidateManifest);
		writeTextAtomic(join(shardRoot, '.env'), envFile, 0o600);
		writeTextAtomic(composeFile, candidateCompose);

		// Stage: start and verify readiness — only if the shard was running; a stopped shard stays stopped.
		if (wasRunning) {
			updateOperationStage(db, op.id, 'start', 'Starting updated server');
			prepareExtraModsMount(join(shardRoot, 'data'), candidateManifest);
			const waitForOutcome = (waitOutcome ?? ((m) => containerOutcomeWaiter(runtime, m, { readLog: containerLogReader(runtime, m.runtime.containerName), timeoutMs: readinessTimeoutMs })))(candidateManifest);
			let outcome: StartOutcome;
			dataTouched = true;
			if (pack.platform === 'modrinth') {
				// A client-only jar in the new pack version can crash the server while loading; exclude it and retry.
				try {
					({ outcome } = await startWithClientModRetry({
						shardRoot, driver, runtime,
						waitOutcome: waitForOutcome,
						readLog: containerLogReader(runtime, manifest.runtime.containerName),
						onStage: (text) => updateOperationStage(db, op.id, 'start', text)
					}));
				} catch (err) {
					throw new WorldweaverError('READINESS_TIMEOUT', `Updated server did not become ready. ${err instanceof Error ? err.message : String(err)}`);
				}
			} else {
				await runtime.up(composeFile, manifest.runtime.projectName);
				outcome = await waitForOutcome();
				if (outcome === 'exited') {
					throw new WorldweaverError('READINESS_TIMEOUT', 'Updated server did not become ready');
				}
			}
			timedOut = outcome === 'timeout';
		}
	} catch (err) {
		const status = await recoverFailedUpdate();
		const message = (err instanceof Error ? err.message : String(err)).replace(/[.\s]+$/, '');
		throw new WorldweaverError(err instanceof WorldweaverError ? err.code : 'INTERNAL_ERROR', `${message}. ${status}`);
	}

	if (timedOut) {
		// Not rolled back: a big pack can just be slow, and the running server may already be changing the world.
		throw new WorldweaverError('READINESS_TIMEOUT', `The selected version is installed, but the server had not finished loading in time. It was left running. Pre-update backup: ${backup.backupId}`);
	}

	updateOperationStage(db, op.id, 'completed', 'Update complete');
	completeOperation(db, op.id, 'succeeded', !reinstall ? 'Modpack updated' : wasRunning ? 'Modpack reinstalled' : 'Modpack will be reinstalled on the next start');
	writeAuditEvent(db, 'shard.update.succeeded', manifest.slug, {
		shardId: manifest.id,
		previousVersionId: currentVersionId,
		targetVersionId,
		reinstall,
		preUpdateBackupId: backup.backupId,
		previousManifestHash: backup.backupManifest.manifestHash
	});

	/** Put the previous version back and describe what actually happened. Never throws. */
	async function recoverFailedUpdate(): Promise<string> {
		const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '');
		const failedDir = previousDataDir(shardRoot, op.id);
		try {
			updateOperationStage(db, op.id, 'rollback', 'Update failed; restoring the previous version');
			// World before configuration: a crash in between must never leave new-version data under the old version.
			if (dataTouched && backup) {
				// down() times out at the 30s stop grace period, so a hung server must be stopped first.
				await runtime.stop(composeFile, manifest!.runtime.projectName, 30);
				await runtime.down(composeFile, manifest!.runtime.projectName);
				await runtime.assertStopped(manifest!.runtime.containerName);
				const restoredDir = await extractBackupData(db, op.id, root, shardRoot, manifest!, backup.archivePath, backup.backupManifest.sha256);
				swapShardData(join(shardRoot, 'data'), restoredDir, failedDir);
			}
			for (const { path, mode, content } of previousFiles) {
				if (content === null) rmSync(path, { force: true });
				else writeTextAtomic(path, content, mode);
			}
		} catch (error) {
			return `Restoring the previous version also failed: ${reason(error)}. The server was not restarted.`
				+ (backup ? ` Pre-update backup: ${backup.backupId}.` : '')
				+ (existsSync(failedDir) ? ` Data from the failed update: ${failedDir}` : '');
		}
		try {
			rmSync(failedDir, { recursive: true, force: true });
		} catch (error) {
			console.warn(`[update] could not remove ${failedDir}:`, reason(error));
		}

		const restored = dataTouched ? 'The previous version was restored' : 'The previous version was kept';
		if (!wasRunning) return `${restored}.`;
		try {
			await runtime.up(composeFile, manifest!.runtime.projectName);
			return `${restored} and the server was started again.`;
		} catch (error) {
			return `${restored}, but the server could not be started again: ${reason(error)}.`;
		}
	}
}
