import { json } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { getAppServices } from '$lib/server/composition';
import { WorldweaverError } from '$lib/server/core/errors';
import { checkPackUpdate } from '$lib/server/use-cases/shards/check-pack-update';

export async function GET({ params }) {
	const entry = scanManifests(resolveRoot()).valid.find((e) => e.manifest.id === params.id);
	if (!entry) return json({ error: 'SHARD_NOT_FOUND', message: 'Shard not found' }, { status: 404 });
	try {
		return json(await checkPackUpdate(getAppServices().catalogs, entry.manifest));
	} catch (err) {
		if (err instanceof WorldweaverError) return json({ error: err.code, message: err.message }, { status: 502 });
		throw err;
	}
}
