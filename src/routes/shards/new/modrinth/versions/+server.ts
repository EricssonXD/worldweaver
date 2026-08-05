import { json } from '@sveltejs/kit';
import { getAppServices } from '$lib/server/composition';
import type { CatalogPlatform } from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';

const platforms: CatalogPlatform[] = ['modrinth', 'curseforge', 'ftb'];

export async function GET({ url }) {
	const project = url.searchParams.get('project') ?? '';
	const rawPlatform = url.searchParams.get('platform');
	const platform = rawPlatform as CatalogPlatform;
	if (!project) return json({ error: 'VALIDATION_FAILED', message: 'project is required' }, { status: 400 });
	if (!rawPlatform || !platforms.includes(platform)) return json({ error: 'VALIDATION_FAILED', message: 'unknown platform' }, { status: 400 });

	try {
		const versions = await getAppServices().catalogs[platform].getVersions(project);
		const compatible = (platform === 'modrinth' ? versions.filter((version) => version.downloadUrl.includes('.mrpack')) : versions)
			.sort((left, right) => {
				const leftTime = Date.parse(left.releaseDate);
				const rightTime = Date.parse(right.releaseDate);
				return (Number.isNaN(rightTime) ? Number.NEGATIVE_INFINITY : rightTime) - (Number.isNaN(leftTime) ? Number.NEGATIVE_INFINITY : leftTime);
			});
		return json(
			compatible.map((version) => ({
				versionId: version.versionId,
				versionNumber: version.versionNumber,
				releaseDate: version.releaseDate,
				gameVersions: version.gameVersions,
				loader: version.loaders[0] ?? null,
				platform: version.platform,
				projectId: version.projectId
			}))
		);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: err.code === 'VALIDATION_FAILED' ? 400 : 502 });
		}
		throw err;
	}
}
