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
		// Installable: the version ships an mrpack file. The 'serverpack' loader
		// tag is only present on packs with a separate server-pack release — most
		// modpacks (e.g. Better MC) are plain mrpack downloads that the image
		// installs directly. Loader and Minecraft version are baked into the pack;
		// the loader shown here is informational only (any loader Modrinth reports,
		// e.g. neoforge — the image installs the pack's declared loader).
		const compatible = versions.filter((v) => v.downloadUrl && v.downloadUrl.includes('.mrpack'));
		return json(
			compatible.map((v) => ({
				versionId: v.versionId,
				versionNumber: v.versionNumber,
				releaseDate: v.releaseDate,
				gameVersions: v.gameVersions,
				loader: v.loaders[0] ?? null
			}))
		);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: 502 });
		}
		throw err;
	}
}
