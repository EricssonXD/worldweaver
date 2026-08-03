import { error } from '@sveltejs/kit';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { dataDirPath } from '$lib/server/core/shard';
import { WorldweaverError } from '$lib/server/core/errors';
import { assertInside, assertNoSymlinkComponents } from '$lib/server/adapters/filesystem/path-guard';

export function GET({ params, url }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((item) => item.manifest.id === params.id);
	if (!entry) error(404, 'Shard not found');

	const dataDir = dataDirPath(entry.shardRoot);
	const relPath = url.searchParams.get('path') ?? '';
	try {
		const target = assertInside(dataDir, relPath);
		assertNoSymlinkComponents(target);
		if (!existsSync(target)) throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${relPath}`);
		if (!statSync(target).isFile()) throw new WorldweaverError('FILE_IS_DIRECTORY', `Not a file: ${relPath}`);
		return new Response(readFileSync(target), {
			headers: {
				'Content-Type': 'application/octet-stream',
				'Content-Disposition': `attachment; filename="${basename(target).replaceAll('"', '')}"`
			}
		});
	} catch (err) {
		if (err instanceof WorldweaverError) error(err.code === 'FILE_NOT_FOUND' ? 404 : 400, err.message);
		throw err;
	}
}
