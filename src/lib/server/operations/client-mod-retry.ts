import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ServerDriver } from '$lib/server/contracts/server-driver';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { WorldweaverError } from '$lib/server/core/errors';
import { findClientCrashJars } from '$lib/server/core/client-mod-crash';
import { readManifest, writeManifest } from '$lib/server/adapters/filesystem/manifest-repo';
import { generateCompose } from '$lib/server/adapters/compose/write-shard';
import { clientReferenceRatio, listDeclaredClientOnlyJars } from '$lib/server/adapters/filesystem/client-mod-scan';

export const MAX_CLIENT_MOD_RETRIES = 10;

/** 'timeout': the container is still running but had not finished loading at the deadline. */
export type StartOutcome = 'ready' | 'exited' | 'timeout';

export interface ClientModRetryDeps {
	shardRoot: string;
	driver: ServerDriver;
	runtime: Pick<ContainerRuntime, 'up' | 'down'>;
	/** Resolves once the container is serving, has died, or is still loading at the deadline. */
	waitOutcome(): Promise<StartOutcome>;
	/** Container log of the failed run. */
	readLog(): Promise<string>;
	onStage?(text: string): void;
	signal?: AbortSignal;
	/** Jars whose own metadata declares them client-only; defaults to reading mods.toml / fabric.mod.json. */
	declaredClientOnly?(modsDir: string): string[];
	/** Ranking hint for several candidate jars; defaults to the class-bytes scan. */
	score?(jarPath: string): number;
}

/**
 * Start a Modrinth shard; if the container dies while loading because a client-only jar
 * was shipped in the pack, exclude that one jar (persisted in the manifest) and start again.
 * A slow start ('timeout') is not a crash: it is returned as is, without a retry.
 * Throws WorldweaverError when the start fails for any other reason or after the retry cap.
 */
export async function startWithClientModRetry(deps: ClientModRetryDeps): Promise<{ manifest: ShardManifestV1; outcome: 'ready' | 'timeout' }> {
	const { shardRoot, driver, runtime } = deps;
	let manifest = readManifest(shardRoot);
	if (!manifest) throw new WorldweaverError('SHARD_NOT_FOUND', 'Shard manifest not found');
	const composeFile = join(shardRoot, 'compose.yaml');
	const modsDir = join(shardRoot, 'data', 'mods');
	const score = deps.score ?? clientReferenceRatio;

	for (let attempt = 0; ; attempt++) {
		await runtime.up(composeFile, manifest.runtime.projectName, deps.signal);
		const outcome = await deps.waitOutcome();
		if (outcome !== 'exited') return { manifest, outcome };

		const excluded: string[] = Array.isArray(manifest.game.excludedClientMods) ? manifest.game.excludedClientMods as string[] : [];
		const log = await deps.readLog();
		const candidates: string[] = manifest.driver === 'minecraft.modrinth'
			? findClientCrashJars(log).filter((name) => !excluded.includes(name) && existsSync(join(modsDir, name)))
			: [];
		let jar: string | undefined = candidates[0];
		if (candidates.length > 1) {
			let best = -1;
			for (const name of candidates) {
				const ratio = score(join(modsDir, name));
				if (ratio > best) { best = ratio; jar = name; }
			}
		}
		// Cheap pre-pass: jars that say they are client-only go in the same restart as the crash culprit.
		const declared = (deps.declaredClientOnly ?? listDeclaredClientOnlyJars)(modsDir).filter((name) => !excluded.includes(name) && name !== jar);
		const summary = excluded.length ? ` Excluded client-only mods: ${excluded.join(', ')}.` : '';
		const last = log.trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 500);
		if (!jar && !declared.length) {
			throw new WorldweaverError('DOCKER_COMMAND_FAILED', `Minecraft container exited during startup.${summary} Last log: ${last}`);
		}
		if (attempt >= MAX_CLIENT_MOD_RETRIES) {
			throw new WorldweaverError('DOCKER_COMMAND_FAILED', `Server still crashes on client-only mods after ${MAX_CLIENT_MOD_RETRIES} retries.${summary} Last failing mod: ${jar ?? declared[0]}. Last log: ${last}`);
		}
		const now = [...(jar ? [jar] : []), ...declared];

		deps.onStage?.(`Excluding client-only mod${now.length > 1 ? 's' : ''} ${now.length > 3 ? `${now.slice(0, 3).join(', ')} +${now.length - 3} more` : now.join(', ')} (attempt ${attempt + 1}/${MAX_CLIENT_MOD_RETRIES})`);
		await runtime.down(composeFile, manifest.runtime.projectName); // fresh container, fresh logs
		for (const name of now) rmSync(join(modsDir, name), { force: true }); // the exclusion env keeps the installer from restoring it
		manifest = { ...manifest, game: { ...manifest.game, excludedClientMods: [...excluded, ...now] } };
		writeManifest(shardRoot, manifest);
		generateCompose(shardRoot, manifest, driver);
	}
}

/**
 * Default readiness, judged from the server log: Minecraft's "Done (" line => 'ready'; a Forge loading failure or a
 * dead container => 'exited'; still loading at the deadline => 'timeout'. The published TCP port is NOT used: Docker's
 * port proxy accepts connections before Minecraft is up, and Forge leaves the container running after it fails to load.
 */
export function containerOutcomeWaiter(
	runtime: Pick<ContainerRuntime, 'inspect'>,
	manifest: ShardManifestV1,
	opts: { readLog: () => Promise<string>; timeoutMs?: number; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal }
): () => Promise<StartOutcome> {
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	return async () => {
		const deadline = Date.now() + (opts.timeoutMs ?? 600_000);
		while (Date.now() < deadline) {
			if (opts.signal?.aborted) throw new Error('Startup cancelled');
			const state = (await runtime.inspect(manifest.runtime.containerName))?.state;
			if (state !== 'running' && state !== 'created') return 'exited';
			if (state === 'running') {
				const log = await opts.readLog().catch(() => '');
				if (/\]:? Done \(\d/.test(log)) return 'ready';
				if (/LoadingFailedException|Loading errors encountered|Crash report saved/.test(log)) return 'exited';
			}
			await sleep(3000);
		}
		return 'timeout';
	};
}

/** Log of the current run only: a stopped container keeps its old log, whose "Done (" or crash would be misread. */
export function containerLogReader(runtime: Pick<ContainerRuntime, 'streamLogs' | 'inspect'>, containerName: string, from?: string): () => Promise<string> {
	return async () => {
		const since = from ?? (await runtime.inspect(containerName))?.startedAt;
		const reader = runtime.streamLogs(containerName, AbortSignal.timeout(30_000), { tail: '2000', since, follow: false }).getReader();
		const decoder = new TextDecoder();
		let text = '';
		for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += decoder.decode(chunk.value, { stream: true });
		return text;
	};
}
