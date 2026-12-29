import { error, fail, redirect } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests, readManifest, writeManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { hostTimeZone } from '$lib/server/adapters/compose/render';
import { generateCompose, writeComposeEnvironment } from '$lib/server/adapters/compose/write-shard';
import { assertExtraModsAllowPackUpdate, assertExtraModsReady, listExtraMods, prepareExtraModsMount, trackedExtraMods } from '$lib/server/adapters/filesystem/extra-mods';
import { EXTRA_MODS_TARGET, isModFilename, supportsExtraMods } from '$lib/server/core/extra-mods';
import { withShardAction } from '$lib/server/use-cases/shards/mutation-lock';
import type { Actions, RequestEvent } from './$types';
import { DockerCliRuntime, makePullArgs } from '$lib/server/adapters/runtime/docker-cli';
import { runProcess, spawnProcess } from '$lib/server/adapters/runtime/process-runner';
import { getAppServices } from '$lib/server/composition';
import { type DerivedRuntimeState } from '$lib/server/core/runtime-state';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ServerDriver } from '$lib/server/contracts/server-driver';
import { startWithClientModRetry, containerOutcomeWaiter, containerLogReader, type StartOutcome } from '$lib/server/operations/client-mod-retry';
import { getTerminalTransport, isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { dispatchTerminalCommand } from '$lib/server/terminal/command';
import { ensureTerminalSession, releaseTerminalSession, sendTerminalInput } from '$lib/server/terminal/socket';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { reconcileShards } from '$lib/server/use-cases/shards/reconcile';
import type { InconsistencyReason } from '$lib/server/core/reconcile';
import { WorldweaverError } from '$lib/server/core/errors';
import { isSafeEnvToken, minecraftImage, validateInitMemoryMb, validateJavaVersion, validateMemoryMb, validatePort } from '$lib/server/core/policies/validation';
import { readBackupManifest } from '$lib/server/adapters/backup/archive';
import { shardFamily } from '$lib/server/core/shard';
import { pinnedPack } from '$lib/server/core/pinned-pack';
import {
	claimOperation,
	activeShardWorkerOperation,
	completeOperation,
	createOperation,
	getLatestOperation,
	shardBusyMessage,
	hasPendingBackupOrRestore,
	hasRunningOperation,
	updateOperationStage
} from '$lib/server/adapters/persistence/operation-store';
import { finishStartup, startupProgressMap } from '$lib/server/startup-state';
import { join, dirname } from 'node:path';
import { readCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';

export async function load({ params, isDataRequest, locals }) {
	const root = resolveRoot();
	const scan = scanManifests(root);
	const entry = scan.valid.find(e => e.manifest.id === params.id);

	if (!entry) {
		error(404, 'Shard not found');
	}

	const db = getDatabaseSync(root);
	const latestOperation = getLatestOperation(db, entry.manifest.id);
	const activeStart = latestOperation?.kind === 'START_SHARD' &&
		(latestOperation.status === 'queued' || latestOperation.status === 'running');

	const progress = startupProgressMap.get(entry.manifest.id);
	const startupInProgress = activeStart && progress !== undefined && !progress.done;

	// A process-local task disappears on restart; don't leave the UI stuck on starting.
	if (activeStart && !startupInProgress) {
		completeOperation(db, latestOperation.id, 'failed', 'Startup interrupted by server restart', 'INTERNAL_ERROR');
	}

	const runtimeData = (async () => {
	const runtime = new DockerCliRuntime();
	let runtimeState: DerivedRuntimeState = startupInProgress ? 'starting' : 'stopped';

	if (runtimeState !== 'starting') {
		try {
			const observation = await runtime.inspect(entry.manifest.runtime.containerName);
			if (observation) {
				runtimeState = observation.state === 'running' ? 'running' : 'stopped';
			}
		} catch {
			// Docker unavailable
		}
	} else {
		// Check if startup already completed or failed
		const progress = startupProgressMap.get(entry.manifest.id);
		if (progress?.done) {
			runtimeState = progress.error ? 'stopped' : 'running';
		}
	}

	// Correlate this shard's container labels with its manifest (WW-044).
	// An inconsistent shard is blocked from mutation; the UI shows recovery guidance.
	const report = await reconcileShards(root, db, runtime);
	const inconsistency =
		report.shards.inconsistent.find((i) => i.shardId === entry.manifest.id) ?? null;
	if (inconsistency) runtimeState = 'inconsistent';
	return { runtimeState, inconsistency };
	})();

	const backupOp =
		latestOperation &&
		(latestOperation.kind === 'BACKUP' || latestOperation.kind === 'RESTORE') &&
		(latestOperation.status === 'queued' || latestOperation.status === 'running')
			? { kind: latestOperation.kind, status: latestOperation.status, message: latestOperation.message }
			: null;

	const updateOp =
		latestOperation?.kind === 'UPDATE_SHARD' && latestOperation.status !== 'succeeded'
			? { status: latestOperation.status, message: latestOperation.message }
			: null;

	return {
		ownerId: locals.ownerId,
		terminalTransport: getTerminalTransport(),
		shard: {
			id: entry.manifest.id,
			slug: entry.manifest.slug,
			displayName: entry.manifest.displayName,
			driver: entry.manifest.driver,
			createdAt: entry.manifest.createdAt,
			port: entry.manifest.runtime.ports[0]?.hostPort ?? 0,
			memoryMb: entry.manifest.runtime.resources.memoryMb,
			containerName: entry.manifest.runtime.containerName,
			projectName: entry.manifest.runtime.projectName,
			autoRestart: entry.manifest.runtime.autoRestart === true,
			packVersionId: pinnedPack(entry.manifest)?.versionId ?? null,
			dismissedPackVersionId: entry.manifest.game.dismissedPackVersionId as string | undefined,
			// Modrinth shards expose the pinned pack IDs so the UI can offer updates.
			modrinth:
				entry.manifest.driver === 'minecraft.modrinth'
					? {
							projectId: entry.manifest.game.modpackProjectId as string,
							currentVersionId: entry.manifest.game.modpackVersionId as string,
							minecraftVersion: entry.manifest.game.version as string,
							disabledMods: (entry.manifest.game.disabledMods as string[]) ?? []
						}
					: null
		},
		runtimeData: isDataRequest ? runtimeData : await runtimeData,
		backupOp,
		updateOp,
		startup: startupInProgress
			? { status: 'starting', message: latestOperation.message }
			: latestOperation?.kind === 'START_SHARD' && latestOperation.status === 'failed'
				? { status: 'failed', message: latestOperation.message }
				: null
	};
}

const shardActions = {
	start: async ({ params }: RequestEvent) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const services = getAppServices();
		const driver = services.drivers.get(entry.manifest.driver);
		const composeFile = join(entry.shardRoot, 'compose.yaml');

		// Re-read the manifest on every launch so runtime settings are applied.
		const manifest = readManifest(entry.shardRoot);
		if (!manifest) return fail(400, { message: 'Shard manifest not found' });
		const conflict = await findPortConflict(root, manifest);
		if (conflict) return conflict;
		const spec = driver.createDeployment(manifest, { rconPassword: crypto.randomUUID() });
		prepareExtraModsMount(join(entry.shardRoot, 'data'), manifest);
		if (needsComposeRegeneration(composeFile, spec.image, manifest)) generateCompose(entry.shardRoot, manifest, driver);
		writeComposeEnvironment(entry.shardRoot, spec, manifest.runtime.autoRestart === true);

		const db = getDatabaseSync(root);
		const latestOperation = getLatestOperation(db, entry.manifest.id);
		if (latestOperation?.kind === 'START_SHARD' &&
			(latestOperation.status === 'queued' || latestOperation.status === 'running')) {
			const existing = startupProgressMap.get(entry.manifest.id);
			if (existing && !existing.done) redirect(303, `/shards/${params.id}`);
			completeOperation(db, latestOperation.id, 'failed', 'Startup interrupted by server restart', 'INTERNAL_ERROR');
		}

		const operationId = crypto.randomUUID();
		createOperation(db, operationId, 'START_SHARD', entry.manifest.id, entry.manifest.driver, entry.manifest.slug);
		claimOperation(db, operationId);
		updateOperationStage(db, operationId, 'pulling', 'Pulling Docker images');

		const controller = new AbortController();
		const progress: import('$lib/server/startup-state').StartupProgress = {
			lines: [],
			done: false,
			error: null,
			controller
		};
		startupProgressMap.set(entry.manifest.id, progress);

		void runStart({
			shardId: entry.manifest.id,
			shardSlug: entry.manifest.slug,
			containerName: entry.manifest.runtime.containerName,
			projectName: entry.manifest.runtime.projectName,
			composeFile,
			manifest,
			autoRestart: manifest.runtime.autoRestart === true,
			runtime: new DockerCliRuntime(),
			db,
			operationId,
			progress,
			controller,
			// Modrinth packs may ship client-only jars that crash the server; the start loop excludes them.
			clientModRetry: manifest.driver === 'minecraft.modrinth' ? { shardRoot: entry.shardRoot, driver } : undefined
		});

		return { success: true, runtimeState: 'starting' };
	},

	cancel: async ({ params }) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		// A queued backup/restore cannot run until this startup ends, so never block Cancel on it.
		const inconsistent = await mutationBlocked(entry.manifest, false);
		if (inconsistent) return inconsistent;

		const db = getDatabaseSync(root);
		const operation = getLatestOperation(db, entry.manifest.id);
		if (operation?.kind !== 'START_SHARD' ||
			(operation.status !== 'queued' && operation.status !== 'running')) {
			return fail(409, { message: 'No startup is in progress' });
		}

		updateOperationStage(db, operation.id, 'cancelling', 'Stopping startup');
		const progress = startupProgressMap.get(entry.manifest.id);
		// Only a live runStart observes the abort; otherwise fail the row here.
		if (progress && !progress.done) {
			progress.controller.abort();
		} else {
			completeOperation(db, operation.id, 'failed', 'Startup cancelled', 'CANCELLED');
		}

		return { success: true, runtimeState: 'stopped' };
	},

	setAutoRestart: async ({ params, request }) => {
		const root = resolveRoot();
		const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const data = await request.formData();
		const autoRestart = data.get('autoRestart') === 'on';
		writeManifest(entry.shardRoot, {
			...entry.manifest,
			runtime: { ...entry.manifest.runtime, autoRestart }
		});

		const runtime = new DockerCliRuntime();
		if (await runtime.inspect(entry.manifest.runtime.containerName)) {
			await runtime.updateRestartPolicy(entry.manifest.runtime.containerName, autoRestart);
		}
		return { success: true, autoRestart };
	},

	stop: async ({ params, request }) => {
		const level = Number((await request.formData()).get('level') ?? '1');
		if (![1, 2, 3].includes(level)) return fail(400, { message: 'Invalid stop level' });

		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const services = getAppServices();
		const driver = services.drivers.get(entry.manifest.driver);
		const runtime = new DockerCliRuntime();
		const composeFile = join(entry.shardRoot, 'compose.yaml');

		if (!existsSync(composeFile)) {
			const manifest = readManifest(entry.shardRoot);
			if (manifest) generateCompose(entry.shardRoot, manifest, driver);
		}

		let resultingState: 'running' | 'stopped' = 'stopped';
		try {
			const stopping = { startedAt: (await runtime.inspect(entry.manifest.runtime.containerName))?.startedAt, since: new Date().toISOString() };
			if (level === 1) {
				const cmd = driver.gracefulStopCommand(entry.manifest);
				if (!cmd) {
					await runtime.stop(composeFile, entry.manifest.runtime.projectName, 30);
				} else if (isPtyTerminalEnabled()) {
					await ensureTerminalSession(entry.manifest.id);
					if (!sendTerminalInput(entry.manifest.id, `${cmd}\n`)) throw new Error('PTY terminal is not connected');
					resultingState = await waitForContainerState(
						runtime,
						entry.manifest.runtime.containerName,
						entry.manifest.runtime.autoRestart === true,
						stopping
					);
				} else {
					await runtime.execute(entry.manifest.runtime.containerName, ['rcon-cli', ...cmd.split(' ')]);
					resultingState = await waitForContainerState(
						runtime,
						entry.manifest.runtime.containerName,
						entry.manifest.runtime.autoRestart === true,
						stopping
					);
				}
			} else if (level === 2) {
				if (isPtyTerminalEnabled()) {
					await ensureTerminalSession(entry.manifest.id);
					if (!sendTerminalInput(entry.manifest.id, '\x03')) throw new Error('PTY terminal is not connected');
				} else {
					await runtime.kill(entry.manifest.runtime.containerName, 'SIGINT');
				}
				resultingState = await waitForContainerState(
					runtime,
					entry.manifest.runtime.containerName,
					entry.manifest.runtime.autoRestart === true,
					stopping
				);
			} else {
				await runtime.stop(composeFile, entry.manifest.runtime.projectName, 30);
			}

			const db = getDatabaseSync(root);
			writeAuditEvent(db, 'shard.stop', entry.manifest.slug, { shardId: entry.manifest.id, level });
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to stop' });
		} finally {
			releaseTerminalSession(entry.manifest.id);
		}

		return { success: true, runtimeState: resultingState, terminalReconnect: level !== 3 };
	},

	restart: async ({ params }) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const services = getAppServices();
		const driver = services.drivers.get(entry.manifest.driver);
		const runtime = new DockerCliRuntime();
		const composeFile = join(entry.shardRoot, 'compose.yaml');

		const manifest = readManifest(entry.shardRoot);
		if (manifest) {
			const spec = driver.createDeployment(manifest, { rconPassword: crypto.randomUUID() });
			prepareExtraModsMount(join(entry.shardRoot, 'data'), manifest);
			if (needsComposeRegeneration(composeFile, spec.image, manifest)) generateCompose(entry.shardRoot, manifest, driver);
			writeComposeEnvironment(entry.shardRoot, spec, manifest.runtime.autoRestart === true);
		}

		try {
			if (await runtime.inspect(entry.manifest.runtime.containerName)) {
				await runtime.updateRestartPolicy(entry.manifest.runtime.containerName, manifest?.runtime.autoRestart === true);
			}
			await runtime.stop(composeFile, entry.manifest.runtime.projectName, 30);
			// Ensure data dir is writable by container before restarting
			const dataDir = join(entry.shardRoot, 'data');
			if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o777 });
			await runtime.up(composeFile, entry.manifest.runtime.projectName);
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to restart' });
		}

		return { success: true, runtimeState: 'running' };
	},

	delete: async ({ params, request }) => {
		const data = await request.formData();
		const confirmSlug = data.get('confirmSlug') as string;

		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		if (confirmSlug !== entry.manifest.slug) {
			return fail(400, { message: 'Type the shard slug exactly to confirm deletion' });
		}

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const db = getDatabaseSync(root);
		const operationId = crypto.randomUUID();
		createOperation(db, operationId, 'DELETE_SHARD', entry.manifest.id, shardFamily(entry.manifest.driver), entry.manifest.slug);
		writeAuditEvent(db, 'shard.deleted_to_trash.requested', entry.manifest.slug, {
			shardId: entry.manifest.id
		});

		redirect(303, `/shards`);
	},

	updateJavaVersion: async ({ params, request }) => {
		const result = validateJavaVersion((await request.formData()).get('javaVersion'));
		if (!result.success) return fail(400, { message: result.issues[0]?.message ?? 'Invalid Java version' });

		const root = resolveRoot();
		const entry = scanManifests(root).valid.find((e) => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		if (!entry.manifest.driver.startsWith('minecraft.')) return fail(400, { message: 'Java version is only available for Minecraft shards' });
		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const manifest = readManifest(entry.shardRoot);
		if (!manifest) return fail(400, { message: 'Shard manifest not found' });
		if (!manifest.runtime.image.startsWith('itzg/minecraft-server:')) return fail(400, { message: 'Java selection is unavailable for custom images' });
		const updated: ShardManifestV1 = {
			...manifest,
			runtime: {
				...manifest.runtime,
				javaVersion: result.value!,
				image: minecraftImage(manifest.game.version, result.value!)
			}
		};
		writeManifest(entry.shardRoot, updated);

		const driver = getAppServices().drivers.get(updated.driver);
		const composeFile = join(entry.shardRoot, 'compose.yaml');
		generateCompose(entry.shardRoot, updated, driver);


		writeAuditEvent(getDatabaseSync(root), 'shard.java.updated', updated.slug, {
			shardId: updated.id,
			javaVersion: result.value
		});
		return { success: true, javaVersion: result.value };
	},

	updatePort: async ({ params, request }) => {
		const result = validatePort((await request.formData()).get('port'));
		if (!result.success) return fail(400, { message: result.issues[0]?.message ?? 'Invalid port' });

		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find((e) => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;
		const manifest = readManifest(entry.shardRoot);
		if (!manifest) return fail(400, { message: 'Shard manifest not found' });
		const index = manifest.runtime.ports.findIndex((port) => port.name === 'game');
		if (index < 0) return fail(400, { message: 'Game port is not configured' });
		const latest = getLatestOperation(getDatabaseSync(root), manifest.id);
		if (latest?.kind === 'START_SHARD' && (latest.status === 'queued' || latest.status === 'running')) {
			return fail(409, { message: 'Wait for the shard to finish starting before changing its port' });
		}

		const runtime = new DockerCliRuntime();
		const ports = manifest.runtime.ports.map((port, i) => i === index ? { ...port, hostPort: result.value! } : port);
		const updated: ShardManifestV1 = { ...manifest, runtime: { ...manifest.runtime, ports } };
		writeManifest(entry.shardRoot, updated);
		// Saved only: a running container keeps its old ports/limits until the next Restart.
		generateCompose(entry.shardRoot, updated, getAppServices().drivers.get(updated.driver));
		writeAuditEvent(getDatabaseSync(root), 'shard.port.updated', updated.slug, { shardId: updated.id, port: result.value });
		return { success: true, port: result.value };
	},

	updateMemory: async ({ params, request }) => {
		const data = await request.formData();
		const result = validateMemoryMb(data.get('memoryMb'));
		const initResult = validateInitMemoryMb(data.get('initMemoryMb'), data.get('memoryMb'));
		if (!result.success || !initResult.success) return fail(400, { message: [...result.issues, ...initResult.issues][0]?.message ?? 'Invalid memory allocation' });

		const root = resolveRoot();
		const entry = scanManifests(root).valid.find((e) => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const manifest = readManifest(entry.shardRoot);
		if (!manifest) return fail(400, { message: 'Shard manifest not found' });
		const updated: ShardManifestV1 = {
			...manifest,
			runtime: { ...manifest.runtime, resources: { ...manifest.runtime.resources, memoryMb: result.value!, initMemoryMb: initResult.value! } }
		};
		writeManifest(entry.shardRoot, updated);

		const driver = getAppServices().drivers.get(updated.driver);
		const composeFile = join(entry.shardRoot, 'compose.yaml');
		generateCompose(entry.shardRoot, updated, driver);


		writeAuditEvent(getDatabaseSync(root), 'shard.memory.updated', updated.slug, {
			shardId: updated.id,
			memoryMb: result.value,
			initMemoryMb: initResult.value
		});
		return { success: true, memoryMb: result.value, initMemoryMb: initResult.value };
	},

	update: async ({ params, request }) => {
		const data = await request.formData();
		const targetVersionId = data.get('targetVersionId') as string;
		// Explicit, so a stale tab that still offers the version just installed cannot reinstall it by accident.
		const reinstall = data.get('reinstall') === 'true';

		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		const pack = pinnedPack(entry.manifest);
		if (!pack) {
			return fail(400, { message: 'Updates need a modpack shard pinned to an exact version' });
		}
		if (!targetVersionId) {
			return fail(400, { message: 'Select a target version' });
		}
		if (reinstall !== (targetVersionId === pack.versionId)) {
			return fail(409, { message: 'The installed version has changed. Reload the page and try again' });
		}

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		assertExtraModsAllowPackUpdate(join(entry.shardRoot, 'data'), entry.manifest);
		const db = getDatabaseSync(root);
		const operationId = crypto.randomUUID();
		createOperation(db, operationId, 'UPDATE_SHARD', entry.manifest.id, shardFamily(entry.manifest.driver), entry.manifest.slug);
		db.run('UPDATE operations SET details_json = ? WHERE id = ?', [
			JSON.stringify({ targetVersionId, ...(reinstall ? { reinstall } : {}) }),
			operationId
		]);
		writeAuditEvent(db, 'shard.update.requested', entry.manifest.slug, {
			shardId: entry.manifest.id,
			targetVersionId,
			reinstall
		});

		redirect(303, `/shards/${params.id}`);
	},

	dismissUpdate: async ({ params, request }) => {
		const entry = scanManifests(resolveRoot()).valid.find((e) => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		if (!pinnedPack(entry.manifest)) return fail(400, { message: 'Updates need a modpack shard pinned to an exact version' });
		const versionId = (await request.formData()).get('versionId');
		if (!isSafeEnvToken(versionId)) return fail(400, { message: 'Select a version to dismiss' });

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		writeManifest(entry.shardRoot, { ...entry.manifest, game: { ...entry.manifest.game, dismissedPackVersionId: versionId } });
		return { success: true };
	},

	toggleMod: async ({ params, request }) => {
		const root = resolveRoot();
		const entry = scanManifests(root).valid.find((e) => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		if (entry.manifest.driver !== 'minecraft.modrinth' && entry.manifest.driver !== 'minecraft.curseforge') {
			return fail(400, { message: 'Mods are only manageable for Modrinth and CurseForge shards' });
		}

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		// One or more `filename` fields; each listed mod flips state, then the shard restarts once.
		const data = await request.formData();
		const filenames = [...new Set(data.getAll('filename').map((value) => String(value).trim()))];
		if (filenames.length === 0 || filenames.length > 1000 || !filenames.every(isModFilename)) {
			return fail(400, { message: 'Invalid mod filename' });
		}
		const dataDir = join(entry.shardRoot, 'data');
		const extraNames = new Set([...listExtraMods(dataDir), ...trackedExtraMods(dataDir, entry.manifest)].map((name) => name.toLowerCase()));
		if (filenames.some((filename) => extraNames.has(filename.toLowerCase()))) {
			return fail(409, { message: 'Use the extra mods list to remove this mod' });
		}

		const manifest = readManifest(entry.shardRoot);
		if (!manifest) return fail(400, { message: 'Shard manifest not found' });

		let next = Array.isArray(manifest.game.disabledMods)
			? (manifest.game.disabledMods as string[]).filter((p) => typeof p === 'string')
			: [];

		// Disable renames the jar (loaders skip non-.jar names) and records the
		// path so the image's missing-file check ignores it on the next start;
		// enable moves it back and clears the entry.
		const modsDir = join(entry.shardRoot, 'data', 'mods');
		const toggled: { filename: string; disabled: boolean }[] = [];
		let moveError: string | null = null;
		for (const filename of filenames) {
			const pathEntry = `mods/${filename}`;
			const wasDisabled = next.includes(pathEntry);
			const jarPath = join(modsDir, filename);
			const renamedPath = join(modsDir, `${filename}.disabled`);
			try {
				if (wasDisabled) {
					if (existsSync(renamedPath)) renameSync(renamedPath, jarPath);
				} else if (existsSync(jarPath)) {
					renameSync(jarPath, renamedPath);
				}
			} catch (err) {
				// Stop here but still record the mods already moved so the manifest matches the disk.
				moveError = err instanceof Error ? err.message : 'Could not move mod file';
				break;
			}
			next = wasDisabled ? next.filter((p) => p !== pathEntry) : [...next, pathEntry];
			toggled.push({ filename, disabled: !wasDisabled });
		}
		if (toggled.length === 0) return fail(500, { message: moveError ?? 'Could not move mod file' });

		const updated: ShardManifestV1 = { ...manifest, game: { ...manifest.game, disabledMods: next } };
		writeManifest(entry.shardRoot, updated);

		const services = getAppServices();
		const driver = services.drivers.get(manifest.driver);
		const composeFile = join(entry.shardRoot, 'compose.yaml');
		const spec = driver.createDeployment(updated, { rconPassword: crypto.randomUUID() });
		assertExtraModsReady(dataDir, updated);
		if (needsComposeRegeneration(composeFile, spec.image, updated)) generateCompose(entry.shardRoot, updated, driver);
		writeComposeEnvironment(entry.shardRoot, spec, updated.runtime.autoRestart === true);

		const db = getDatabaseSync(root);
		for (const { filename, disabled } of toggled) {
			writeAuditEvent(db, 'shard.mod.toggled', entry.manifest.slug, { shardId: entry.manifest.id, filename, disabled });
		}
		if (moveError) return fail(500, { message: `${moveError} (${toggled.length} of ${filenames.length} mods changed)` });

		// Env changes only reach the container on recreate — restart to apply now.
		const runtime = new DockerCliRuntime();
		let restarted = false;
		try {
			if ((await runtime.inspect(entry.manifest.runtime.containerName))?.state === 'running') {
				await runtime.stop(composeFile, entry.manifest.runtime.projectName, 30);
				const dataDir = join(entry.shardRoot, 'data');
				if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o777 });
				prepareExtraModsMount(dataDir, updated);
				await runtime.up(composeFile, entry.manifest.runtime.projectName);
				restarted = true;
			}
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to restart server' });
		}

		return { success: true, filename: toggled[0].filename, disabled: toggled[0].disabled, changed: toggled.length, restarted };
	},

	command: async ({ params, request }) => {
		const data = await request.formData();
		const command = data.get('command') as string;
		if (!command || command.length > 256) {
			return fail(400, { message: 'Command must be 1-256 characters' });
		}

		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		try {
			if (isPtyTerminalEnabled()) await ensureTerminalSession(entry.manifest.id);

			const result = await dispatchTerminalCommand(
				getTerminalTransport(),
				command,
				(input) => sendTerminalInput(entry.manifest.id, input),
				async () => {
					const runtime = new DockerCliRuntime();
					return runtime.execute(entry.manifest.runtime.containerName, ['rcon-cli', command]);
				}
			);
			if (!result.accepted) return fail(409, { message: 'PTY terminal is not connected' });

			const db = getDatabaseSync(root);
			writeAuditEvent(db, 'shard.command', entry.manifest.slug, { shardId: entry.manifest.id, command });
			return { success: true, output: result.output };
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Command failed' });
		} finally {
			releaseTerminalSession(entry.manifest.id);
		}
	},

	backup: async ({ params }) => {
		const root = resolveRoot();
		const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const db = getDatabaseSync(root);
		if (hasRunningOperation(db, entry.manifest.id)) return fail(409, { message: 'Wait for the current shard operation to finish' });
		const operationId = crypto.randomUUID();
		createOperation(db, operationId, 'BACKUP', entry.manifest.id, shardFamily(entry.manifest.driver), entry.manifest.slug);
		writeAuditEvent(db, 'shard.backup.requested', entry.manifest.slug, { shardId: entry.manifest.id });
		return { success: true, operationId };
	},

	restore: async ({ params, request }) => {
		const data = await request.formData();
		const backupId = String(data.get('backupId') ?? '');
		const slug = String(data.get('slug') ?? '').trim();
		if (!backupId) return fail(400, { message: 'Missing backup id' });
		if (data.get('confirm') !== 'on') return fail(400, { message: 'Confirm the irreversible restore' });

		const root = resolveRoot();
		const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		if (slug !== entry.manifest.slug) {
			return fail(400, { message: 'Type the shard slug exactly to restore' });
		}

		const inconsistent = await mutationBlocked(entry.manifest);
		if (inconsistent) return inconsistent;

		const backupManifest = readBackupManifest(join(entry.shardRoot, 'backups'), backupId);
		if (!backupManifest) return fail(400, { message: 'Backup not found or invalid' });
		if (backupManifest.shardId !== entry.manifest.id) {
			return fail(400, { message: 'Backup belongs to a different shard' });
		}

		const db = getDatabaseSync(root);
		if (hasRunningOperation(db, entry.manifest.id)) return fail(409, { message: 'Wait for the current shard operation to finish' });
		const operationId = crypto.randomUUID();
		createOperation(db, operationId, 'RESTORE', entry.manifest.id, shardFamily(entry.manifest.driver), entry.manifest.slug);
		db.run('UPDATE operations SET details_json = ? WHERE id = ?', [JSON.stringify({ backupId }), operationId]);
		writeAuditEvent(db, 'shard.restore.requested', entry.manifest.slug, { shardId: entry.manifest.id, backupId });
		return { success: true, operationId };
	}
} satisfies Actions;

function guardedAction<T>(action: (event: RequestEvent) => Promise<T>) {
	return async (event: RequestEvent) => {
		try { return await withShardAction(event.params.id, () => action(event)); }
		catch (err) {
			if (err instanceof WorldweaverError) return fail(409, err.toSafe());
			throw err;
		}
	};
}

export const actions = {
	...shardActions,
	start: guardedAction(shardActions.start),
	cancel: guardedAction(shardActions.cancel),
	command: guardedAction(shardActions.command),
	stop: guardedAction(shardActions.stop),
	restart: guardedAction(shardActions.restart),
	setAutoRestart: guardedAction(shardActions.setAutoRestart),
	delete: guardedAction(shardActions.delete),
	updateJavaVersion: guardedAction(shardActions.updateJavaVersion),
	updatePort: guardedAction(shardActions.updatePort),
	updateMemory: guardedAction(shardActions.updateMemory),
	update: guardedAction(shardActions.update),
	dismissUpdate: guardedAction(shardActions.dismissUpdate),
	toggleMod: guardedAction(shardActions.toggleMod),
	backup: guardedAction(shardActions.backup),
	restore: guardedAction(shardActions.restore)
};

/**
 * WW-044: mutations are blocked while a shard's container labels disagree
 * with its manifest (or a duplicate container exists). Returns a fail()
 * response when blocked, null when safe to proceed.
 */
async function mutationBlocked(manifest: ShardManifestV1, checkWorkerOperations = true): Promise<ReturnType<typeof fail> | null> {
	try {
		getAppServices().mutationLocks.assertAvailable(manifest.id);
	} catch (err) {
		if (err instanceof WorldweaverError && err.code === 'SHARD_BUSY') {
			return fail(409, { message: 'Another shard operation is in progress' });
		}
		throw err;
	}
	const root = resolveRoot();
	const busy = checkWorkerOperations && activeShardWorkerOperation(getDatabaseSync(root), manifest.id);
	if (busy) return fail(409, { message: shardBusyMessage(busy) });
	const report = await reconcileShards(root, getDatabaseSync(root), new DockerCliRuntime());
	const inconsistency = report.shards.inconsistent.find((i) => i.shardId === manifest.id);
	if (!inconsistency) return null;

	return fail(409, {
		message:
			'Shard is inconsistent with its container labels; mutations are blocked. ' +
			'Inspect the container (docker inspect) and repair the labels or the manifest first.'
	});
}

interface StartRun {
	shardId: string;
	shardSlug: string;
	containerName: string;
	projectName: string;
	composeFile: string;
	autoRestart: boolean;
	runtime: DockerCliRuntime;
	db: ReturnType<typeof getDatabaseSync>;
	operationId: string;
	progress: import('$lib/server/startup-state').StartupProgress;
	controller: AbortController;
	manifest: ShardManifestV1;
	clientModRetry?: { shardRoot: string; driver: ServerDriver };
}

/** Write a line to the shared progress buffer and update the DB stage. */
function writeProgress(progress: StartRun['progress'], db: ReturnType<typeof getDatabaseSync>, operationId: string, stage: string, msg: string): void {
	progress.lines.push(msg);
	updateOperationStage(db, operationId, stage, msg);
}

async function runStart(task: StartRun): Promise<void> {
	try {
		// Docker calls after the claim live here so any failure fails the operation.
		if (await task.runtime.inspect(task.containerName)) {
			await task.runtime.updateRestartPolicy(task.containerName, task.autoRestart);
		}

		// Ensure data dir is writable by container UID 1000; mkdir's mode is masked by umask and
		// ignored for existing dirs, so chmod explicitly.
		const dataDir = join(dirname(task.composeFile), 'data');
		mkdirSync(dataDir, { recursive: true });
		try {
			chmodSync(dataDir, 0o777);
		} catch {
			// EPERM: owned by another UID (the game's), which can already write it.
		}

		// Phase 1: Pull images
		writeProgress(task.progress, task.db, task.operationId, 'pulling', 'Pulling Docker images...');
		const pullArgs = makePullArgs(task.composeFile, task.projectName);
		const pullStream = spawnProcess({
			executable: 'docker',
			args: pullArgs,
			signal: task.controller.signal
		});
		const pullReader = pullStream.getReader();
		while (true) {
			const { done, value } = await pullReader.read();
			if (done) break;
			const text = new TextDecoder().decode(value);
			for (const line of text.split('\n')) {
				if (line.trim()) task.progress.lines.push(line.trim());
			}
		}
		pullReader.releaseLock();

		// Phase 2: Start container
		writeProgress(task.progress, task.db, task.operationId, 'starting', 'Starting Docker container');
		const readLog = containerLogReader(task.runtime, task.containerName);
		const waitOutcome = containerOutcomeWaiter(task.runtime, task.manifest, { readLog, signal: task.controller.signal, timeoutMs: Number(process.env.WORLDWEAVER_START_READINESS_TIMEOUT_MS) || undefined });
		let outcome: StartOutcome;
		if (task.clientModRetry) {
			({ outcome } = await startWithClientModRetry({
				...task.clientModRetry, runtime: task.runtime, signal: task.controller.signal, waitOutcome, readLog,
				onStage: (text) => writeProgress(task.progress, task.db, task.operationId, 'excluding-client-mod', text)
			}));
		} else {
			await task.runtime.up(task.composeFile, task.projectName, task.controller.signal);
			writeProgress(task.progress, task.db, task.operationId, 'waiting', 'Waiting for Minecraft to finish loading');
			outcome = await waitOutcome();
			if (outcome === 'exited') {
				const last = (await readLog()).trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 500);
				throw new Error(`Minecraft failed to start. Last log: ${last}`);
			}
		}
		const message = outcome === 'ready' ? 'Minecraft server is running' : 'Server started; Minecraft is still loading';
		completeOperation(task.db, task.operationId, 'succeeded', message);
		writeAuditEvent(task.db, 'shard.start', task.shardSlug, { shardId: task.shardId });
		writeProgress(task.progress, task.db, task.operationId, 'running', message);
		finishStartup(task.shardId, task.progress);
	} catch (err) {
		if (task.controller.signal.aborted) {
			try {
				await task.runtime.down(task.composeFile, task.projectName);
			} catch (cleanupError) {
				console.error(`[shard.start] cleanup failed for ${task.shardSlug}`, cleanupError);
			}
			completeOperation(task.db, task.operationId, 'failed', 'Startup cancelled', 'CANCELLED');
			task.progress.error = 'Startup cancelled';
		} else {
			const message = err instanceof Error ? err.message : String(err);
			console.error(`[shard.start] ${task.shardSlug}`, err);
			completeOperation(task.db, task.operationId, 'failed', message, 'DOCKER_COMMAND_FAILED');
			writeAuditEvent(task.db, 'operation.failed', task.shardSlug, {
				operationId: task.operationId,
				stage: 'start-container',
				error: message
			});
			task.progress.error = message;
		}
		task.progress.lines.push(`[error] ${task.progress.error}`);
		finishStartup(task.shardId, task.progress);
	}
}

async function waitForContainerState(
	runtime: DockerCliRuntime,
	containerName: string,
	autoRestart: boolean,
	stopping: { startedAt?: string; since: string }
): Promise<'running' | 'stopped'> {
	const deadline = Date.now() + 90_000;
	// Stop actions are only enabled from running; treat the command as the
	// transition trigger even if Docker reports stopped before our first poll.
	let sawRunning = true;
	let sawStopped = false;
	const readLog = containerLogReader(runtime, containerName, stopping.since);
	let savedAt: number | undefined;
	let signalled = false;

	while (Date.now() < deadline) {
		const observation = await runtime.inspect(containerName);
		if (observation?.state === 'running') {
			// A new start time means it already restarted between two polls.
			if (autoRestart && (sawStopped || observation.startedAt !== stopping.startedAt)) return 'running';
			sawRunning = true;
			// Some modpacks leave a thread that keeps Java alive long after the world is saved; SIGTERM ends Java cleanly.
			if (savedAt === undefined) {
				if (/Stopping server[\s\S]*All dimensions are saved/.test(await readLog().catch(() => ''))) savedAt = Date.now();
			} else if (!signalled && Date.now() - savedAt >= 10_000) {
				signalled = true;
				await runtime.execute(containerName, ['pkill', '-TERM', '-x', 'java']).catch(() => {}); // on failure, keep waiting
			}
		} else if (sawRunning) {
			sawStopped = true;
			if (!autoRestart) return 'stopped';
		}
		await new Promise(resolve => setTimeout(resolve, 500));
	}

	throw new Error(autoRestart
		? 'Container did not restart within 90 seconds'
		: 'Container did not stop within 90 seconds');
}

/** A running shard that publishes one of this shard's host ports; starting would fail with "port is already allocated". */
async function findPortConflict(root: string, manifest: ShardManifestV1) {
	const mine = new Set(manifest.runtime.ports.map((p) => p.hostPort));
	const runtime = new DockerCliRuntime();
	for (const { manifest: other } of scanManifests(root).valid) {
		if (other.id === manifest.id || !other.runtime.ports.some((p) => mine.has(p.hostPort))) continue;
		const port = other.runtime.ports.find((p) => mine.has(p.hostPort))!.hostPort;
		if ((await runtime.inspect(other.runtime.containerName))?.state === 'running') {
			return fail(409, { message: `${other.displayName} is already running on port ${port}.`, portConflict: { id: other.id, name: other.displayName, port } });
		}
	}
	return null;
}

function needsComposeRegeneration(composeFile: string, expectedImage: string, manifest: ShardManifestV1): boolean {
	if (!existsSync(composeFile)) return true;
	try {
		const compose = readFileSync(composeFile, 'utf8');
		const envFile = join(dirname(composeFile), '.env');
		// Absolute paths go stale when the workspace moves (e.g. the shards/ -> servers/ migration).
		const hasCurrentPaths = compose.includes(`env_file: ${envFile}\n`) && compose.includes(`- ${join(dirname(composeFile), 'data')}:`);
		const env = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
		const rconEnabled = /(^|\n)ENABLE_RCON=true(\n|$)/.test(env);
		const rconDisabled = /(^|\n)ENABLE_RCON=false(\n|$)/.test(env);
		const stdinEnabled = compose.includes('stdin_open: true') && compose.includes('tty: true');
		const hasKillCapability = compose.includes('      - KILL\n');
		const hasReliableDns = compose.includes('dns:\n      - 1.1.1.1\n      - 8.8.8.8');
		const hasCurseforgeSecret = compose.includes('CF_API_KEY_FILE: /run/secrets/cf_api_key');
		const needsCurseforgeSecret = manifest.driver === 'minecraft.curseforge' && Boolean(readCurseforgeApiKey());
		return !compose.includes(`image: ${expectedImage}`) ||
			compose.includes(`target: ${EXTRA_MODS_TARGET}\n`) !== supportsExtraMods(manifest) ||
			!compose.includes('WORLDWEAVER_RESTART_POLICY') ||
			!hasCurrentPaths ||
			!compose.includes('mem_limit:') ||
			!hasKillCapability ||
			!hasReliableDns ||
			!compose.includes(`TZ: ${hostTimeZone()}\n`) ||
			hasCurseforgeSecret !== needsCurseforgeSecret ||
			(isPtyTerminalEnabled() ? !stdinEnabled || !rconDisabled : stdinEnabled || !rconEnabled);
	} catch {
		return true;
	}
}
