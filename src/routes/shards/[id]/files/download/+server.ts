import { error } from '@sveltejs/kit';
import { closeSync, constants, existsSync, fstatSync, openAsBlob, openSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { dataDirPath } from '$lib/server/core/shard';
import { WorldweaverError } from '$lib/server/core/errors';
import { assertInside, assertNoSymlinkComponents } from '$lib/server/adapters/filesystem/path-guard';

export async function GET({ params, url }) {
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
		// O_NOFOLLOW + fstat: the checked path cannot be swapped for a symlink or directory before the open.
		const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
		let size: number;
		let body: Blob;
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile()) throw new WorldweaverError('FILE_IS_DIRECTORY', `Not a file: ${relPath}`);
			size = stat.size;
			// Bun sends stream bodies chunked (it drops Content-Length); a file-backed Blob gets
			// Content-Length and is streamed from disk. /proc/self/fd keeps the validated inode.
			body = await openAsBlob(`/proc/self/fd/${fd}`);
		} catch (err) {
			closeSync(fd);
			throw err;
		}
		// The Blob opens its own fd lazily, as soon as the response starts (prod) or is read (dev); ours
		// must outlive that open, or the number could be reused for another file.
		// shortcut: fixed 10 s hold, not tied to the open; switch to Bun.file(fd)-style ownership if Bun exposes it.
		setTimeout(() => closeSync(fd), 10_000).unref();
		return new Response(body, {
			headers: {
				'Content-Type': 'application/octet-stream',
				'Content-Length': String(size),
				'Content-Disposition': `attachment; filename="${basename(target).replaceAll('"', '')}"`
			}
		});
	} catch (err) {
		if (err instanceof WorldweaverError) error(err.code === 'FILE_NOT_FOUND' ? 404 : 400, err.message);
		throw err;
	}
}
