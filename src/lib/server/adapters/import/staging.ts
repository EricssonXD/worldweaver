import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, closeSync, statfsSync, unlinkSync } from 'node:fs';
import { constants } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { join, relative, resolve } from 'node:path';
import { WorldweaverError } from '$lib/server/core/errors';

export const IMPORT_STAGING_LIMITS = {
	maxArchiveBytes: 50 * 1024 ** 3,
	reservationMarginBytes: 64 * 1024 ** 2
} as const;

export interface StageImportInput {
	root: string;
	sourcePath: string;
	sessionId: string;
	expectedSize?: number | null;
	expectedDigest?: string | null;
	/** Bytes already reserved for this import. */
	reservedBytes?: number;
	limits?: Partial<typeof IMPORT_STAGING_LIMITS>;
}

export interface StagedImport {
	stagingPath: string;
	size: number;
	digest: string;
}

function fail(message = 'Import source could not be staged'): never {
	throw new WorldweaverError('IMPORT_STAGING_FAILED', message);
}

function safeSessionId(id: string): void {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail();
}

function assertInside(path: string, parent: string): void {
	const rel = relative(resolve(parent), resolve(path));
	if (rel === '..' || rel.startsWith('../') || resolve(path) === resolve(parent)) fail('Import source is outside the intake directory');
}

function assertRegularSource(sourcePath: string, importsRoot: string): number {
	assertInside(sourcePath, importsRoot);
	const rootStat = lstatSync(importsRoot);
	if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail();
	const rel = relative(resolve(importsRoot), resolve(sourcePath));
	let current = importsRoot;
	for (const part of rel.split('/')) {
		if (!part || part === '.') continue;
		current = join(current, part);
		const stat = lstatSync(current);
		if (stat.isSymbolicLink()) fail('Import source links are not allowed');
	}
	const fd = openSync(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) fail('Import source must be a regular file');
		return fd;
	} catch (err) {
		try { closeSync(fd); } catch { /* best effort */ }
		if (err instanceof WorldweaverError) throw err;
		fail();
	}
}

function checkSpace(root: string, required: number, reserved?: number): void {
	if (reserved !== undefined && (!Number.isSafeInteger(reserved) || reserved < required)) {
		throw new WorldweaverError('IMPORT_RESERVATION_CONFLICT', 'Import disk reservation is insufficient');
	}
	try {
		const fs = statfsSync(root);
		if (fs.bavail * fs.bsize < required) throw new WorldweaverError('IMPORT_DISK_SPACE', 'Insufficient disk space for import staging');
	} catch (err) {
		if (err instanceof WorldweaverError) throw err;
		throw new WorldweaverError('IMPORT_DISK_SPACE', 'Unable to verify import disk space');
	}
}

/** Copy a trusted intake file without sharing its inode or buffering its body. */
export async function stageImportArchive(input: StageImportInput): Promise<StagedImport> {
	const limits = { ...IMPORT_STAGING_LIMITS, ...input.limits };
	safeSessionId(input.sessionId);
	const importsRoot = resolve(input.root, 'imports');
	const sourcePath = resolve(input.sourcePath);
	let sourceFd: number | undefined;
	let destination: string | undefined;
	try {
		sourceFd = assertRegularSource(sourcePath, importsRoot);
		const before = fstatSync(sourceFd);
		if (before.nlink > 1) fail('Import source hard links are not allowed');
		if (before.size > limits.maxArchiveBytes || (input.expectedSize !== undefined && input.expectedSize !== null && before.size !== input.expectedSize)) {
			throw new WorldweaverError('IMPORT_LIMIT_EXCEEDED', 'Import archive size is outside the supported limit');
		}
		checkSpace(input.root, before.size + (input.reservedBytes === undefined ? 0 : 0), input.reservedBytes);

		const sessionDir = join(resolve(input.root, 'tmp'), 'imports', input.sessionId);
		mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
		destination = join(sessionDir, 'archive.tar.zst');
		const destinationFd = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
		const hash = createHash('sha256');
		let bytes = 0;
		const counter = new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				bytes += chunk.length;
				if (bytes > before.size) return callback(new Error('source grew during copy'));
				hash.update(chunk);
				callback(null, chunk);
			}
		});
		try {
			await pipeline(createReadStream('', { fd: sourceFd, autoClose: false }), counter, createWriteStream('', { fd: destinationFd, autoClose: false }));
			// A staged archive must be durable before it is attached to a session.
			fsyncSync(destinationFd);
		} finally {
			try { closeSync(destinationFd); } catch { /* best effort */ }
		}
		const after = fstatSync(sourceFd);
		if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.ino !== before.ino || after.dev !== before.dev || bytes !== before.size) {
			throw new WorldweaverError('IMPORT_SOURCE_CHANGED', 'Import source changed while it was being staged');
		}
		const digest = hash.digest('hex');
		if (input.expectedDigest && digest !== input.expectedDigest) throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive checksum does not match');
		return { stagingPath: destination, size: bytes, digest };
	} catch (err) {
		if (destination) { try { unlinkSync(destination); } catch { /* best effort */ } }
		if (err instanceof WorldweaverError) throw err;
		throw new WorldweaverError('IMPORT_STAGING_FAILED', 'Import source could not be staged');
	} finally {
		if (sourceFd !== undefined) { try { closeSync(sourceFd); } catch { /* best effort */ } }
	}
}

export const stageSameHostImport = stageImportArchive;
export const stageSameHostSource = stageImportArchive;
export const stageImportFile = stageImportArchive;
export const copyImportSource = stageImportArchive;
