import { error, fail } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { dataDirPath } from '$lib/server/core/shard';
import { listShardDataDir, searchShardDataDir, renameShardDataEntry } from '$lib/server/use-cases/shards/files';
import { WorldweaverError } from '$lib/server/core/errors';

export async function load({ params, url }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
	if (!entry) error(404, 'Shard not found');

	try {
		const dataDir = dataDirPath(entry.shardRoot);
		const query = (url.searchParams.get('q') ?? '').trim();
		return {
			shard: {
				id: entry.manifest.id,
				slug: entry.manifest.slug,
				displayName: entry.manifest.displayName
			},
			listing: query ? null : listShardDataDir(dataDir, url.searchParams.get('path') ?? ''),
			search: query ? { query, results: searchShardDataDir(dataDir, query) } : null
		};
	} catch (err) {
		if (err instanceof WorldweaverError) error(400, err.message);
		throw err;
	}
}

export const actions = {
	rename: async ({ params, request }) => {
		const root = resolveRoot();
		const entry = scanManifests(root).valid.find(e => e.manifest.id === params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });

		const data = await request.formData();
		const dirPath = String(data.get('path') ?? '');
		const name = String(data.get('name') ?? '');
		const newName = String(data.get('newName') ?? '');

		try {
			renameShardDataEntry(dataDirPath(entry.shardRoot), dirPath, name, newName);
		} catch (err) {
			if (err instanceof WorldweaverError) return fail(400, { message: err.message });
			throw err;
		}

		const from = dirPath ? `${dirPath}/${name}` : name;
		const to = dirPath ? `${dirPath}/${newName}` : newName;
		writeAuditEvent(getDatabaseSync(root), 'shard.file.rename', entry.manifest.slug, {
			shardId: entry.manifest.id,
			from,
			to
		});
		return { success: true, from, to };
	}
};
