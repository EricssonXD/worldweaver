import { error } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { dataDirPath } from '$lib/server/core/shard';
import { listShardDataDir } from '$lib/server/use-cases/shards/files';
import { WorldweaverError } from '$lib/server/core/errors';

export async function load({ params, url }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
	if (!entry) error(404, 'Shard not found');

	try {
		return {
			shard: {
				id: entry.manifest.id,
				slug: entry.manifest.slug,
				displayName: entry.manifest.displayName
			},
			listing: listShardDataDir(dataDirPath(entry.shardRoot), url.searchParams.get('path') ?? '')
		};
	} catch (err) {
		if (err instanceof WorldweaverError) error(400, err.message);
		throw err;
	}
}
