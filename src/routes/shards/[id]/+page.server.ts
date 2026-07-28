import { error, fail, redirect } from '@sveltejs/kit';
import { getDatabaseSync, closeDatabase } from '$lib/server/adapters/persistence/database';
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
import { updateOperationStage, completeOperation, createOperation } from '$lib/server/adapters/persistence/operation-store';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

export async function load({ params }) {
	const root = resolveRoot();
	const scan = scanManifests(root);
	const entry = scan.valid.find(e => e.manifest.id === params.id);

	if (!entry) {
		error(404, 'Shard not found');
	}

	const runtime = new DockerCliRuntime();
	let runtimeState: DerivedRuntimeState = 'stopped';
	let stats: { cpuPercent: number; memoryMb: number; memoryPercent: number } | null = null;

	try {
		const observation = await runtime.inspect(entry.manifest.runtime.containerName);
		if (observation) {
			runtimeState = observation.state === 'running' ? 'running' : 'stopped';
		}
	} catch {
		// Docker unavailable
	}

	try {
		stats = await runtime.currentStats(entry.manifest.runtime.containerName);
	} catch {
		// Stats unavailable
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
		stats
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

		try {
			await runtime.up(composeFile, entry.manifest.runtime.projectName);
			const db = getDatabaseSync(root);
			writeAuditEvent(db, 'shard.start', entry.manifest.slug, { shardId: entry.manifest.id });
			redirect(303, `/shards/${params.id}`);
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to start' });
		}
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
			redirect(303, `/shards/${params.id}`);
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to stop' });
		}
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
			redirect(303, `/shards/${params.id}`);
		} catch (err) {
			return fail(500, { message: err instanceof Error ? err.message : 'Failed to restart' });
		}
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
