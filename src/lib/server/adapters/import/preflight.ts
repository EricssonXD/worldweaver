import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statfsSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runProcess, runProcessToFile } from '$lib/server/adapters/runtime/process-runner';
import { WorldweaverError } from '$lib/server/core/errors';
import { detectImportRuntimeHints, normalizeImportArchivePath, validateImportArchive, type ImportArchiveEntry, type ImportRuntimeHints } from '$lib/server/use-cases/imports/contract';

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

export interface ImportExtractionContext {
	operationId?: string;
	sessionId?: string;
}

function invalid(message = 'Import archive failed preflight'): never {
	throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', message);
}
function forbidden(): never {
	throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import archive contains a forbidden entry');
}

function outputTail(value: string): string | undefined {
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(-8_192) : undefined;
}

function extractionError(error: unknown): Record<string, unknown> {
	return error instanceof Error
		? { errorName: error.name, errorMessage: error.message }
		: { errorName: typeof error, errorMessage: String(error) };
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

function assertNoFileAncestors(entries: ImportPreflightEntry[]): void {
	const files = new Set(entries.filter((entry) => entry.kind === 'file').map((entry) => entry.path));
	for (const entry of entries) {
		const parts = entry.path.split('/');
		for (let index = 1; index < parts.length; index++) {
			if (files.has(parts.slice(0, index).join('/'))) invalid('Archive contains a file ancestor for another entry');
		}
	}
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
		assertNoFileAncestors(entries);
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
	assertNoFileAncestors(entries);
	return { entries, expandedBytes };
}

const LEGACY_WORLD_ROOTS = new Set(['world', 'world_nether', 'world_the_end']);
const LEGACY_DIRECT_MARKERS = new Set(['level.dat', 'region', 'playerdata', 'data', 'dim-1', 'dim1', 'session.lock']);
function isLegacyDirectMarker(name: string): boolean {
	return LEGACY_DIRECT_MARKERS.has(name.toLocaleLowerCase('en-US'));
}
const LEGACY_OPTIONAL_ROOTS = new Set(['config', 'defaultconfigs', 'kubejs']);
const LEGACY_OPTIONAL_FILES = new Set(['ops.json', 'whitelist.json']);
const MAX_IMPORT_CANDIDATES = 64;
const MAX_IMPORT_CANDIDATE_DEPTH = 32;

type LegacyLayout = { kind: 'worlds'; rootPath: string; worldsPath: string; mode: 'direct' | 'named'; source: 'container' | 'root'; runtimeRootPath?: string };
export type ImportArchiveLayout = { kind: 'data'; rootPath: 'data' } | LegacyLayout;

/** Validate persisted layout data before it can reach archive or host joins. */
export function validateImportLayout(value: unknown): ImportArchiveLayout {
	if (!value || typeof value !== 'object') invalid('Import archive layout is invalid');
	const input = value as Record<string, unknown>;
	if (input.kind === 'data') {
		if (input.rootPath !== 'data') invalid('Import archive layout is invalid');
		return { kind: 'data', rootPath: 'data' };
	}
	if (input.kind !== 'worlds' || (input.mode !== 'direct' && input.mode !== 'named') || (input.source !== 'container' && input.source !== 'root')) {
		invalid('Import archive layout is invalid');
	}
	if (typeof input.rootPath !== 'string' || typeof input.worldsPath !== 'string') invalid('Import archive layout is invalid');
	const rootPath = input.rootPath;
	const worldsPath = input.worldsPath;
	const runtimeRootPath = input.runtimeRootPath === undefined ? undefined : input.runtimeRootPath;
	if (typeof runtimeRootPath !== 'undefined' && typeof runtimeRootPath !== 'string') invalid('Import archive layout is invalid');
	if (rootPath.length > MAX_IMPORT_CANDIDATE_DEPTH * 1024 || worldsPath.length > MAX_IMPORT_CANDIDATE_DEPTH * 1024 || (runtimeRootPath !== undefined && runtimeRootPath.length > MAX_IMPORT_CANDIDATE_DEPTH * 1024)) invalid('Import archive layout is invalid');
	if (rootPath) normalizeImportArchivePath(rootPath);
	if (worldsPath) normalizeImportArchivePath(worldsPath);
	else if (input.source !== 'root' || rootPath) invalid('Import archive layout is invalid');
	if (runtimeRootPath) normalizeImportArchivePath(runtimeRootPath);
	if (runtimeRootPath !== undefined && runtimeRootPath !== rootPath && !rootPath.startsWith(`${runtimeRootPath}/`)) invalid('Import archive layout is invalid');
	if (input.source === 'container' && worldsPath !== (rootPath ? `${rootPath}/worlds` : 'worlds')) invalid('Import archive layout is invalid');
	if (input.source === 'root' && worldsPath !== rootPath) invalid('Import archive layout is invalid');
	return { kind: 'worlds', rootPath, worldsPath, mode: input.mode, source: input.source, ...(runtimeRootPath === undefined ? {} : { runtimeRootPath }) };
}

export interface ImportRootCandidate {
	rootPath: string;
	worldsPath: string;
	layout: LegacyLayout;
	evidence: Array<'server.properties' | 'launcher' | 'manual'>;
	worldRoots: string[];
}

export interface ImportPreflightStats {
	entries: ImportPreflightEntry[];
	/** Raw archive entries retained for bounded extraction; never exposed to clients. */
	archiveEntries: ImportPreflightEntry[];
	runtimeHints: ImportRuntimeHints;
	fileCount: number;
	expandedBytes: number;
	compressedBytes: number;
	requiredBytes: number;
}

export type ImportPreflightResult =
	| ({ ok: true; status: 'ready'; layout: ImportArchiveLayout } & ImportPreflightStats)
	| ({ ok: false; status: 'selection_required'; candidates: ImportRootCandidate[] } & ImportPreflightStats)
	| ({ ok: false; status: 'root_not_found'; candidates: [] } & ImportPreflightStats);

function archiveParent(path: string): string {
	const parts = path.split('/');
	return parts.length === 1 ? '' : parts.slice(0, -1).join('/');
}

function archiveBase(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

function runtimeRootFor(entries: ImportPreflightEntry[], layout: LegacyLayout): string | undefined {
	const parts = layout.rootPath ? layout.rootPath.split('/') : [];
	for (let length = parts.length; length >= 0; length--) {
		const candidate = parts.slice(0, length).join('/');
		const hasMarker = entries.some((entry) => {
			if (entry.kind !== 'file' || archiveParent(entry.path) !== candidate) return false;
			const name = archiveBase(entry.path).toLocaleLowerCase('en-US');
			return name === 'server.properties' || name === 'manifest.json' || name.endsWith('.sh');
		});
		if (hasMarker) return candidate;
	}
	return undefined;
}

const EXCLUDED_IMPORT_COMPONENTS = new Set(['mods', 'libraries', 'logs', 'crash-reports', 'secrets']);
const EXCLUDED_IMPORT_BASENAMES = new Set(['server.properties', 'eula.txt', '.env', 'compose.yaml', 'compose.yml', 'docker-compose.yml', 'shard.json', 'manifest.json', 'modrinth.index.json', 'pack.toml', 'version.json', 'fabric-server-launch.properties', 'user_jvm_args.txt']);

function isExcludedImportedPath(path: string): boolean {
	const parts = path.toLocaleLowerCase('en-US').split('/');
	const base = parts[parts.length - 1];
	return parts.some((part) => EXCLUDED_IMPORT_COMPONENTS.has(part)) || EXCLUDED_IMPORT_BASENAMES.has(base) || base.endsWith('.jar') || base.endsWith('.sh');
}

function isBelow(path: string, prefix: string): boolean {
	return prefix === '' ? true : path.startsWith(`${prefix}/`);
}

function hasWorldMarker(entries: ImportPreflightEntry[], entry: ImportPreflightEntry): boolean {
	const name = archiveBase(entry.path).toLocaleLowerCase('en-US');
	if (entry.kind === 'file') return isLegacyDirectMarker(name);
	if (!['region', 'playerdata', 'data'].includes(name)) return false;
	return entries.some((child) => child.kind === 'file' && isBelow(child.path, entry.path) && child.path !== entry.path);
}

function layoutForWorlds(entries: ImportPreflightEntry[], worldsPath: string): LegacyLayout | undefined {
	const prefix = worldsPath ? `${worldsPath}/` : '';
	const descendants = entries.filter((entry) => isBelow(entry.path, worldsPath) && entry.path !== worldsPath)
		.map((entry) => prefix ? entry.path.slice(prefix.length).split('/')[0] : entry.path.split('/')[0]);
	const namedRoots = [...new Set(descendants.filter((name) => LEGACY_WORLD_ROOTS.has(name)))].filter((name) =>
		entries.some((entry) => isBelow(entry.path, `${worldsPath ? `${worldsPath}/` : ''}${name}`) && hasWorldMarker(entries, entry))
	);
	const direct = entries.some((entry) => isBelow(entry.path, worldsPath) && entry.path !== worldsPath && hasWorldMarker(entries, entry) &&
		(prefix ? entry.path.slice(prefix.length).split('/').length === 1 : entry.path.split('/').length === 1));
	if (namedRoots.length && direct) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive has an ambiguous worlds/ layout');
	if (!namedRoots.length && !direct) return undefined;
	return {
		kind: 'worlds',
		rootPath: archiveParent(worldsPath),
		worldsPath,
		mode: namedRoots.length ? 'named' : 'direct',
		source: 'container'
	};
}

function layoutCandidates(entries: ImportPreflightEntry[]): LegacyLayout[] {
	const layouts = new Map<string, LegacyLayout>();
	const add = (layout: LegacyLayout): void => {
		const key = `${layout.rootPath}\0${layout.worldsPath}\0${layout.mode}`;
		if (!layouts.has(key)) {
			layouts.set(key, layout);
			if (layouts.size > MAX_IMPORT_CANDIDATES) invalid('Import archive contains too many candidate roots');
		}
	};
	const worldsPaths = new Set<string>();
	for (const entry of entries) {
		const parts = entry.path.split('/');
		const worldsIndex = parts.indexOf('worlds');
		if (worldsIndex >= 0 && !parts.slice(0, worldsIndex).includes('data')) {
			worldsPaths.add(parts.slice(0, worldsIndex + 1).join('/'));
			if (worldsPaths.size > MAX_IMPORT_CANDIDATES) invalid('Import archive contains too many candidate roots');
		}
		for (let index = 0; index < parts.length - 1; index++) {
			if (!LEGACY_WORLD_ROOTS.has(parts[index].toLocaleLowerCase('en-US')) || parts.slice(0, index).some((part) => part.toLocaleLowerCase('en-US') === 'data' || part.toLocaleLowerCase('en-US') === 'worlds')) continue;
			const rootPath = parts.slice(0, index).join('/');
			const worldPath = `${rootPath ? `${rootPath}/` : ''}${parts[index]}`;
			const hasMarker = entries.some((candidate) => isBelow(candidate.path, worldPath) && candidate.path !== worldPath && hasWorldMarker(entries, candidate));
			if (hasMarker) add({ kind: 'worlds', rootPath, worldsPath: rootPath, mode: 'named', source: 'root' });
		}
	}
	for (const worldsPath of worldsPaths) {
		const layout = layoutForWorlds(entries, worldsPath);
		if (layout) add(layout);
	}
	for (const entry of entries) {
		if (entry.kind !== 'file' || !isLegacyDirectMarker(archiveBase(entry.path))) continue;
		const parent = archiveParent(entry.path);
		if (LEGACY_WORLD_ROOTS.has(archiveBase(parent)) || archiveBase(parent) === 'worlds' || (parent !== 'data' && parent.split('/').includes('data'))) continue;
		add({ kind: 'worlds', rootPath: parent, worldsPath: parent, mode: 'direct', source: 'root' });
	}
	return [...layouts.values()];
}

function candidateEvidence(entries: ImportPreflightEntry[], layout: LegacyLayout): ImportRootCandidate | undefined {
	const root = layout.rootPath;
	const runtimeRootPath = runtimeRootFor(entries, layout) ?? root;
	const properties = entries.some((entry) => entry.kind === 'file' && archiveBase(entry.path).toLocaleLowerCase('en-US') === 'server.properties' && archiveParent(entry.path) === runtimeRootPath);
	const launcher = entries.some((entry) => {
		if (entry.kind !== 'file' || !archiveBase(entry.path).toLocaleLowerCase('en-US').endsWith('.sh')) return false;
		const relative = runtimeRootPath ? entry.path.slice(`${runtimeRootPath}/`.length) : entry.path;
		return isBelow(entry.path, runtimeRootPath) && relative.split('/').length <= 4;
	});
	const evidence = properties ? ['server.properties' as const] : launcher ? ['launcher' as const] : ['manual' as const];
	const candidateLayout = { ...layout, runtimeRootPath };
	const worldsPrefix = layout.worldsPath ? `${layout.worldsPath}/` : '';
	const worldRoots = layout.mode === 'direct'
		? ['world']
		: [...new Set(entries.filter((entry) => isBelow(entry.path, layout.worldsPath) && entry.path !== layout.worldsPath)
			.map((entry) => worldsPrefix ? entry.path.slice(worldsPrefix.length).split('/')[0] : entry.path.split('/')[0])
			.filter((name) => LEGACY_WORLD_ROOTS.has(name)))].sort();
	return { rootPath: root, worldsPath: layout.worldsPath, layout: candidateLayout, evidence: [...evidence], worldRoots };
}

function discoverCandidates(entries: ImportPreflightEntry[]): ImportRootCandidate[] {
	const candidates = layoutCandidates(entries).map((layout) => candidateEvidence(entries, layout)).filter((candidate): candidate is ImportRootCandidate => Boolean(candidate));
	const byRoot = new Map<string, Set<string>>();
	for (const candidate of candidates) {
		const key = `${candidate.rootPath}\0${candidate.worldsPath}`;
		const modes = byRoot.get(key) ?? new Set<string>();
		modes.add(candidate.layout.mode);
		byRoot.set(key, modes);
	}
	if ([...byRoot.values()].some((modes) => modes.size > 1)) invalid('Import archive has mixed direct and named world roots');
	const unique = new Map(candidates.map((candidate) => [`${candidate.rootPath}\0${candidate.worldsPath}`, candidate]));
	const result = [...unique.values()].sort((a, b) => `${a.rootPath}/${a.worldsPath}`.localeCompare(`${b.rootPath}/${b.worldsPath}`));
	if (result.length > MAX_IMPORT_CANDIDATES || result.some((candidate) => candidate.rootPath.split('/').filter(Boolean).length > MAX_IMPORT_CANDIDATE_DEPTH || candidate.worldsPath.split('/').filter(Boolean).length > MAX_IMPORT_CANDIDATE_DEPTH)) invalid('Import archive contains too many candidate roots');
	return result;
}

function normalizeImportEntries(entries: ImportPreflightEntry[], layout: ImportArchiveLayout): ImportPreflightEntry[] {
	const normalized = new Map<string, ImportPreflightEntry>();
	const add = (path: string, kind: 'file' | 'directory', size = 0): void => {
		const previous = normalized.get(path);
		if (previous && (previous.kind !== kind || previous.size !== size)) {
			throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', `Archive layout maps multiple entries to ${path}`);
		}
		if (!previous) normalized.set(path, { path, kind, size });
	};
	if (layout.kind === 'data') {
		for (const entry of entries) {
			if (entry.path === 'data' || isBelow(entry.path, 'data')) add(entry.path, entry.kind, entry.size);
		}
		return [...normalized.values()];
	}

	const runtimeRoot = layout.runtimeRootPath ?? layout.rootPath;
	const runtimePrefix = runtimeRoot ? `${runtimeRoot}/` : '';
	const sourcePrefix = layout.source === 'root' ? runtimePrefix : `${layout.worldsPath}/`;
	add('data', 'directory');
	if (layout.mode === 'direct') add('data/world', 'directory');

	for (const entry of entries) {
		if (runtimeRoot && entry.path !== runtimeRoot && !isBelow(entry.path, runtimeRoot)) continue;
		if (entry.path === runtimeRoot || (layout.source !== 'root' && entry.path === layout.worldsPath)) continue;
		const relativeToRuntime = runtimePrefix ? entry.path.slice(runtimePrefix.length) : entry.path;
		if (!relativeToRuntime) continue;

		if (layout.source !== 'root' && isBelow(entry.path, layout.worldsPath)) {
			const relative = entry.path.slice(sourcePrefix.length);
			add(layout.mode === 'direct' ? `data/world/${relative}` : `data/${relative}`, entry.kind, entry.size);
			continue;
		}

		const first = relativeToRuntime.split('/')[0];
		if (layout.source === 'root' && layout.mode === 'direct' && isLegacyDirectMarker(first)) {
			add(`data/world/${relativeToRuntime}`, entry.kind, entry.size);
		} else {
			add(`data/${relativeToRuntime}`, entry.kind, entry.size);
		}
	}
	return [...normalized.values()];
}

const RUNTIME_METADATA_NAMES = new Set(['manifest.json', 'modrinth.index.json', 'pack.toml', 'server.properties', 'fabric-server-launch.properties', 'user_jvm_args.txt', 'version.json']);

function withNormalizedRuntimeHints(hints: ImportRuntimeHints, entries: ImportPreflightEntry[], runtimeAvailable = false): ImportRuntimeHints {
	const normalized = detectImportRuntimeHints(entries);
	return {
		...hints,
		...(normalized.customServer ? { customServer: normalized.customServer } : {}),
		...(runtimeAvailable || normalized.customServer ? { runtimeAvailable: true } : {})
	};
}

async function readRuntimeMetadata(
	archivePath: string,
	format: ArchiveFormat,
	entries: ImportPreflightEntry[],
	limits: typeof IMPORT_PREFLIGHT_LIMITS,
	deadline: number
): Promise<Record<string, string>> {
	const metadata: Record<string, string> = {};
	let filesRead = 0;
	for (const entry of entries) {
		if (filesRead >= 32 || Date.now() >= deadline) break;
		if (entry.kind !== 'file' || entry.size > limits.maxMetadataBytes || !RUNTIME_METADATA_NAMES.has(archiveBase(entry.path).toLocaleLowerCase('en-US'))) continue;
		filesRead++;
		const args = format === 'zip'
			? ['-p', archivePath, entry.path]
			: format === 'tar.zst'
				? ['--zstd', '-xOf', archivePath, '--', entry.path]
				: ['-xOf', archivePath, '--', entry.path];
		try {
			const result = await runProcess({ executable: format === 'zip' ? 'unzip' : 'tar', args, timeoutMs: Math.max(1, Math.min(limits.maxDurationMs, deadline - Date.now())), maxOutputBytes: limits.maxMetadataBytes + 1 });
			if (result.exitCode === 0 && result.stdout.length <= limits.maxMetadataBytes) metadata[entry.path] = result.stdout;
		} catch {
			// Metadata is advisory; malformed or unreadable hints never fail a valid archive.
		}
	}
	return metadata;
}

function isCanonicalDataRoot(entries: ImportPreflightEntry[]): boolean {
	if (!entries.some((entry) => entry.path === 'data' && entry.kind === 'directory')) return false;
	if (entries.some((entry) => entry.path !== 'data' && !entry.path.includes('/') && isLegacyDirectMarker(entry.path))) return false;
	return !entries.some((entry) => {
		if (entry.kind === 'directory' && entry.path === 'data') return false;
		if (!isBelow(entry.path, 'data')) return false;
		const relative = entry.path.slice('data/'.length);
		return !relative.includes('/') && isLegacyDirectMarker(relative);
	});
}

function checkDisk(root: string, required: number, reservation?: number, phase = 'preflight'): void {
	if (reservation !== undefined && (!Number.isSafeInteger(reservation) || reservation < required)) {
		throw new WorldweaverError('IMPORT_RESERVATION_CONFLICT', 'Import disk reservation is insufficient');
	}
	try {
		const fs = statfsSync(root);
		const available = fs.bavail * fs.bsize;
		if (available < required) {
			console.warn('[import] disk-space-check-failed', { phase, availableBytes: available, requiredBytes: required, reservedBytes: reservation ?? null });
			throw new WorldweaverError('IMPORT_DISK_SPACE', 'Insufficient disk space for import');
		}
	} catch (err) {
		if (err instanceof WorldweaverError) throw err;
		console.warn('[import] disk-space-check-unavailable', { phase, requiredBytes: required, reservedBytes: reservation ?? null });
		throw new WorldweaverError('IMPORT_DISK_SPACE', 'Unable to verify import disk space');
	}
}

function selectedLayoutHasWorldData(entries: ImportPreflightEntry[], layout: ImportArchiveLayout): boolean {
	if (layout.kind === 'data') return entries.some((entry) => entry.path === 'data' && entry.kind === 'directory');
	const prefix = layout.source === 'root' ? layout.rootPath : layout.worldsPath;
	const descendants = entries.filter((entry) => prefix ? isBelow(entry.path, prefix) && entry.path !== prefix : true)
		.map((entry) => prefix ? entry.path.slice(`${prefix}/`.length) : entry.path);
	if (layout.mode === 'direct') return descendants.some((path) => !path.includes('/') && isLegacyDirectMarker(path));
	return descendants.some((path) => LEGACY_WORLD_ROOTS.has(path.split('/')[0]));
}

function normalizeSelectedEntries(entries: ImportPreflightEntry[], value: unknown): { layout: ImportArchiveLayout; entries: ImportPreflightEntry[] } {
	const validated = validateImportLayout(value);
	const runtimeRootPath = validated.kind === 'worlds' && validated.runtimeRootPath === undefined ? (runtimeRootFor(entries, validated) ?? validated.rootPath) : undefined;
	const layout = runtimeRootPath === undefined ? validated : { ...validated, runtimeRootPath };
	if (!selectedLayoutHasWorldData(entries, layout)) invalid('Selected import root is not present in the archive');
	const normalized = normalizeImportEntries(entries, layout);
	validateImportArchive(normalized);
	return { layout, entries: normalized };
}

export interface PreflightInput {
	archivePath: string;
	diskRoot?: string;
	reservedBytes?: number;
	limits?: Partial<typeof IMPORT_PREFLIGHT_LIMITS>;
	/** Exact server-persisted layout; when set, root discovery is bypassed. */
	selectedLayout?: ImportArchiveLayout | Record<string, unknown>;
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
		if (format !== 'zip') {
			checkDisk(
				input.diskRoot ?? input.archivePath,
				archiveSize + Math.min(limits.maxExpandedBytes, archiveSize * limits.maxCompressionRatio) + limits.rollbackMarginBytes,
				input.reservedBytes,
				'decompression-ceiling'
			);
		}
		let parsed: { entries: ImportPreflightEntry[]; expandedBytes: number };
		if (format === 'zip') {
			parsed = await parseZip(input.archivePath, limits, deadline);
			const integrity = await runProcess({ executable: 'unzip', args: ['-tqq', input.archivePath], timeoutMs: limits.maxDurationMs, maxOutputBytes: 4096 });
			if (integrity.exitCode !== 0) invalid('ZIP integrity check failed');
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
		const runtimeHints = detectImportRuntimeHints(parsed.entries, await readRuntimeMetadata(input.archivePath, format, parsed.entries, limits, deadline));
		if (Date.now() > deadline) invalid('Import archive preflight timed out');
		const requiredBytes = archiveSize + parsed.expandedBytes + limits.rollbackMarginBytes;
		checkDisk(input.diskRoot ?? rawPath, requiredBytes, input.reservedBytes, 'verified-expanded-size');
		const canonical = isCanonicalDataRoot(parsed.entries);
		if (input.selectedLayout !== undefined) {
			const candidates = discoverCandidates(parsed.entries);
			if (canonical && candidates.length) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Archive mixes canonical data/ and legacy world roots');
			const selected = normalizeSelectedEntries(parsed.entries, input.selectedLayout);
			if (canonical !== (selected.layout.kind === 'data')) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Selected import layout does not match the archive');
			const selectedRuntimeHints = withNormalizedRuntimeHints(runtimeHints, selected.entries, selected.layout.kind === 'worlds' && selected.layout.runtimeRootPath !== undefined);
			return { ok: true, status: 'ready', layout: selected.layout, entries: selected.entries, archiveEntries: parsed.entries, runtimeHints: selectedRuntimeHints, fileCount: selected.entries.filter((entry) => entry.kind === 'file').length, expandedBytes: parsed.expandedBytes, compressedBytes: archiveSize, requiredBytes };
		}
		const candidates = discoverCandidates(parsed.entries);
		if (canonical && candidates.length) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Archive mixes canonical data/ and legacy world roots');
		if (canonical) {
			const entries = normalizeImportEntries(parsed.entries, { kind: 'data', rootPath: 'data' });
			validateImportArchive(entries);
			return { ok: true, status: 'ready', layout: { kind: 'data', rootPath: 'data' }, entries, archiveEntries: parsed.entries, runtimeHints: withNormalizedRuntimeHints(runtimeHints, entries), fileCount: entries.filter((entry) => entry.kind === 'file').length, expandedBytes: parsed.expandedBytes, compressedBytes: archiveSize, requiredBytes };
		}
		const properties = candidates.filter((candidate) => candidate.evidence.includes('server.properties'));
		const launchers = candidates.filter((candidate) => candidate.evidence.includes('launcher'));
		const selected = properties.length === 1 ? properties[0] : properties.length === 0 && launchers.length === 1 ? launchers[0] : undefined;
		if (!selected) {
			if (!candidates.length) throw new WorldweaverError('IMPORT_ROOT_NOT_FOUND', 'Import archive contains no supported world root');
			return { ok: false, status: 'selection_required', candidates, entries: [], archiveEntries: parsed.entries, runtimeHints, fileCount: 0, expandedBytes: parsed.expandedBytes, compressedBytes: archiveSize, requiredBytes };
		}
		const entries = normalizeImportEntries(parsed.entries, selected.layout);
		validateImportArchive(entries);
		const selectedRuntimeHints = withNormalizedRuntimeHints(runtimeHints, entries, selected.layout.kind === 'worlds' && selected.layout.runtimeRootPath !== undefined);
		return { ok: true, status: 'ready', layout: selected.layout, entries, archiveEntries: parsed.entries, runtimeHints: selectedRuntimeHints, fileCount: entries.filter((entry) => entry.kind === 'file').length, expandedBytes: parsed.expandedBytes, compressedBytes: archiveSize, requiredBytes };
	} catch (err) {
		if (err instanceof WorldweaverError) throw err;
		throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive failed preflight');
	} finally {
		try { rmSync(rawPath, { force: true }); } catch { /* best effort */ }
	}
}

function removeExcludedImportEntries(root: string): void {
	for (const path of walk(root).sort((a, b) => b.length - a.length)) {
		if (!existsSync(path)) continue;
		const relativePath = path.slice(root.length + (root.endsWith('/') ? 0 : 1));
		if (relativePath && isExcludedImportedPath(relativePath)) rmSync(path, { recursive: true, force: true });
	}
}

function preserveRuntimeFiles(destination: string, layout: ImportArchiveLayout): void {
	if (layout.kind === 'data' || layout.runtimeRootPath === undefined) return;
	const runtimeRoot = layout.runtimeRootPath ? join(destination, layout.runtimeRootPath) : destination;
	const data = join(destination, 'data');
	if (!existsSync(runtimeRoot)) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Preserved runtime root is missing from the archive');
	mkdirSync(data, { recursive: true, mode: 0o700 });
	const source = layout.source === 'root' ? null : join(destination, layout.worldsPath);
	for (const entry of readdirSync(runtimeRoot, { withFileTypes: true })) {
		const sourcePath = join(runtimeRoot, entry.name);
		if (sourcePath === source || sourcePath === data) continue;
		const target = join(data, entry.name);
		if (existsSync(target)) continue;
		renameSync(sourcePath, target);
	}
}

function normalizeImportedServerProperties(destination: string): void {
	const path = join(destination, 'data', 'server.properties');
	if (!existsSync(path)) return;
	const source = readFileSync(path, 'utf8');
	const newline = source.includes('\r\n') ? '\r\n' : '\n';
	const normalized = source.split(/\r?\n/).map((line) => /^\s*level-name\s*=/.test(line) ? line.replace(/^(\s*level-name\s*=\s*).*$/, '$1world') : line).join(newline);
	if (normalized !== source) writeFileSync(path, normalized, { mode: 0o600 });
}

function normalizeExtractedImport(destination: string, layout: ImportArchiveLayout, preserveRuntime = true): void {
	if (layout.kind === 'data') {
		const data = join(destination, 'data');
		if (!preserveRuntime && existsSync(data)) removeExcludedImportEntries(data);
		if (preserveRuntime) normalizeImportedServerProperties(destination);
		return;
	}
	const data = join(destination, 'data');
	const root = layout.rootPath ? join(destination, layout.rootPath) : destination;
	const source = layout.source === 'root' ? root : join(destination, layout.worldsPath);
	const rawDataName = '.worldweaver-source-data';
	const rawData = join(destination, rawDataName);
	if (existsSync(data) && source !== data) {
		if (source !== destination || existsSync(rawData)) throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Extracted import has a competing data/ root');
		renameSync(data, rawData);
	}
	const children = readdirSync(source, { withFileTypes: true });
	mkdirSync(data, { recursive: true, mode: 0o700 });
	const moveOptional = (): void => {
		if (source === data) return;
		for (const name of [...LEGACY_OPTIONAL_ROOTS, ...LEGACY_OPTIONAL_FILES]) {
			const optional = join(root, name);
			if (existsSync(optional)) renameSync(optional, join(data, name));
		}
	};
	if (layout.mode === 'direct') {
		const world = join(data, 'world');
		mkdirSync(world, { recursive: true, mode: 0o700 });
		for (const child of children) {
			const sourceName = child.name === rawDataName ? 'data' : child.name;
			if (isLegacyDirectMarker(sourceName)) renameSync(join(source, child.name), join(world, sourceName));
			else if (preserveRuntime) renameSync(join(source, child.name), join(layout.source === 'container' ? world : data, child.name));
		}
		if (layout.source === 'container') rmSync(source, { recursive: true, force: true });
	} else {
		for (const child of children) {
			if (LEGACY_WORLD_ROOTS.has(child.name)) renameSync(join(source, child.name), join(data, child.name));
			else if (preserveRuntime) renameSync(join(source, child.name), join(data, child.name));
		}
		if (layout.source === 'container') rmSync(source, { recursive: true, force: true });
	}
	moveOptional();
	if (!preserveRuntime) removeExcludedImportEntries(data);
	if (preserveRuntime) {
		preserveRuntimeFiles(destination, layout);
		normalizeImportedServerProperties(destination);
	}
}

async function extractZipEntries(
	archivePath: string,
	destination: string,
	entries: ImportPreflightEntry[],
	timeoutMs: number,
	context: ImportExtractionContext
): Promise<void> {
	for (const entry of entries) {
		if (entry.kind !== 'file') continue;
		const outputPath = join(destination, entry.path);
		mkdirSync(dirname(outputPath), { recursive: true, mode: 0o700 });
		const result = await runProcessToFile({ executable: 'unzip', args: ['-p', archivePath, entry.path.replace(/[\\*?\[\]]/g, '\\$&')], outputPath, maxOutputBytes: entry.size, timeoutMs, env: { LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' } });
		if (result.exitCode !== 0 || result.bytes !== entry.size) {
			console.warn('[import] extract-entry-failed', {
				...context,
				executable: 'unzip',
				entryPath: entry.path,
				exitCode: result.exitCode,
				expectedBytes: entry.size,
				receivedBytes: result.bytes,
				stderr: outputTail(result.stderr)
			});
			throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Archive entry size does not match its verified metadata');
		}
	}
}

export async function extractImportArchive(
	archivePath: string,
	destination: string,
	layoutOrTimeout: ImportArchiveLayout | number = IMPORT_PREFLIGHT_LIMITS.maxDurationMs,
	timeoutArg = IMPORT_PREFLIGHT_LIMITS.maxDurationMs,
	archiveEntries?: ImportPreflightEntry[],
	preserveRuntime = true,
	context: ImportExtractionContext = {}
): Promise<void> {
	const started = Date.now();
	let phase = 'validate-layout';
	let format: ArchiveFormat | undefined;
	let layout: ImportArchiveLayout | undefined;
	let extractedBytes = 0;
	try {
		if (typeof layoutOrTimeout === 'number') throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'A verified import layout is required for extraction');
		layout = validateImportLayout(layoutOrTimeout);
		const timeoutMs = timeoutArg;
		mkdirSync(destination, { recursive: true, mode: 0o700 });
		phase = 'detect-format';
		format = await detectArchiveFormat(archivePath);
		console.info('[import] extract-start', {
			...context,
			format,
			layout: layout.kind === 'data' ? layout : {
				kind: layout.kind,
				rootPath: layout.rootPath,
				worldsPath: layout.worldsPath,
				mode: layout.mode,
				source: layout.source,
				runtimeRootPath: layout.runtimeRootPath
			}
		});
		if (format === 'zip') {
			phase = 'zip-integrity';
			const integrity = await runProcess({ executable: 'unzip', args: ['-tqq', archivePath], timeoutMs, maxOutputBytes: 4096 });
			if (integrity.exitCode !== 0) {
				console.warn('[import] extract-integrity-failed', {
					...context,
					executable: 'unzip',
					format,
					exitCode: integrity.exitCode,
					stderr: outputTail(integrity.stderr),
					stdout: outputTail(integrity.stdout)
				});
				throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'ZIP integrity check failed');
			}
			phase = 'zip-entries';
			const rawEntries = archiveEntries ?? (await preflightImportArchive({ archivePath, diskRoot: destination, selectedLayout: layout })).archiveEntries;
			await extractZipEntries(archivePath, destination, rawEntries, timeoutMs, context);
		} else {
			phase = 'archive-process';
			const result = await runProcess({ executable: 'tar', args: format === 'tar.zst' ? ['--zstd', '-xf', archivePath, '-C', destination, '--no-same-owner', '--no-same-permissions', '--keep-old-files'] : ['-xf', archivePath, '-C', destination, '--no-same-owner', '--no-same-permissions', '--keep-old-files'], timeoutMs, maxOutputBytes: 1024 });
			if (result.exitCode !== 0) {
				console.warn('[import] extract-process-failed', {
					...context,
					executable: 'tar',
					format,
					exitCode: result.exitCode,
					stderr: outputTail(result.stderr),
					stdout: outputTail(result.stdout)
				});
				throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive extraction failed');
			}
		}
		phase = 'validate-extracted-tree';
		let fileCount = 0;
		for (const path of walk(destination)) {
			const entry = lstatSync(path);
			if (!entry.isDirectory()) {
				fileCount++;
				if (entry.size > Number.MAX_SAFE_INTEGER - extractedBytes || (extractedBytes += entry.size) > IMPORT_PREFLIGHT_LIMITS.maxExpandedBytes) {
					throw new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Import archive exceeds the expanded size limit');
				}
			}
		}
		console.info('[import] extract-process-succeeded', { ...context, format, fileCount, extractedBytes });
		phase = 'normalize';
		normalizeExtractedImport(destination, layout, preserveRuntime);
		console.info('[import] extract-normalized', {
			...context,
			format,
			dataExists: existsSync(join(destination, 'data')),
			extractedBytes
		});
		phase = 'validate-normalized-tree';
		for (const path of walk(destination)) {
			const entry = lstatSync(path);
			if (entry.isSymbolicLink() || entry.isCharacterDevice() || entry.isBlockDevice() || entry.isFIFO()) {
				throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import archive extraction produced a forbidden entry');
			}
		}
		console.info('[import] extract-succeeded', { ...context, format, durationMs: Date.now() - started });
	} catch (error) {
		console.warn('[import] extract-failed', {
			...context,
			format,
			phase,
			durationMs: Date.now() - started,
			extractedBytes,
			dataExists: existsSync(join(destination, 'data')),
			...extractionError(error)
		});
		throw error;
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
