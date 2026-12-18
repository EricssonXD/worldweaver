import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanManifests, readManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { prepareExtraModsMount } from '$lib/server/adapters/filesystem/extra-mods';
import { generateCompose } from '$lib/server/adapters/compose/write-shard';
import { activeShardWorkerOperation } from '$lib/server/adapters/persistence/operation-store';
import { withShardAction } from './mutation-lock';
import type { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import type { ServerDriver } from '$lib/server/contracts/server-driver';
import type { Database } from 'bun:sqlite';

export interface TimeZoneApplyResult {
	restarted: string[];
	/** Busy shards; they pick the zone up on their next start (compose is re-rendered when TZ differs). */
	skipped: string[];
	failed: { name: string; message: string }[];
}

/** Rewrite each shard's compose with `timeZone` and recreate the ones that are running. Stopped shards just get the new file. */
export async function applyTimeZoneToShards(options: {
	root: string;
	timeZone: string;
	db: Database;
	runtime: DockerCliRuntime;
	driverFor: (name: string) => ServerDriver;
}): Promise<TimeZoneApplyResult> {
	const { root, timeZone, db, runtime, driverFor } = options;
	const result: TimeZoneApplyResult = { restarted: [], skipped: [], failed: [] };

	await Promise.all(scanManifests(root).valid.map(async ({ manifest: listed, shardRoot }) => {
		const name = listed.displayName;
		const composeFile = join(shardRoot, 'compose.yaml');
		try {
			if (existsSync(composeFile) && readFileSync(composeFile, 'utf8').includes(`TZ: ${timeZone}\n`)) return;
			if (activeShardWorkerOperation(db, listed.id)) { result.skipped.push(name); return; }
			await withShardAction(listed.id, async () => {
				const manifest = readManifest(shardRoot);
				if (!manifest) throw new Error('Manifest is unreadable');
				const dataDir = join(shardRoot, 'data');
				if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o777 });
				prepareExtraModsMount(dataDir, manifest);
				generateCompose(shardRoot, manifest, driverFor(manifest.driver));
				if ((await runtime.inspect(manifest.runtime.containerName))?.state !== 'running') return;
				await runtime.stop(composeFile, manifest.runtime.projectName, 30);
				await runtime.up(composeFile, manifest.runtime.projectName);
				result.restarted.push(name);
			});
		} catch (error) {
			result.failed.push({ name, message: error instanceof Error ? error.message : 'Failed to apply timezone' });
		}
	}));

	return result;
}
