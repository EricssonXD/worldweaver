import type { ShardManifestV1 } from './shard';

export const EXTRA_MODS_DIRECTORY = '.worldweaver-extra-mods';
export const EXTRA_MODS_TARGET = '/extras';
export const EXTRA_MODS_COPY_MANIFEST = '.var-list-manifest.json';
export const MAX_EXTRA_MOD_BYTES = 15 * 1024 * 1024;
export type ModLoader = 'fabric' | 'forge' | 'neoforge' | 'quilt';
export type ModPlatform = 'modrinth' | 'curseforge';
export type PackCompatibility = { minecraft: string; loader: ModLoader };

export function supportsExtraMods(manifest: ShardManifestV1): boolean {
	const { driver, game } = manifest;
	return manifest.runtime.image.startsWith('itzg/minecraft-server:') && (
		(driver === 'minecraft.modrinth' && typeof game.modpackProjectId === 'string' && !!game.modpackProjectId && typeof game.modpackVersionId === 'string' && !!game.modpackVersionId) ||
		(driver === 'minecraft.curseforge' && typeof game.curseforgeSlug === 'string' && !!game.curseforgeSlug && typeof game.curseforgeFileId === 'string' && /^\d+$/.test(game.curseforgeFileId))
	);
}

export function isModFilename(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 200 && /^[a-z0-9][a-z0-9 ._+-]*\.jar$/i.test(value) && value.endsWith('.jar');
}

export function isPrivateModPath(path: string): boolean {
	return [EXTRA_MODS_DIRECTORY, '.modrinth-modpack-manifest.json', '.curseforge-manifest.json', `mods/${EXTRA_MODS_COPY_MANIFEST}`]
		.some((managed) => path === managed || path.startsWith(`${managed}/`));
}
