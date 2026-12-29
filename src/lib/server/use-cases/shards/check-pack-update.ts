import type { Catalog, CatalogPlatform, CatalogVersion } from '$lib/server/contracts/catalog';
import { minecraftRelease, pinnedPack, type PinnedPack } from '$lib/server/core/pinned-pack';
import type { ShardManifestV1 } from '$lib/server/core/shard';

export interface PackUpdate {
	versionId: string;
	versionNumber: string;
	minecraftVersion: string | null;
}

/** Numeric parts of a real release; null for snapshots, LATEST and missing versions. */
function releaseParts(version: string | undefined): number[] | null {
	return version && /^\d+(\.\d+)+$/.test(version) ? version.split('.').map(Number) : null;
}

/** 26.1 ranks above 1.21.11. */
function isLower(to: number[], from: number[]): boolean {
	for (let i = 0; i < Math.max(from.length, to.length); i++) {
		const difference = (to[i] ?? 0) - (from[i] ?? 0);
		if (difference) return difference < 0;
	}
	return false;
}

// Catalogs also list tags such as "mrpack" here, which say nothing about compatibility.
const modLoaders = (version: CatalogVersion) =>
	version.loaders.map((loader) => loader.toLowerCase()).filter((loader) => ['forge', 'neoforge', 'fabric', 'quilt'].includes(loader));

/** Newest version that is a safe one-click step up from the installed one. */
export function selectPackUpdate(versions: CatalogVersion[], installed: CatalogVersion, installedMinecraft?: string): CatalogVersion | null {
	const installedAt = Date.parse(installed.releaseDate);
	const installedParts = releaseParts(minecraftRelease(installed.gameVersions)) ?? releaseParts(installedMinecraft);
	const installedLoaders = modLoaders(installed);
	let best: CatalogVersion | null = null;
	for (const version of versions) {
		if (version.versionId === installed.versionId || version.archived) continue;
		if (version.platform === 'modrinth' && !version.downloadUrl.includes('.mrpack')) continue;
		// An unparsable date is NaN and never compares as newer.
		if (!(Date.parse(version.releaseDate) > (best ? Date.parse(best.releaseDate) : installedAt))) continue;
		if (version.stable === false && installed.stable !== false) continue;
		const parts = releaseParts(minecraftRelease(version.gameVersions));
		if (!parts || (installedParts && isLower(parts, installedParts))) continue;
		const loaders = modLoaders(version);
		if (loaders.length && installedLoaders.length && !loaders.some((loader) => installedLoaders.includes(loader))) continue;
		best = version;
	}
	return best;
}

async function loadPackVersions(catalogs: Record<CatalogPlatform, Catalog>, pack: PinnedPack) {
	const catalog = catalogs[pack.platform];
	const projectId = (await catalog.resolveProjectId?.(pack.project)) ?? pack.project;
	const versions = await catalog.getVersions(projectId);
	// Old or withdrawn versions drop out of the list; without a date nothing can be called newer.
	const installed = versions.find((version) => version.versionId === pack.versionId)
		?? await catalog.getVersion(pack.versionId, projectId).catch(() => null);
	return { versions, installed };
}

export interface PackVersion extends PackUpdate {
	installed: boolean;
	/** Neither released before the installed version nor for an older Minecraft; false when that is unknown. */
	newer: boolean;
	/** The version the automatic check offers. */
	recommended: boolean;
}

/** Every version the owner may install, newest first, including the installed one. */
export async function listPackVersions(catalogs: Record<CatalogPlatform, Catalog>, manifest: ShardManifestV1): Promise<PackVersion[]> {
	const pack = pinnedPack(manifest);
	if (!pack) return [];
	const { versions, installed } = await loadPackVersions(catalogs, pack);
	const installable = versions.filter((version) => version.versionId !== pack.versionId && !version.archived
		&& (version.platform !== 'modrinth' || version.downloadUrl.includes('.mrpack')));
	if (installed) installable.push(installed);
	const installedAt = Date.parse(installed?.releaseDate ?? '');
	const installedParts = releaseParts(installed ? minecraftRelease(installed.gameVersions) : undefined) ?? releaseParts(manifest.game.version as string | undefined);
	const recommended = installed && selectPackUpdate(versions, installed, manifest.game.version as string | undefined);
	return installable
		.sort((left, right) => (Date.parse(right.releaseDate) || 0) - (Date.parse(left.releaseDate) || 0))
		.map((version) => {
			const minecraftVersion = minecraftRelease(version.gameVersions) ?? null;
			const parts = releaseParts(minecraftVersion ?? undefined);
			return {
				versionId: version.versionId,
				versionNumber: version.versionNumber,
				minecraftVersion,
				installed: version.versionId === pack.versionId,
				recommended: version.versionId === recommended?.versionId,
				newer: Date.parse(version.releaseDate) > installedAt && !!parts && !!installedParts && !isLower(parts, installedParts)
			};
		});
}

export async function checkPackUpdate(catalogs: Record<CatalogPlatform, Catalog>, manifest: ShardManifestV1): Promise<PackUpdate | null> {
	const pack = pinnedPack(manifest);
	if (!pack) return null;
	const { versions, installed } = await loadPackVersions(catalogs, pack);
	const update = installed && selectPackUpdate(versions, installed, manifest.game.version as string | undefined);
	return update
		? { versionId: update.versionId, versionNumber: update.versionNumber, minecraftVersion: minecraftRelease(update.gameVersions) ?? null }
		: null;
}
