import { json } from '@sveltejs/kit';
import { ModrinthCatalog } from '$lib/server/adapters/catalogs/modrinth';
import { WorldweaverError } from '$lib/server/core/errors';

const catalog = new ModrinthCatalog();
const VALID_LOADERS = ['forge', 'fabric', 'quilt'];

export async function GET({ url }) {
	const project = url.searchParams.get('project') ?? '';
	const gameVersion = url.searchParams.get('gameVersion') ?? '';
	const loader = url.searchParams.get('loader') ?? 'fabric';

	if (!project || !gameVersion) {
		return json({ error: 'VALIDATION_FAILED', message: 'project and gameVersion are required' }, { status: 400 });
	}
	if (!VALID_LOADERS.includes(loader)) {
		return json({ error: 'VALIDATION_FAILED', message: `loader must be one of: ${VALID_LOADERS.join(', ')}` }, { status: 400 });
	}

	try {
		const versions = await catalog.getVersions(project);
		// Server-compatible: version declares the requested loader and game version,
		// and ships a downloadable server pack file.
		const compatible = versions.filter(
			(v) =>
				v.loaders.includes('serverpack') &&
				v.loaders.includes(loader) &&
				v.gameVersions.includes(gameVersion) &&
				v.downloadUrl
		);
		return json(
			compatible.map((v) => ({
				versionId: v.versionId,
				versionNumber: v.versionNumber,
				releaseDate: v.releaseDate
			}))
		);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: 502 });
		}
		throw err;
	}
}
