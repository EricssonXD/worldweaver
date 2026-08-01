import { json } from '@sveltejs/kit';
import { ModrinthCatalog } from '$lib/server/adapters/catalogs/modrinth';
import { WorldweaverError } from '$lib/server/core/errors';

const catalog = new ModrinthCatalog();

export async function GET({ url }) {
	const project = url.searchParams.get('project') ?? '';

	if (!project) {
		return json({ error: 'VALIDATION_FAILED', message: 'project is required' }, { status: 400 });
	}

	try {
		const versions = await catalog.getVersions(project);
		// Server-compatible: the version ships a downloadable server pack file.
		// The loader and Minecraft version are baked into the modpack version —
		// no separate game-version or loader filter.
		const compatible = versions.filter((v) => v.loaders.includes('serverpack') && v.downloadUrl);
		return json(
			compatible.map((v) => ({
				versionId: v.versionId,
				versionNumber: v.versionNumber,
				releaseDate: v.releaseDate,
				gameVersions: v.gameVersions,
				loader: v.loaders.find((l) => ['fabric', 'forge', 'quilt'].includes(l)) ?? null
			}))
		);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: 502 });
		}
		throw err;
	}
}
