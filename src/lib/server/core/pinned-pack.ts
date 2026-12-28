import type { ShardManifestV1 } from './shard';

const PACK_FIELDS = {
	'minecraft.modrinth': { platform: 'modrinth', projectField: 'modpackProjectId', versionField: 'modpackVersionId' },
	'minecraft.curseforge': { platform: 'curseforge', projectField: 'curseforgeSlug', versionField: 'curseforgeFileId' },
	'minecraft.ftb': { platform: 'ftb', projectField: 'ftbModpackId', versionField: 'ftbVersionId' }
} as const;

export interface PinnedPack {
	platform: 'modrinth' | 'curseforge' | 'ftb';
	/** Project ID, except on CurseForge where the manifest only records the slug. */
	project: string;
	versionId: string;
	/** Manifest `game` field that holds the installed version. */
	versionField: string;
}

/** The exact modpack version a shard is pinned to; null for other server types and unpinned packs. */
export function pinnedPack(manifest: Pick<ShardManifestV1, 'driver' | 'game'>): PinnedPack | null {
	const fields = PACK_FIELDS[manifest.driver as keyof typeof PACK_FIELDS];
	if (!fields) return null;
	const game = manifest.game as Record<string, unknown>;
	const project = game[fields.projectField];
	const versionId = game[fields.versionField];
	if (typeof project !== 'string' || !project || typeof versionId !== 'string' || !versionId) return null;
	return { platform: fields.platform, project, versionId, versionField: fields.versionField };
}

/** First real release (1.20.1, 26.1), so a snapshot tag never wins over it. */
export function minecraftRelease(gameVersions: string[]): string | undefined {
	return gameVersions.find((version) => /^\d+(\.\d+)+$/.test(version)) ?? gameVersions[0];
}
