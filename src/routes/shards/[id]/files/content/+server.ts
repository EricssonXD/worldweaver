import { json } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { dataDirPath } from '$lib/server/core/shard';
import { readShardDataFile } from '$lib/server/use-cases/shards/files';
import { WorldweaverError } from '$lib/server/core/errors';

export async function GET({ params, url }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
	if (!entry) return json({ message: 'Shard not found' }, { status: 404 });

	try {
		return json(readShardDataFile(dataDirPath(entry.shardRoot), url.searchParams.get('path') ?? ''));
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json(
				{ message: err.message },
				{ status: err.code === 'FILE_NOT_FOUND' ? 404 : 400 }
			);
		}
		throw err;
	}
}
