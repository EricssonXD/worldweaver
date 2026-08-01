import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { WorldweaverError } from '$lib/server/core/errors';
import { assertInside, assertNoSymlinkComponents } from '$lib/server/adapters/filesystem/path-guard';

export interface DataDirEntry {
	name: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

export interface DataDirListing {
	/** Normalized relative path inside the data dir ('' = root). */
	path: string;
	entries: DataDirEntry[];
}

export interface DataFilePreview {
	content: string;
	truncated: boolean;
	binary: boolean;
}

/** Preview cap — enough for server.properties, configs, and log tails. */
const PREVIEW_MAX_BYTES = 512 * 1024;

/** Reject absolute and NUL-containing paths outright. */
function normalizePath(relPath: string): string {
	if (relPath.startsWith('/')) {
		throw new WorldweaverError('PATH_OUTSIDE_ROOT', `Path must be relative to the data dir: ${relPath}`);
	}
	if (relPath.includes('\0')) {
		throw new WorldweaverError('PATH_OUTSIDE_ROOT', 'Path contains a null byte');
	}
	return relPath;
}

/**
 * Resolve a client-supplied relative path inside the data dir.
 * Root (empty path) resolves to the data dir itself; everything else must
 * pass the path-guard (no '..' escapes, no symlink components).
 */
function resolveDataPath(dataDir: string, relPath: string): string {
	const normalized = normalizePath(relPath);
	if (normalized === '') return dataDir;
	const resolved = assertInside(dataDir, normalized);
	assertNoSymlinkComponents(resolved);
	return resolved;
}

/**
 * List one directory inside a shard's /data dir. Read-only.
 * Symlink entries are omitted from listings; direct access through one is
 * still rejected by resolveDataPath.
 * ponytail: symlinks skipped in listings — if a shard legitimately needs to
 * browse a symlinked path, resolve and allow-list it per-shard later.
 */
export function listShardDataDir(dataDir: string, relPath: string): DataDirListing {
	const target = resolveDataPath(dataDir, relPath);
	if (!existsSync(target)) return { path: normalizePath(relPath), entries: [] };

	const stat = statSync(target);
	if (!stat.isDirectory()) {
		throw new WorldweaverError('FILE_IS_DIRECTORY', `Not a directory: ${relPath}`);
	}

	const entries = readdirSync(target, { withFileTypes: true })
		.filter((dirent) => !dirent.isSymbolicLink())
		.map((dirent) => {
			const entryStat = statSync(`${target}/${dirent.name}`);
			return {
				name: dirent.name,
				isDirectory: dirent.isDirectory(),
				size: entryStat.size,
				mtimeMs: entryStat.mtimeMs
			};
		})
		.sort((a, b) =>
			a.isDirectory === b.isDirectory
				? a.name.localeCompare(b.name)
				: a.isDirectory
					? -1
					: 1
		);

	return { path: normalizePath(relPath), entries };
}

/**
 * Read a file's beginning from a shard's /data dir for preview. Read-only.
 * Reads at most maxBytes + 1 so huge files never load into memory.
 */
export function readShardDataFile(
	dataDir: string,
	relPath: string,
	maxBytes: number = PREVIEW_MAX_BYTES
): DataFilePreview {
	const target = resolveDataPath(dataDir, relPath);
	if (!existsSync(target)) {
		throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${relPath}`);
	}

	const stat = statSync(target);
	if (stat.isDirectory()) {
		throw new WorldweaverError('FILE_IS_DIRECTORY', `Not a file: ${relPath}`);
	}

	const fd = openSync(target, 'r');
	try {
		const buf = Buffer.alloc(maxBytes + 1);
		const bytesRead = readSync(fd, buf, 0, buf.length, 0);
		const truncated = bytesRead > maxBytes;
		const content = buf.subarray(0, Math.min(bytesRead, maxBytes)).toString('utf8');
		// Replacement char = invalid UTF-8; NUL = almost certainly not text.
		return { content, truncated, binary: content.includes('\uFFFD') || content.includes('\u0000') };
	} finally {
		closeSync(fd);
	}
}
