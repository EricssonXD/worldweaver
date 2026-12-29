import { join } from 'node:path';
import { error } from '@sveltejs/kit';
import { pinnedPack } from '$lib/server/core/pinned-pack';
import { assertExtraModsAllowPackUpdate } from '$lib/server/adapters/filesystem/extra-mods';
import { defaultInitMemoryMb } from '$lib/server/core/policies/validation';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';

export function load({ params }: { params: { id: string } }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((candidate) => candidate.manifest.id === params.id);
	if (!entry) error(404, 'Shard not found');

	const manifest = entry.manifest;
	let packBlocked = false;
	try { assertExtraModsAllowPackUpdate(join(entry.shardRoot, 'data'), manifest); }
	catch { packBlocked = true; }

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
			packPinned: pinnedPack(manifest) !== null,
			packBlocked
		}
	};
}
