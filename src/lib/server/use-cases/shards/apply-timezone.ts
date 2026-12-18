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
	/** Running shards left running; they pick the zone up on their next start or restart. */
	deferred: string[];
	/** Busy shards; they pick the zone up on their next start (compose is re-rendered when TZ differs). */
	skipped: string[];
	failed: { name: string; message: string }[];
}

export interface RunningShardTimeZone {
	id: string;
	name: string;
	/** Current TZ line in compose.yaml, or null if absent/unreadable. */
	timeZone: string | null;
	busy: boolean;
}

export function readComposeTimeZone(composeFile: string): string | null {
	try {
		if (!existsSync(composeFile)) return null;
		return readFileSync(composeFile, 'utf8').match(/^\s+TZ:\s*(\S+)\s*$/m)?.[1] ?? null;
	} catch {
		return null;
	}
}

/** Running shards and the timezone currently written to each one's compose.yaml. */
export async function listRunningShardsWithTimeZone(options: {
	root: string;
	db: Database;
	runtime: DockerCliRuntime;
}): Promise<RunningShardTimeZone[]> {
	const { root, db, runtime } = options;
	const entries = await Promise.all(scanManifests(root).valid.map(async ({ manifest, shardRoot }) => {
		try {
			if ((await runtime.inspect(manifest.runtime.containerName))?.state !== 'running') return null;
		} catch {
			return null;
		}
		return {
			id: manifest.id,
			name: manifest.displayName,
			timeZone: readComposeTimeZone(join(shardRoot, 'compose.yaml')),
			busy: Boolean(activeShardWorkerOperation(db, manifest.id))
		};
	}));
	return entries.filter((entry): entry is RunningShardTimeZone => entry !== null);
}

/**
 * Apply `timeZone` to shards whose compose TZ differs.
 * Stopped shards always get an updated compose file. Running shards are only recreated when
 * `restartRunning` is true; otherwise they are left untouched and reported in `deferred` so they
 * stay marked as pending restart and pick up the new zone on their next start or restart.
 */
export async function applyTimeZoneToShards(options: {
	root: string;
	timeZone: string;
	db: Database;
	runtime: DockerCliRuntime;
	driverFor: (name: string) => ServerDriver;
	restartRunning?: boolean;
}): Promise<TimeZoneApplyResult> {
	const { root, timeZone, db, runtime, driverFor, restartRunning = false } = options;
	const result: TimeZoneApplyResult = { restarted: [], deferred: [], skipped: [], failed: [] };

	await Promise.all(scanManifests(root).valid.map(async ({ manifest: listed, shardRoot }) => {
		const name = listed.displayName;
		const composeFile = join(shardRoot, 'compose.yaml');
		try {
			if (readComposeTimeZone(composeFile) === timeZone) return;
			if (activeShardWorkerOperation(db, listed.id)) { result.skipped.push(name); return; }
			await withShardAction(listed.id, async () => {
				const manifest = readManifest(shardRoot);
				if (!manifest) throw new Error('Manifest is unreadable');
				const running = (await runtime.inspect(manifest.runtime.containerName))?.state === 'running';
				if (running && !restartRunning) {
					result.deferred.push(name);
					return;
				}
				const dataDir = join(shardRoot, 'data');
				if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o777 });
				prepareExtraModsMount(dataDir, manifest);
				generateCompose(shardRoot, manifest, driverFor(manifest.driver));
				if (!running) return;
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
