import { json } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { getAppServices } from '$lib/server/composition';
import { WorldweaverError } from '$lib/server/core/errors';
import { checkPackUpdate, listPackVersions } from '$lib/server/use-cases/shards/check-pack-update';

/** The available update, or with `?versions` every installable version. */
export async function GET({ params, url }) {
	const entry = scanManifests(resolveRoot()).valid.find((e) => e.manifest.id === params.id);
	if (!entry) return json({ error: 'SHARD_NOT_FOUND', message: 'Shard not found' }, { status: 404 });
	try {
		const read = url.searchParams.has('versions') ? listPackVersions : checkPackUpdate;
		return json(await read(getAppServices().catalogs, entry.manifest));
	} catch (err) {
		if (err instanceof WorldweaverError) return json({ error: err.code, message: err.message }, { status: 502 });
		throw err;
	}
}
