import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { readCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { getAppServices } from '$lib/server/composition';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { installedExtraModPack, installExtraMod, removeExtraMod, listExtraMods, trackedExtraMods } from '$lib/server/adapters/filesystem/extra-mods';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { hasRunningOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { downloadModArtifact } from '$lib/server/adapters/catalogs/mod-artifact';
import { reconcileShards } from '$lib/server/use-cases/shards/reconcile';
import { withShardAction } from '$lib/server/use-cases/shards/mutation-lock';
import { supportsExtraMods, type ModPlatform } from '$lib/server/core/extra-mods';
import { WorldweaverError } from '$lib/server/core/errors';

function extraModShard(id: string) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((item) => item.manifest.id === id);
	if (!entry) throw new WorldweaverError('SHARD_NOT_FOUND', 'Shard not found');
	if (!supportsExtraMods(entry.manifest)) throw new WorldweaverError('SHARD_STATE_CONFLICT', 'Extra mods require a pinned Modrinth or CurseForge pack on the managed Minecraft image');
	return { root, shard: entry.manifest, dataDir: join(entry.shardRoot, 'data') };
}

function provider(platform: unknown): ModPlatform {
	if (platform === 'modrinth' || platform === 'curseforge') return platform;
	throw new WorldweaverError('VALIDATION_FAILED', 'Select a mod provider');
}

function idFor(input: unknown, platform: ModPlatform): string {
	const valid = platform === 'modrinth' ? /^[a-zA-Z0-9]{1,32}$/ : /^[1-9]\d{0,9}$/;
	if (typeof input !== 'string' || !valid.test(input)) throw new WorldweaverError('VALIDATION_FAILED', 'Invalid project or release ID');
	return input;
}

export function installedMods(id: string) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((item) => item.manifest.id === id);
	if (!entry) throw new WorldweaverError('SHARD_NOT_FOUND', 'Shard not found');
	const manifest = entry.manifest;
	const dataDir = join(entry.shardRoot, 'data');
	const enabled = supportsExtraMods(manifest);
	let files: string[] = [];
	let copied: string[] = [];
	let pack: { minecraft: string; loader: string } | null = null;
	let error = '';
	if (enabled) {
		try {
			files = listExtraMods(dataDir);
			copied = trackedExtraMods(dataDir, manifest);
			const { minecraft, loader } = installedExtraModPack(dataDir, manifest);
			pack = { minecraft, loader };
		} catch (cause) {
			error = cause instanceof WorldweaverError && cause.code === 'SHARD_STATE_CONFLICT'
				? cause.message : 'Could not read managed mod storage';
		}
	}
	const extraNames = new Set([...files, ...copied].map((name) => name.toLowerCase()));
	const mods: { filename: string; disabled: boolean }[] = [];
	if (manifest.driver === 'minecraft.modrinth' || manifest.driver === 'minecraft.curseforge') {
		const disabledPaths = Array.isArray(manifest.game.disabledMods)
			? (manifest.game.disabledMods as string[]).filter((path) => typeof path === 'string') : [];
		const seen = new Set<string>();
		try {
			for (const file of readdirSync(join(dataDir, 'mods'), { withFileTypes: true })) {
				const name = file.name;
				if (!file.isFile() || !name.endsWith('.jar') || extraNames.has(name.toLowerCase())) continue;
				seen.add(name);
				mods.push({ filename: name, disabled: false });
			}
		} catch {
			// The mod directory is created when the pack is installed.
		}
		for (const path of disabledPaths) {
			const filename = path.replace(/^mods\//, '');
			if (!seen.has(filename) && !extraNames.has(filename.toLowerCase())) mods.push({ filename, disabled: true });
		}
		mods.sort((a, b) => a.filename.localeCompare(b.filename));
	}
	return { mods, extraMods: { enabled, files, pack, error, awaitingCleanup: copied.some((name) => !files.includes(name)), curseforge: enabled && !!readCurseforgeApiKey(root) } };
}

export async function browseExtraMods(id: string, params: URLSearchParams) {
	const platform = provider(params.get('platform'));
	const catalog = getAppServices().catalogs[platform];
	const { shard, dataDir } = extraModShard(id);
	const { minecraft, loader } = installedExtraModPack(dataDir, shard);
	const pack = { minecraft, loader };
	if (params.has('project')) {
		const releases = (await catalog.modReleases(idFor(params.get('project'), platform), pack))
			.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
		// Default to the newest full release; fall back to the newest beta/alpha if none exists.
		const latest = releases.find((item) => item.stable) ?? releases[0];
		return {
			pack, latest: latest?.id ?? '',
			releases: releases.map(({ id, label, filename, size, stable }) => ({ id, label, filename, size, stable: stable === true }))
		};
	}
	const query = (params.get('q') ?? '').trim();
	if (!query || query.length > 100) throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1–100 characters');
	const results = await catalog.searchMods(query, pack);
	return { pack, results: results.map(({ title, description, installSources }) => {
		const { projectId, projectSlug } = installSources[0] ?? {};
		const slug = encodeURIComponent(projectSlug ?? projectId ?? '');
		const link = platform === 'modrinth' ? `https://modrinth.com/mod/${slug}` : `https://www.curseforge.com/minecraft/mc-mods/${slug}`;
		return { title, description, project: projectId, link };
	}) };
}

export function changeExtraMods(id: string, form: FormData) {
	return withShardAction(id, async () => {
		const mode = form.get('mode');
		if (form.get('confirm') !== 'on' || (mode !== 'upload' && mode !== 'online' && mode !== 'remove')) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Confirm the extra mod change');
		}
		const { root, shard, dataDir } = extraModShard(id);
		const services = getAppServices();
		const db = getDatabaseSync(root);
		const assertIdle = () => {
			services.mutationLocks.assertAvailable(id);
			if (hasRunningOperation(db, id)) throw new WorldweaverError('SHARD_BUSY', 'Wait for the current shard operation to finish');
		};
		assertIdle();
		const runtime = new DockerCliRuntime();
		await runtime.assertStopped(shard.runtime.containerName);
		const report = await reconcileShards(root, db, runtime);
		if (report.shards.inconsistent.some((item) => item.shardId === id)) throw new WorldweaverError('SHARD_STATE_CONFLICT', 'Repair the shard’s container labels before making changes');
		let filename: string;
		let release: { platform: ModPlatform; project: string; releaseId: string } | undefined;
		if (mode === 'remove') {
			filename = String(form.get('filename') ?? '');
			await runtime.assertStopped(shard.runtime.containerName);
			assertIdle();
			removeExtraMod(dataDir, shard, filename);
		} else if (mode === 'upload') {
			const file = form.get('jar');
			if (!file || typeof file === 'string') throw new WorldweaverError('VALIDATION_FAILED', 'Select a mod JAR to upload');
			filename = file.name;
			const jar = Buffer.from(await file.arrayBuffer());
			await runtime.assertStopped(shard.runtime.containerName);
			assertIdle();
			installExtraMod(dataDir, shard, filename, jar);
		} else {
			const platform = provider(form.get('platform'));
			const project = idFor(form.get('project'), platform);
			const releaseId = idFor(form.get('release'), platform);
			const pack = installedExtraModPack(dataDir, shard);
			const artifact = await services.catalogs[platform].modRelease(project, releaseId, pack);
			const jar = await downloadModArtifact(artifact, platform);
			await runtime.assertStopped(shard.runtime.containerName);
			filename = artifact.filename;
			release = { platform, project, releaseId };
			assertIdle();
			installExtraMod(dataDir, shard, filename, jar);
		}
		writeAuditEvent(db, mode === 'remove' ? 'shard.extra_mod.removed' : 'shard.extra_mod.added', shard.slug,
			{ shardId: id, filename, source: mode, ...release });
		return { filename, removed: mode === 'remove' };
	});
}
