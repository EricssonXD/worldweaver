import { error, fail, redirect } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests, readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { writeTextAtomic } from '$lib/server/adapters/filesystem/atomic';
import { renderCompose } from '$lib/server/adapters/compose/render';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { getAppServices } from '$lib/server/composition';
import type { DerivedRuntimeState } from '$lib/server/core/runtime-state';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ServerDriver } from '$lib/server/contracts/server-driver';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import {
	claimOperation,
	completeOperation,
	createOperation,
	getLatestOperation,
	updateOperationStage
} from '$lib/server/adapters/persistence/operation-store';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

interface StartTask {
	operationId: string;
	controller: AbortController;
	composeFile: string;
	projectName: string;
}

const startTasks = new Map<string, StartTask>();

export async function load({ params }) {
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

	const startupInProgress = activeStart && startTasks.has(entry.manifest.id);

	// A process-local task disappears on restart; don't leave the UI stuck on starting.
	if (activeStart && !startupInProgress) {
		completeOperation(db, latestOperation.id, 'failed', 'Startup interrupted by server restart', 'INTERNAL_ERROR');
	}

	const runtime = new DockerCliRuntime();
	let runtimeState: DerivedRuntimeState = startupInProgress ? 'starting' : 'stopped';
	let stats: { cpuPercent: number; memoryMb: number; memoryPercent: number } | null = null;

	if (runtimeState !== 'starting') {
		try {
			const observation = await runtime.inspect(entry.manifest.runtime.containerName);
			if (observation) {
				runtimeState = observation.state === 'running' ? 'running' : 'stopped';
			}
		} catch {
			// Docker unavailable
		}
	}

	if (runtimeState === 'running') {
		try {
			stats = await runtime.currentStats(entry.manifest.runtime.containerName);
		} catch {
			// Stats unavailable
		}
	}

	return {
		shard: {
			id: entry.manifest.id,
			slug: entry.manifest.slug,
			displayName: entry.manifest.displayName,
			driver: entry.manifest.driver,
			createdAt: entry.manifest.createdAt,
			port: entry.manifest.runtime.ports[0]?.hostPort ?? 0,
			containerName: entry.manifest.runtime.containerName,
			projectName: entry.manifest.runtime.projectName,
		},
		runtimeState,
		stats,
		startup: startupInProgress
			? { status: 'starting', message: latestOperation.message }
			: latestOperation?.kind === 'START_SHARD' && latestOperation.status === 'failed'
				? { status: 'failed', message: latestOperation.message }
				: null
	};
}

export const actions = {
	start: async ({ params }) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const services = getAppServices();
		const driver = services.drivers.get(entry.manifest.driver);
		const runtime = new DockerCliRuntime();
		const composeFile = join(entry.shardRoot, 'compose.yaml');

		// Generate compose.yaml on the fly if missing (e.g. created via UI without worker)
		if (!existsSync(composeFile)) {
			const manifest = readManifest(entry.shardRoot);
			if (!manifest) return fail(400, { message: 'Shard manifest not found' });

			const rconPassword = crypto.randomUUID();
			const spec = driver.createDeployment(manifest, { rconPassword });
			const composeYaml = renderCompose({
				manifest,
				spec,
				workspacePath: entry.shardRoot,
				dataPath: join(entry.shardRoot, 'data'),
				envFilePath: join(entry.shardRoot, '.env')
			});
			writeTextAtomic(composeFile, composeYaml);

			const envLines = Object.entries(spec.environment).map(([k, v]) => `${k}=${v}`);
			writeTextAtomic(join(entry.shardRoot, '.env'), envLines.join('\n') + '\n', 0o600);
		}

		const db = getDatabaseSync(root);
		const latestOperation = getLatestOperation(db, entry.manifest.id);
		if (latestOperation?.kind === 'START_SHARD' &&
			(latestOperation.status === 'queued' || latestOperation.status === 'running')) {
			if (startTasks.has(entry.manifest.id)) redirect(303, `/shards/${params.id}`);
			completeOperation(db, latestOperation.id, 'failed', 'Startup interrupted by server restart', 'INTERNAL_ERROR');
		}

		const operationId = crypto.randomUUID();
		createOperation(db, operationId, 'START_SHARD', entry.manifest.id, entry.manifest.driver, entry.manifest.slug);
		claimOperation(db, operationId);
		updateOperationStage(db, operationId, 'starting', 'Starting Docker container');

		const controller = new AbortController();
		startTasks.set(entry.manifest.id, {
			operationId,
			controller,
			composeFile,
			projectName: entry.manifest.runtime.projectName
		});
		void runStart({
			shardId: entry.manifest.id,
			shardSlug: entry.manifest.slug,
			containerName: entry.manifest.runtime.containerName,
			runtime,
			db,
			operationId,
			controller,
			composeFile,
			projectName: entry.manifest.runtime.projectName
		});

		redirect(303, `/shards/${params.id}`);
	},

	cancel: async ({ params }) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const db = getDatabaseSync(root);
		const operation = getLatestOperation(db, entry.manifest.id);
		if (operation?.kind !== 'START_SHARD' ||
			(operation.status !== 'queued' && operation.status !== 'running')) {
			return fail(409, { message: 'No startup is in progress' });
		}

		updateOperationStage(db, operation.id, 'cancelling', 'Stopping startup');
		const task = startTasks.get(entry.manifest.id);
		if (task) {
			task.controller.abort();
		} else {
			completeOperation(db, operation.id, 'failed', 'Startup cancelled', 'CANCELLED');
		}

		redirect(303, `/shards/${params.id}`);
	},

	stop: async ({ params }) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const services = getAppServices();
		const driver = services.drivers.get(entry.manifest.driver);
		const runtime = new DockerCliRuntime();
		const composeFile = join(entry.shardRoot, 'compose.yaml');

		if (!existsSync(composeFile)) {
			const manifest = readManifest(entry.shardRoot);
			if (manifest) generateCompose(entry.shardRoot, manifest, driver);
		}

		try {
			const cmd = driver.gracefulStopCommand(entry.manifest);
			if (cmd) {
				try {
					await runtime.execute(entry.manifest.runtime.containerName, cmd.split(' '));
				} catch {
					// Container may already be stopped — continue
				}
			}
			await runtime.stop(composeFile, entry.manifest.runtime.projectName, 30);
			const db = getDatabaseSync(root);
			writeAuditEvent(db, 'shard.stop', entry.manifest.slug, { shardId: entry.manifest.id });
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to stop' });
		}

		redirect(303, `/shards/${params.id}`);
	},

	restart: async ({ params }) => {
		const root = resolveRoot();
		const scan = scanManifests(root);
		const entry = scan.valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const services = getAppServices();
		const driver = services.drivers.get(entry.manifest.driver);
		const runtime = new DockerCliRuntime();
		const composeFile = join(entry.shardRoot, 'compose.yaml');

		if (!existsSync(composeFile)) {
			const manifest = readManifest(entry.shardRoot);
			if (manifest) generateCompose(entry.shardRoot, manifest, driver);
		}

		try {
			await runtime.stop(composeFile, entry.manifest.runtime.projectName, 30);
			await runtime.up(composeFile, entry.manifest.runtime.projectName);
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to restart' });
		}

		redirect(303, `/shards/${params.id}`);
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

		const runtime = new DockerCliRuntime();

		try {
			const result = await runtime.execute(entry.manifest.runtime.containerName, ['rcon-cli', command]);
			const db = getDatabaseSync(root);
			writeAuditEvent(db, 'shard.command', entry.manifest.slug, { shardId: entry.manifest.id, command });
			return { success: true, output: result.stdout || result.stderr };
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Command failed' });
		}
	}
};

interface StartRun extends StartTask {
	shardId: string;
	shardSlug: string;
	containerName: string;
	runtime: DockerCliRuntime;
	db: ReturnType<typeof getDatabaseSync>;
}

async function runStart(task: StartRun): Promise<void> {
	try {
		updateOperationStage(task.db, task.operationId, 'starting', 'Starting Docker container');
		await task.runtime.up(task.composeFile, task.projectName, task.controller.signal);
		updateOperationStage(task.db, task.operationId, 'waiting', 'Waiting for Minecraft container');

		const deadline = Date.now() + 120_000;
		while (Date.now() < deadline) {
			if (task.controller.signal.aborted) throw new Error('Startup cancelled');
			const observation = await task.runtime.inspect(task.containerName);
			if (observation?.state === 'running') {
				completeOperation(task.db, task.operationId, 'succeeded', 'Minecraft server is running');
				writeAuditEvent(task.db, 'shard.start', task.shardSlug, { shardId: task.shardId });
				return;
			}
			await new Promise(resolve => setTimeout(resolve, 1000));
		}

		throw new Error('Minecraft container did not become ready within 120 seconds');
	} catch (err) {
		if (task.controller.signal.aborted) {
			try {
				await task.runtime.down(task.composeFile, task.projectName);
			} catch (cleanupError) {
				console.error(`[shard.start] cleanup failed for ${task.shardSlug}`, cleanupError);
			}
			completeOperation(task.db, task.operationId, 'failed', 'Startup cancelled', 'CANCELLED');
		} else {
			const message = err instanceof Error ? err.message : String(err);
			console.error(`[shard.start] ${task.shardSlug}`, err);
			completeOperation(task.db, task.operationId, 'failed', message, 'DOCKER_COMMAND_FAILED');
			writeAuditEvent(task.db, 'operation.failed', task.shardSlug, {
				operationId: task.operationId,
				stage: 'start-container',
				error: message
			});
		}
	} finally {
		startTasks.delete(task.shardId);
	}
}

function generateCompose(shardRoot: string, manifest: ShardManifestV1, driver: ServerDriver): void {
	const rconPassword = crypto.randomUUID();
	const spec = driver.createDeployment(manifest, { rconPassword });
	const composeYaml = renderCompose({
		manifest,
		spec,
		workspacePath: shardRoot,
		dataPath: join(shardRoot, 'data'),
		envFilePath: join(shardRoot, '.env')
	});
	writeTextAtomic(join(shardRoot, 'compose.yaml'), composeYaml);
	const envLines = Object.entries(spec.environment).map(([k, v]) => `${k}=${v}`);
	writeTextAtomic(join(shardRoot, '.env'), envLines.join('\n') + '\n', 0o600);
}
