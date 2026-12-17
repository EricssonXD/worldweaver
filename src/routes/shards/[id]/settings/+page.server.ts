import { error } from '@sveltejs/kit';
import { join } from 'node:path';
import { readdirSync, lstatSync } from 'node:fs';
import { installedExtraModPack, listExtraMods, trackedExtraMods } from '$lib/server/adapters/filesystem/extra-mods';
import { readCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { supportsExtraMods, type PackCompatibility } from '$lib/server/core/extra-mods';
import { WorldweaverError } from '$lib/server/core/errors';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { defaultInitMemoryMb } from '$lib/server/core/policies/validation';

export function load({ params }: { params: { id: string } }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((candidate) => candidate.manifest.id === params.id);
	if (!entry) error(404, 'Shard not found');

	const manifest = entry.manifest;
	const dataDir = join(entry.shardRoot, 'data');
	const extrasEnabled = supportsExtraMods(manifest);
	let extras: string[] = [];
	let copiedExtras: string[] = [];
	let pack: PackCompatibility | null = null;
	let extraError = '';
	if (extrasEnabled) {
		try {
			extras = listExtraMods(dataDir);
			copiedExtras = trackedExtraMods(dataDir, manifest);
			const { minecraft, loader } = installedExtraModPack(dataDir, manifest);
			pack = { minecraft, loader };
		} catch (cause) {
			extraError = cause instanceof WorldweaverError && cause.code === 'SHARD_STATE_CONFLICT'
				? cause.message : 'Could not read managed mod storage';
		}
	}
	const extraNames = new Set([...extras, ...copiedExtras].map((name) => name.toLowerCase()));
	const awaitingCleanup = copiedExtras.some((name) => !extras.includes(name));
	let mods: { filename: string; disabled: boolean }[] = [];
	if (manifest.driver === 'minecraft.modrinth' || manifest.driver === 'minecraft.curseforge') {
		const disabledPaths = Array.isArray(manifest.game.disabledMods)
			? (manifest.game.disabledMods as string[]).filter((path) => typeof path === 'string')
			: [];
		const seen = new Set<string>();
		try {
			for (const name of readdirSync(join(entry.shardRoot, 'data', 'mods'))) {
				if (!name.endsWith('.jar') || extraNames.has(name.toLowerCase())) continue;
				if (!lstatSync(join(dataDir, 'mods', name)).isFile()) continue;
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

	return {
		shard: {
			id: manifest.id,
			slug: manifest.slug,
			displayName: manifest.displayName,
			driver: manifest.driver,
			port: manifest.runtime.ports.find((port) => port.name === 'game')?.hostPort ?? 0,
			memoryMb: manifest.runtime.resources.memoryMb,
			initMemoryMb: manifest.runtime.resources.initMemoryMb ?? defaultInitMemoryMb(manifest.driver, manifest.runtime.resources.memoryMb),
			javaVersion: manifest.driver.startsWith('minecraft.') && manifest.runtime.image.startsWith('itzg/minecraft-server:') ? manifest.runtime.javaVersion ?? 'auto' : null,
			autoRestart: manifest.runtime.autoRestart === true,
			cpuLimit: manifest.runtime.resources.cpuLimit,
			pidsLimit: manifest.runtime.resources.pidsLimit,
			game: {
				version: manifest.game.version as string | undefined,
				onlineMode: manifest.game.onlineMode as boolean | undefined,
				whitelistEnabled: manifest.game.whitelistEnabled as boolean | undefined
			},
			modrinth:
				manifest.driver === 'minecraft.modrinth'
					? {
						projectId: manifest.game.modpackProjectId as string,
						currentVersionId: manifest.game.modpackVersionId as string,
						minecraftVersion: manifest.game.version as string
					}
					: null
		},
		mods,
		extraMods: { enabled: extrasEnabled, files: extras, pack, error: extraError, awaitingCleanup, curseforge: extrasEnabled && !!readCurseforgeApiKey(root) }	};
}
