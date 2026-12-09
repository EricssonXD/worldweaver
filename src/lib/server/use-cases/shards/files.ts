import {
	closeSync,
	constants,
	copyFileSync,
	existsSync,
	linkSync,
	writeFileSync,
	mkdirSync,
	openSync,
	readSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	lstatSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorldweaverError } from '$lib/server/core/errors';
import { isPrivateModPath } from '$lib/server/core/extra-mods';
import { assertInside, assertNoSymlinkComponents } from '$lib/server/adapters/filesystem/path-guard';
import { writeTextAtomic } from '$lib/server/adapters/filesystem/atomic';
import { assertExtraModPathMutable } from '$lib/server/adapters/filesystem/extra-mods';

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

const MAX_EDIT_BYTES = 5 * 1024 * 1024;

/** Create-only, never through a symlink at the final component. */
const NEW_FILE_FLAGS = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW;

/** Preview cap — enough for server.properties, configs, and log tails. */
const PREVIEW_MAX_BYTES = 512 * 1024;

/** True if anything (even a dangling symlink, which existsSync reports as missing) is at `path`. */
function entryExists(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
		throw error;
	}
}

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
	if (normalized === '') {
		assertNoSymlinkComponents(dataDir);
		return dataDir;
	}
	const resolved = assertInside(dataDir, normalized);
	if (isPrivateModPath(relative(dataDir, resolved))) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Manage extra mods through Settings → Mods');
	}
	assertNoSymlinkComponents(resolved);
	return resolved;
}

function resolveMutableDataPath(dataDir: string, path: string): string {
	const resolved = resolveDataPath(dataDir, path);
	assertExtraModPathMutable(dataDir, relative(dataDir, resolved));
	return resolved;
}

/** Reject names that are empty, dot-dirs, or contain separators/NUL. */
function assertValidName(name: string): void {
	if (name === '' || name === '.' || name === '..') {
		throw new WorldweaverError('PATH_OUTSIDE_ROOT', `Invalid name: ${name}`);
	}
	if (name.includes('/') || name.includes('\\') || name.includes('\0')) {
		throw new WorldweaverError('VALIDATION_FAILED', `Name must be a single path segment: ${name}`);
	}
}

interface FileTransfer {
	sourcePath: string;
	destinationPath: string;
	source: string;
	destination: string;
}

function prepareTransfer(dataDir: string, sourcePath: string, destinationPath: string): FileTransfer {
	if (sourcePath === '') throw new WorldweaverError('VALIDATION_FAILED', 'The data directory itself cannot be transferred');
	const source = resolveMutableDataPath(dataDir, sourcePath);
	const destination = resolveMutableDataPath(dataDir, destinationPath);
	if (!existsSync(source)) throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${sourcePath}`);
	if (entryExists(destination)) throw new WorldweaverError('FILE_ALREADY_EXISTS', `An entry named "${destinationPath}" already exists`);
	if (statSync(source).isDirectory()) {
		const destinationRelative = relative(source, destination);
		if (destinationRelative && !destinationRelative.startsWith('..') && !isAbsolute(destinationRelative)) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Cannot transfer a directory into itself');
		}
	}
	return { sourcePath, destinationPath, source, destination };
}

function transferName(sourcePath: string): string {
	const name = sourcePath.split('/').pop() ?? '';
	if (!name) throw new WorldweaverError('VALIDATION_FAILED', `Invalid source path: ${sourcePath}`);
	return name;
}

function prepareBatchTransfers(dataDir: string, sourcePaths: string[], destinationDir: string): FileTransfer[] {
	if (sourcePaths.length === 0) {
		throw new WorldweaverError('VALIDATION_FAILED', 'At least one source path is required');
	}

	const transfers = sourcePaths.map((sourcePath) => {
		const name = transferName(sourcePath);
		const destinationPath = destinationDir ? `${destinationDir.replace(/\/+$/, '')}/${name}` : name;
		return prepareTransfer(dataDir, sourcePath, destinationPath);
	});
	const destinations = new Set<string>();

	for (const transfer of transfers) {
		if (destinations.has(transfer.destination)) {
			throw new WorldweaverError('FILE_ALREADY_EXISTS', `Multiple sources target "${transfer.destinationPath}"`);
		}
		destinations.add(transfer.destination);
	}
	for (let i = 0; i < transfers.length; i += 1) {
		for (let j = i + 1; j < transfers.length; j += 1) {
			const aToB = relative(transfers[i].source, transfers[j].source);
			const bToA = relative(transfers[j].source, transfers[i].source);
			if ((aToB && !aToB.startsWith('..') && !isAbsolute(aToB)) || (bToA && !bToA.startsWith('..') && !isAbsolute(bToA))) {
				throw new WorldweaverError('VALIDATION_FAILED', 'Cannot transfer nested entries together');
			}
		}
	}
	return transfers;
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
		.filter((dirent) => !dirent.isSymbolicLink() && !isPrivateModPath(relative(dataDir, join(target, dirent.name))))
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

export interface DataSearchResult {
	/** Relative path inside the data dir ('' = root). */
	path: string;
	name: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

/**
 * Recursively search a directory inside the data dir for names containing `query` (case-insensitive).
 * Symlinks are never followed, so the walk cannot escape the data dir.
 * ponytail: bounded at 200 results / depth 8 — a full-text index over a
 * world dir is overkill until searches start hitting the cap.
 */
export function searchShardDataDir(
	dataDir: string,
	query: string,
	{ maxResults = 200, maxDepth = 8, path = '' }: { maxResults?: number; maxDepth?: number; path?: string } = {}
): DataSearchResult[] {
	const needle = query.toLowerCase();
	const results: DataSearchResult[] = [];

	function walk(dirAbs: string, dirRel: string, depth: number): void {
		if (depth > maxDepth || results.length >= maxResults) return;
		let dirents;
		try {
			dirents = readdirSync(dirAbs, { withFileTypes: true });
		} catch {
			return; // unreadable dir — skip
		}
		for (const dirent of dirents) {
			if (dirent.isSymbolicLink()) continue;
			if (results.length >= maxResults) return;
			const name = dirent.name;
			const rel = dirRel ? `${dirRel}/${name}` : name;
			if (isPrivateModPath(rel)) continue;
			if (name.toLowerCase().includes(needle)) {
				const entryStat = statSync(join(dirAbs, name));
				results.push({
					path: rel,
					name,
					isDirectory: dirent.isDirectory(),
					size: entryStat.size,
					mtimeMs: entryStat.mtimeMs
				});
			}
			if (dirent.isDirectory()) walk(join(dirAbs, name), rel, depth + 1);
		}
	}

	const target = resolveDataPath(dataDir, path);
	if (existsSync(target) && !statSync(target).isDirectory()) {
		throw new WorldweaverError('FILE_IS_DIRECTORY', `Not a directory: ${path}`);
	}
	if (needle === '') return results;
	walk(target, path, 0);
	return results.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Rename an entry inside a shard's /data dir. Both source and target go
 * through the path-guard; the target name must be a single path segment.
 */
export function renameShardDataEntry(dataDir: string, dirRelPath: string, name: string, newName: string): void {
	assertValidName(name);
	assertValidName(newName);

	const from = resolveMutableDataPath(dataDir, dirRelPath ? `${dirRelPath}/${name}` : name);
	if (!existsSync(from)) {
		throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${name}`);
	}

	const to = resolveMutableDataPath(dataDir, dirRelPath ? `${dirRelPath}/${newName}` : newName);
	if (entryExists(to)) {
		throw new WorldweaverError('FILE_ALREADY_EXISTS', `An entry named "${newName}" already exists`);
	}

	renameSync(from, to);
}

/**
 * Read a file's beginning from a shard's /data dir for preview. Read-only.
 * Reads at most maxBytes + 1 so huge files never load into memory.
 */
export function createShardDataEntry(dataDir: string, relPath: string, directory = false): void {
	const target = resolveMutableDataPath(dataDir, relPath);
	if (entryExists(target)) {
		throw new WorldweaverError('FILE_ALREADY_EXISTS', `An entry named "${relPath}" already exists`);
	}
	mkdirSync(dirname(target), { recursive: true });
	if (directory) mkdirSync(target);
	else writeTextAtomic(target, '');
}

export function deleteShardDataEntry(dataDir: string, relPath: string): void {
	if (relPath === '') throw new WorldweaverError('VALIDATION_FAILED', 'The data directory itself cannot be deleted');
	const target = resolveMutableDataPath(dataDir, relPath);
	if (!existsSync(target)) throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${relPath}`);
	rmSync(target, { recursive: true, force: false });
}

export function deleteShardDataEntries(dataDir: string, relPaths: string[]): void {
	const targets = [...new Set(relPaths)].map((relPath) => {
		if (relPath === '') throw new WorldweaverError('VALIDATION_FAILED', 'The data directory itself cannot be deleted');
		const target = resolveMutableDataPath(dataDir, relPath);
		if (!existsSync(target)) throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${relPath}`);
		return target;
	});

	for (const target of targets.sort((a, b) => b.length - a.length)) {
		rmSync(target, { recursive: true, force: false });
	}
}

export function copyShardDataEntry(dataDir: string, sourcePath: string, destinationPath: string): void {
	const { source, destination } = prepareTransfer(dataDir, sourcePath, destinationPath);
	mkdirSync(dirname(destination), { recursive: true });
	if (statSync(source).isDirectory()) {
		mkdirSync(destination, { recursive: true });
		for (const entry of readdirSync(source, { withFileTypes: true })) {
			copyShardDataEntry(dataDir, join(sourcePath, entry.name), join(destinationPath, entry.name));
		}
	} else {
		copyFileSync(source, destination, constants.COPYFILE_EXCL);
	}
}

export function copyShardDataEntries(dataDir: string, sourcePaths: string[], destinationDir: string): void {
	const transfers = prepareBatchTransfers(dataDir, sourcePaths, destinationDir);
	for (const transfer of transfers) copyShardDataEntry(dataDir, transfer.sourcePath, transfer.destinationPath);
}

export function moveShardDataEntry(dataDir: string, sourcePath: string, destinationPath: string): void {
	const { source, destination } = prepareTransfer(dataDir, sourcePath, destinationPath);
	mkdirSync(dirname(destination), { recursive: true });
	renameSync(source, destination);
}

export function moveShardDataEntries(dataDir: string, sourcePaths: string[], destinationDir: string): void {
	const transfers = prepareBatchTransfers(dataDir, sourcePaths, destinationDir);
	for (const transfer of transfers) moveShardDataEntry(dataDir, transfer.sourcePath, transfer.destinationPath);
}

/**
 * Stream chunks into a new file under a byte cap. Writes to a sibling temp file and
 * hard-links it into place so a partial or oversized upload/download never appears at relPath
 * and an entry created meanwhile is never clobbered.
 */
export async function saveShardDataStream(
	dataDir: string,
	relPath: string,
	chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
	maxBytes: number
): Promise<void> {
	const target = resolveMutableDataPath(dataDir, relPath);
	if (entryExists(target)) throw new WorldweaverError('FILE_ALREADY_EXISTS', `An entry named "${relPath}" already exists`);
	mkdirSync(dirname(target), { recursive: true });
	const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.part`);
	let fd: number | null = openSync(temp, NEW_FILE_FLAGS);
	try {
		let total = 0;
		for await (const chunk of chunks) {
			total += chunk.byteLength;
			if (total > maxBytes) throw new WorldweaverError('VALIDATION_FAILED', `File exceeds the ${maxBytes}-byte size limit`);
			writeFileSync(fd, chunk);
		}
		closeSync(fd);
		fd = null;
		try {
			linkSync(temp, target);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new WorldweaverError('FILE_ALREADY_EXISTS', `An entry named "${relPath}" already exists`);
			throw err;
		}
	} finally {
		if (fd !== null) closeSync(fd);
		rmSync(temp, { force: true });
	}
}

export function writeShardDataFile(dataDir: string, relPath: string, content: string): void {
	const target = resolveMutableDataPath(dataDir, relPath);
	if (!existsSync(target)) throw new WorldweaverError('FILE_NOT_FOUND', `File not found: ${relPath}`);
	const stat = statSync(target);
	if (stat.isDirectory()) throw new WorldweaverError('FILE_IS_DIRECTORY', `Not a file: ${relPath}`);
	// The editor only ever loads the first PREVIEW_MAX_BYTES; saving a larger file would truncate it.
	if (stat.size > PREVIEW_MAX_BYTES) {
		throw new WorldweaverError('VALIDATION_FAILED', 'File is too large to edit in the browser; download it instead');
	}
	if (Buffer.byteLength(content, 'utf8') > MAX_EDIT_BYTES) {
		throw new WorldweaverError('VALIDATION_FAILED', 'File is too large to edit');
	}
	writeTextAtomic(target, content);
}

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
