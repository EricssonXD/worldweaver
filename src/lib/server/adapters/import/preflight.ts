import { lstatSync, mkdirSync, readdirSync, statfsSync, rmSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runProcess } from '$lib/server/adapters/runtime/process-runner';
import { WorldweaverError } from '$lib/server/core/errors';
import { validateImportArchive, type ImportArchiveEntry } from '$lib/server/use-cases/imports/contract';

export const IMPORT_PREFLIGHT_LIMITS = {
	maxFiles: 10_000,
	maxCompressedBytes: 50 * 1024 ** 3,
	maxExpandedBytes: 50 * 1024 ** 3,
	maxFileBytes: 8 * 1024 ** 3,
	maxPathBytes: 1_024,
	maxMetadataBytes: 4 * 1024,
	maxCompressionRatio: 200,
	maxDurationMs: 120_000,
	rollbackMarginBytes: 64 * 1024 ** 2
} as const;

export interface ImportPreflightEntry extends ImportArchiveEntry {
	path: string;
	kind: 'file' | 'directory';
	size: number;
}

export interface ImportPreflightResult {
	ok: true;
	entries: ImportPreflightEntry[];
	fileCount: number;
	expandedBytes: number;
	compressedBytes: number;
	requiredBytes: number;
}

function invalid(message = 'Import archive failed preflight'): never {
	throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', message);
}
function forbidden(): never {
	throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import archive contains a forbidden entry');
}

function text(block: Buffer): string {
	const end = block.indexOf(0);
	if (end >= 0 && block.subarray(end + 1).some((byte) => byte !== 0)) invalid();
	const bytes = end < 0 ? block : block.subarray(0, end);
	try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { invalid(); }
}

function octal(block: Buffer, required = false): number {
	const end = block.indexOf(0);
	if (end >= 0 && block.subarray(end + 1).some((byte) => byte !== 0 && byte !== 32)) invalid();
	const bytes = end < 0 ? block : block.subarray(0, end);
	let value: string;
	try { value = new TextDecoder('ascii', { fatal: true }).decode(bytes).trim(); } catch { invalid(); }
	if (!value) { if (required) invalid(); return 0; }
	if (!/^[0-7]+$/.test(value)) invalid();
	const result = Number.parseInt(value, 8);
	if (!Number.isSafeInteger(result)) invalid();
	return result;
}

function checksum(block: Buffer): void {
	const expected = octal(block.subarray(148, 156), true);
	let sum = 0;
	for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : block[i];
	if (sum !== expected) invalid();
}

function assertPath(path: string, seen: Set<string>, folded: Set<string>, maxPathBytes: number): string {
	if (!path || Buffer.byteLength(path, 'utf8') > maxPathBytes || path.includes('\0') || path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) forbidden();
	const clean = path.endsWith('/') ? path.slice(0, -1) : path;
	const parts = clean.split('/');
	if (!clean || parts.some((part) => !part || part === '.' || part === '..')) forbidden();
	const key = clean.toLocaleLowerCase('en-US');
	if (seen.has(clean) || folded.has(key)) forbidden();
	seen.add(clean); folded.add(key);
	return clean;
}

function parseHeader(block: Buffer): { path: string; type: number; size: number; mtime: number } {
	if (block.every((byte) => byte === 0)) return { path: '', type: -1, size: 0, mtime: 0 };
	checksum(block);
	const magic = block.subarray(257, 263).toString('ascii');
	const version = block.subarray(263, 265).toString('ascii');
	// POSIX ustar only. This deliberately rejects GNU and PAX extension headers.
	if (magic !== 'ustar\0' || version !== '00') invalid();
	const name = text(block.subarray(0, 100));
	const prefix = text(block.subarray(345, 500));
	const path = prefix ? `${prefix}/${name}` : name;
	const type = block[156];
	if (type !== 0 && type !== 48 && type !== 53) forbidden(); // regular file and directory
	const size = octal(block.subarray(124, 136));
	const mtime = octal(block.subarray(136, 148));
	const uid = octal(block.subarray(108, 116));
	const gid = octal(block.subarray(116, 124));
	const mode = octal(block.subarray(100, 108));
	if (uid > 65535 || gid > 65535 || mode > 0o7777 || mtime > Math.floor(Date.now() / 1000) + 366 * 86400) invalid();
	return { path, type, size, mtime };
}

type ArchiveFormat = 'tar.zst' | 'tar' | 'zip';

async function detectArchiveFormat(archivePath: string): Promise<ArchiveFormat> {
	const handle = await open(archivePath, 'r');
	try {
		const magic = Buffer.alloc(4);
		if ((await handle.read(magic, 0, 4, 0)).bytesRead === 4) {
			if (magic[0] === 0x28 && magic[1] === 0xb5 && magic[2] === 0x2f && magic[3] === 0xfd) return 'tar.zst';
			if (magic[0] === 0x50 && magic[1] === 0x4b && (magic[2] === 0x03 || magic[2] === 0x05 || magic[2] === 0x07) && magic[3] === 0x04) return 'zip';
		}
		const tarMagic = Buffer.alloc(6);
		if ((await handle.read(tarMagic, 0, 6, 257)).bytesRead === 6 && tarMagic.toString('ascii') === 'ustar\0') return 'tar';
	} finally { await handle.close(); }
	invalid('Unsupported archive format; expected .tar.zst, .tar, or .zip');
}

function u16(block: Buffer, offset: number): number { return block.readUInt16LE(offset); }
function u32(block: Buffer, offset: number): number { return block.readUInt32LE(offset); }
function u64(block: Buffer, offset: number): number {
	const value = block.readBigUInt64LE(offset);
	if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalid('ZIP64 value exceeds supported limits');
	return Number(value);
}
function zipName(block: Buffer, utf8: boolean): string {
	if (!utf8 && block.some((byte) => byte > 0x7f)) invalid('ZIP entry uses an unsupported filename encoding');
	try { return new TextDecoder('utf-8', { fatal: true }).decode(block); } catch { invalid(); }
}

async function parseZip(archivePath: string, limits: typeof IMPORT_PREFLIGHT_LIMITS, deadline: number): Promise<{ entries: ImportPreflightEntry[]; expandedBytes: number }> {
	const handle = await open(archivePath, 'r');
	try {
		const size = (await handle.stat()).size;
		const tailSize = Math.min(size, 65_557);
		const tail = Buffer.alloc(tailSize);
		if ((await handle.read(tail, 0, tailSize, size - tailSize)).bytesRead !== tailSize) invalid();
		let eocd = -1;
		for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
		if (eocd < 0) invalid('ZIP end record is missing');
		let entriesCount = u16(tail, eocd + 10);
		let centralSize = u32(tail, eocd + 12);
		let centralOffset = u32(tail, eocd + 16);
		if (entriesCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
			if (eocd < 20 || tail.readUInt32LE(eocd - 20) !== 0x07064b50) invalid('ZIP64 end record is missing');
			const zip64Offset = u64(tail, eocd - 12);
			const zip64 = Buffer.alloc(56);
			if ((await handle.read(zip64, 0, zip64.length, zip64Offset)).bytesRead !== zip64.length || u32(zip64, 0) !== 0x06064b50) invalid();
			entriesCount = u64(zip64, 32); centralSize = u64(zip64, 40); centralOffset = u64(zip64, 48);
		}
		if (!entriesCount || entriesCount > limits.maxFiles || centralSize > 128 * 1024 ** 2 || centralOffset + centralSize > size) invalid();
		const central = Buffer.alloc(centralSize);
		if ((await handle.read(central, 0, centralSize, centralOffset)).bytesRead !== centralSize) invalid();
		const entries: ImportPreflightEntry[] = [];
		const seen = new Set<string>();
		const folded = new Set<string>();
		let offset = 0;
		let expandedBytes = 0;
		for (let index = 0; index < entriesCount; index++) {
			if (Date.now() > deadline || offset + 46 > central.length || u32(central, offset) !== 0x02014b50) invalid();
			const flags = u16(central, offset + 8);
			const method = u16(central, offset + 10);
			let compressedSize = u32(central, offset + 20);
			let uncompressedSize = u32(central, offset + 24);
			const nameLength = u16(central, offset + 28);
			const extraLength = u16(central, offset + 30);
			const commentLength = u16(central, offset + 32);
			const externalAttributes = u32(central, offset + 38);
			const end = offset + 46 + nameLength + extraLength + commentLength;
			if (end > central.length || (flags & 1) !== 0 || (method !== 0 && method !== 8)) invalid();
			const extra = central.subarray(offset + 46 + nameLength, end - commentLength);
			if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
				let zip64: Buffer | undefined;
				for (let extraOffset = 0; extraOffset + 4 <= extra.length;) {
					const id = extra.readUInt16LE(extraOffset); const length = extra.readUInt16LE(extraOffset + 2); extraOffset += 4;
					if (extraOffset + length > extra.length) invalid();
					if (id === 1) zip64 = extra.subarray(extraOffset, extraOffset + length);
					extraOffset += length;
				}
				if (!zip64) invalid('ZIP64 entry metadata is missing');
				let zip64Offset = 0;
				if (uncompressedSize === 0xffffffff) { if (zip64Offset + 8 > zip64.length) invalid(); uncompressedSize = u64(zip64, zip64Offset); zip64Offset += 8; }
				if (compressedSize === 0xffffffff) { if (zip64Offset + 8 > zip64.length) invalid(); compressedSize = u64(zip64, zip64Offset); }
			}
			const rawName = central.subarray(offset + 46, offset + 46 + nameLength);
			const name = zipName(rawName, (flags & 0x800) !== 0);
			const path = assertPath(name, seen, folded, limits.maxPathBytes);
			const mode = externalAttributes >>> 16;
			if ((mode & 0xf000) === 0xa000 || (mode & 0xf000) === 0x6000 || (mode & 0xf000) === 0x2000) forbidden();
			const kind = name.endsWith('/') || (mode & 0xf000) === 0x4000 ? 'directory' : 'file';
			if (kind === 'directory' && uncompressedSize !== 0) invalid();
			if (uncompressedSize > limits.maxFileBytes || uncompressedSize > Number.MAX_SAFE_INTEGER - expandedBytes) invalid();
			expandedBytes += uncompressedSize;
			if (expandedBytes > limits.maxExpandedBytes) invalid();
			entries.push({ path, kind, size: uncompressedSize });
			if (Buffer.byteLength(path, 'utf8') > limits.maxMetadataBytes) invalid();
			offset = end;
		}
		if (offset !== central.length) invalid();
		if (!entries.length) invalid();
		return { entries, expandedBytes };
	} finally { await handle.close(); }
}

async function parseTar(rawPath: string, limits: typeof IMPORT_PREFLIGHT_LIMITS, deadline: number): Promise<{ entries: ImportPreflightEntry[]; expandedBytes: number }> {
	const handle = await open(rawPath, 'r');
	const entries: ImportPreflightEntry[] = [];
	const seen = new Set<string>();
	const folded = new Set<string>();
	let offset = 0;
	let expandedBytes = 0;
	let fileCount = 0;
	let zeroBlocks = 0;
	try {
		while (true) {
			if (Date.now() > deadline) invalid('Import archive preflight timed out');
			const block = Buffer.allocUnsafe(512);
			const result = await handle.read(block, 0, 512, offset);
			if (result.bytesRead === 0 || result.bytesRead !== 512) invalid();
			offset += 512;
			if (block.every((byte) => byte === 0)) {
				zeroBlocks++;
				if (zeroBlocks === 2) break;
				continue;
			}
			if (zeroBlocks) invalid();
			const header = parseHeader(block);
			const path = assertPath(header.path, seen, folded, limits.maxPathBytes);
			const kind = header.type === 53 ? 'directory' : 'file';
			if (kind === 'directory' && header.size !== 0) invalid();
			if (header.size > limits.maxFileBytes) invalid();
			if (header.size > Number.MAX_SAFE_INTEGER - expandedBytes) invalid();
			expandedBytes += header.size;
			if (expandedBytes > limits.maxExpandedBytes) invalid();
			if (kind === 'file' && ++fileCount > limits.maxFiles) invalid();
			if (header.size > 0) {
				const blocks = Math.ceil(header.size / 512);
				offset += blocks * 512;
			}
			entries.push({ path, kind, size: header.size });
			if (Buffer.byteLength(path, 'utf8') > limits.maxMetadataBytes) invalid();
		}
		// A valid tar may only have zero padding after its end, and it must not
		// hide another header after the two end blocks.
		const size = (await handle.stat()).size;
		if (offset > size) invalid();
		if (offset < size) {
			const tail = Buffer.allocUnsafe(Math.min(1024 * 1024, size - offset));
			let position = offset;
			while (position < size) {
				const length = Math.min(tail.length, size - position);
				const read = await handle.read(tail, 0, length, position);
				if (read.bytesRead !== length || tail.subarray(0, length).some((byte) => byte !== 0)) invalid();
				position += length;
			}
		}
	} finally { await handle.close(); }
	if (!entries.length) invalid();
	return { entries, expandedBytes };
}

function checkDisk(root: string, required: number, reservation?: number): void {
	if (reservation !== undefined && (!Number.isSafeInteger(reservation) || reservation < required)) {
		throw new WorldweaverError('IMPORT_RESERVATION_CONFLICT', 'Import disk reservation is insufficient');
	}
	try {
		const fs = statfsSync(root);
		if (fs.bavail * fs.bsize < required) throw new WorldweaverError('IMPORT_DISK_SPACE', 'Insufficient disk space for import');
	} catch (err) {
		if (err instanceof WorldweaverError) throw err;
		throw new WorldweaverError('IMPORT_DISK_SPACE', 'Unable to verify import disk space');
	}
}

export interface PreflightInput {
	archivePath: string;
	diskRoot?: string;
	reservedBytes?: number;
	limits?: Partial<typeof IMPORT_PREFLIGHT_LIMITS>;
}

/**
 * Parse the decompressed tar headers ourselves. The human-readable tar listing
 * is intentionally not used: names and metadata must be validated before any
 * extraction can occur.
 */
export async function preflightImportArchive(input: PreflightInput): Promise<ImportPreflightResult> {
	const limits = { ...IMPORT_PREFLIGHT_LIMITS, ...input.limits };
	const started = Date.now();
	let archiveSize: number;
	try { archiveSize = (await stat(input.archivePath)).size; } catch { invalid(); }
	if (archiveSize <= 0 || archiveSize > limits.maxCompressedBytes) invalid();
	const deadline = started + limits.maxDurationMs;
	const rawPath = `${input.archivePath}.preflight.${process.pid}.${Date.now()}.tar`;
	try {
		const format = await detectArchiveFormat(input.archivePath);
		checkDisk(input.diskRoot ?? input.archivePath, archiveSize + Math.min(limits.maxExpandedBytes, archiveSize * limits.maxCompressionRatio) + limits.rollbackMarginBytes, input.reservedBytes);
		let parsed: { entries: ImportPreflightEntry[]; expandedBytes: number };
		if (format === 'zip') {
			parsed = await parseZip(input.archivePath, limits, deadline);
		} else {
			const result = format === 'tar.zst'
				? await runProcess({ executable: 'zstd', args: ['-d', '-f', '-o', rawPath, '--', input.archivePath], timeoutMs: limits.maxDurationMs, maxOutputBytes: 1024 })
				: undefined;
			if (format === 'tar') {
				// Plain tar is parsed directly; copy it without loading the archive.
				const source = await open(input.archivePath, 'r'); const target = await open(rawPath, 'w');
				try { let position = 0; const chunk = Buffer.alloc(1024 * 1024); while (true) { const read = await source.read(chunk, 0, chunk.length, position); if (!read.bytesRead) break; await target.write(chunk.subarray(0, read.bytesRead)); position += read.bytesRead; } } finally { await source.close(); await target.close(); }
			} else if (format === 'tar.zst' && result?.exitCode !== 0) invalid();
			if (Date.now() - started > limits.maxDurationMs) invalid();
			const rawStat = await stat(rawPath);
			if (rawStat.size > limits.maxExpandedBytes + 2 * 1024 ** 2 || rawStat.size > archiveSize * limits.maxCompressionRatio) invalid();
			parsed = await parseTar(rawPath, limits, deadline);
		}
		if (Date.now() > deadline || parsed.expandedBytes > archiveSize * limits.maxCompressionRatio) invalid();
		const requiredBytes = archiveSize + parsed.expandedBytes + limits.rollbackMarginBytes;
		checkDisk(input.diskRoot ?? rawPath, requiredBytes, input.reservedBytes);
		validateImportArchive(parsed.entries);
		const dataRoot = parsed.entries.find((entry) => entry.path === 'data');
		if (!dataRoot || dataRoot.kind !== 'directory') invalid('Import archive must contain an explicit data/ directory root');
		return {
			ok: true,
			entries: parsed.entries,
			fileCount: parsed.entries.filter((entry) => entry.kind === 'file').length,
			expandedBytes: parsed.expandedBytes,
			compressedBytes: archiveSize,
			requiredBytes
		};
	} catch (err) {
		if (err instanceof WorldweaverError) throw err;
		throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive failed preflight');
	} finally {
		try { rmSync(rawPath, { force: true }); } catch { /* best effort */ }
	}
}

export async function extractImportArchive(archivePath: string, destination: string, timeoutMs = IMPORT_PREFLIGHT_LIMITS.maxDurationMs): Promise<void> {
	mkdirSync(destination, { recursive: true, mode: 0o700 });
	const format = await detectArchiveFormat(archivePath);
	const result = format === 'zip'
		? await runProcess({ executable: 'unzip', args: ['-qq', '-o', archivePath, '-d', destination], timeoutMs, maxOutputBytes: 1024 })
		: await runProcess({ executable: 'tar', args: format === 'tar.zst' ? ['--zstd', '-xf', archivePath, '-C', destination, '--no-same-owner', '--no-same-permissions', '--keep-old-files'] : ['-xf', archivePath, '-C', destination, '--no-same-owner', '--no-same-permissions', '--keep-old-files'], timeoutMs, maxOutputBytes: 1024 });
	if (result.exitCode !== 0) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive extraction failed');
	for (const path of walk(destination)) {
		const entry = lstatSync(path);
		if (entry.isSymbolicLink() || entry.isCharacterDevice() || entry.isBlockDevice() || entry.isFIFO()) {
			throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import archive extraction produced a forbidden entry');
		}
	}
}

function walk(root: string): string[] {
	const output: string[] = [];
	for (const dirent of readdirSync(root, { withFileTypes: true })) {
		const path = join(root, dirent.name);
		output.push(path);
		if (dirent.isDirectory()) output.push(...walk(path));
	}
	return output;
}

export const preflight = preflightImportArchive;
export const preflightImport = preflightImportArchive;
export const listImportArchive = preflightImportArchive;
