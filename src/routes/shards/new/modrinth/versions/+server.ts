import { json } from '@sveltejs/kit';
import { ModrinthCatalog } from '$lib/server/adapters/catalogs/modrinth';
import { WorldweaverError } from '$lib/server/core/errors';

const catalog = new ModrinthCatalog();
const VALID_LOADERS = ['forge', 'fabric', 'quilt'];

export async function GET({ url }) {
	const project = url.searchParams.get('project') ?? '';
	const loader = url.searchParams.get('loader') ?? '';

	if (!project) {
		return json({ error: 'VALIDATION_FAILED', message: 'project is required' }, { status: 400 });
	}
	if (loader && !VALID_LOADERS.includes(loader)) {
		return json({ error: 'VALIDATION_FAILED', message: `loader must be one of: ${VALID_LOADERS.join(', ')}` }, { status: 400 });
	}

	try {
		const versions = await catalog.getVersions(project);
		// Server-compatible: the version ships a downloadable server pack file,
		// and (when a loader is given) declares it. The Minecraft version is
		// baked into the modpack version — no separate game-version filter.
		const compatible = versions.filter(
			(v) => v.loaders.includes('serverpack') && (!loader || v.loaders.includes(loader)) && v.downloadUrl
		);
		return json(
			compatible.map((v) => ({
				versionId: v.versionId,
				versionNumber: v.versionNumber,
				releaseDate: v.releaseDate,
				gameVersions: v.gameVersions
			}))
		);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: 502 });
		}
		throw err;
	}
}
