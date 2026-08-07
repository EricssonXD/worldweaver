import { WorldweaverError } from '$lib/server/core/errors';

/** Version of the external archive envelope. It is intentionally independent of shard.json. */
export const IMPORT_ARCHIVE_SCHEMA_VERSION = 1 as const;
export const IMPORT_ARCHIVE_ROOT = 'data' as const;

export const IMPORT_WORLD_ROOTS = ['world', 'world_nether', 'world_the_end'] as const;
export const IMPORT_OPTIONAL_ROOTS = ['config', 'defaultconfigs', 'kubejs'] as const;
export const IMPORT_OPTIONAL_FILES = ['ops.json', 'whitelist.json'] as const;

/** Inventory is metadata only; U3 owns the larger archive/extraction limits. */
export const MAX_IMPORT_INVENTORY_ENTRIES = 10_000;
export const MAX_IMPORT_ENTRY_PATH_LENGTH = 1_024;
export const MAX_IMPORT_METADATA_VALUE_LENGTH = 256;

export type ImportArchiveEntryKind = 'file' | 'directory';

export interface ImportArchiveEntry {
	path: string;
	kind?: ImportArchiveEntryKind;
	size?: number;
}

export interface ImportArchiveManifest {
	schemaVersion: number;
	entries: readonly (ImportArchiveEntry | string)[];
}

export interface ImportArchiveValidation {
	schemaVersion: typeof IMPORT_ARCHIVE_SCHEMA_VERSION;
	entries: ImportArchiveEntry[];
	includedPaths: string[];
	optionalPaths: string[];
	warnings: string[];
}

function archiveError(message: string, details?: Record<string, unknown>): WorldweaverError {
	return new WorldweaverError('IMPORT_ARCHIVE_INVALID', message, details);
}

function forbiddenPath(message: string, path?: string): WorldweaverError {
	return new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', message, path ? { path } : undefined);
}

/**
 * Normalize archive names without using host path semantics. Backslashes are
 * rejected rather than converted, so a tar made on another OS cannot change
 * meaning at the Worldweaver boundary.
 */
export function normalizeImportArchivePath(value: unknown): string {
	if (typeof value !== 'string' || value.length === 0 || value.length > MAX_IMPORT_ENTRY_PATH_LENGTH) {
		throw archiveError('Archive entry path is invalid');
	}
	if (value.includes('\0') || value.includes('\\') || value.startsWith('/')) {
		throw archiveError('Archive entry path must be a relative POSIX path');
	}

	const hadTrailingSlash = value.endsWith('/');
	const path = hadTrailingSlash ? value.slice(0, -1) : value;
	const segments = path.split('/');
	if (!path || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
		throw archiveError('Archive entry path contains an invalid segment');
	}
	return path;
}

function entryFromUnknown(value: ImportArchiveEntry | string): ImportArchiveEntry {
	if (typeof value === 'string') return { path: normalizeImportArchivePath(value) };
	if (typeof value !== 'object' || value === null) throw archiveError('Archive entry is malformed');

	const path = normalizeImportArchivePath(value.path);
	const kind = value.kind ?? 'file';
	if (kind !== 'file' && kind !== 'directory') {
		throw forbiddenPath('Archive links, devices, and special entries are not allowed', path);
	}
	if (value.size !== undefined && (!Number.isSafeInteger(value.size) || value.size < 0)) {
		throw archiveError('Archive entry size is invalid', { path });
	}
	return { path, kind, ...(value.size === undefined ? {} : { size: value.size }) };
}

function isAllowedPath(path: string): boolean {
	if (path === IMPORT_ARCHIVE_ROOT) return true;
	if (!path.startsWith(`${IMPORT_ARCHIVE_ROOT}/`)) return false;
	const relative = path.slice(`${IMPORT_ARCHIVE_ROOT}/`.length);
	const root = relative.split('/')[0];
	return (IMPORT_WORLD_ROOTS as readonly string[]).includes(root) ||
		(IMPORT_OPTIONAL_ROOTS as readonly string[]).includes(root) ||
		(IMPORT_OPTIONAL_FILES as readonly string[]).includes(relative);
}

function isOptionalPath(path: string): boolean {
	if (!path.startsWith(`${IMPORT_ARCHIVE_ROOT}/`)) return false;
	const relative = path.slice(`${IMPORT_ARCHIVE_ROOT}/`.length);
	return (IMPORT_OPTIONAL_ROOTS as readonly string[]).some((root) => relative === root || relative.startsWith(`${root}/`)) ||
		(IMPORT_OPTIONAL_FILES as readonly string[]).includes(relative);
}

/**
 * Validate the versioned, data-only import envelope. This only validates the
 * listing/contract; archive parsing, links, quotas, and extraction belong to
 * the staging preflight unit.
 */
export function validateImportArchive(
	input: ImportArchiveManifest | readonly (ImportArchiveEntry | string)[]
): ImportArchiveValidation {
	const manifest: ImportArchiveManifest = Array.isArray(input)
		? { schemaVersion: IMPORT_ARCHIVE_SCHEMA_VERSION, entries: input }
		: input as ImportArchiveManifest;
	if (manifest.schemaVersion !== IMPORT_ARCHIVE_SCHEMA_VERSION || !Array.isArray(manifest.entries)) {
		throw archiveError(`Unsupported or malformed import archive schema (expected version ${IMPORT_ARCHIVE_SCHEMA_VERSION})`);
	}
	if (manifest.entries.length === 0 || manifest.entries.length > MAX_IMPORT_INVENTORY_ENTRIES) {
		throw archiveError('Import archive entry count is outside the supported bound');
	}

	const seen = new Set<string>();
	const caseFolded = new Set<string>();
	const entries = manifest.entries.map(entryFromUnknown);
	for (const entry of entries) {
		if (seen.has(entry.path) || caseFolded.has(entry.path.toLocaleLowerCase('en-US'))) {
			throw forbiddenPath('Duplicate or case-colliding archive entry', entry.path);
		}
		seen.add(entry.path);
		caseFolded.add(entry.path.toLocaleLowerCase('en-US'));
		if (!isAllowedPath(entry.path)) {
			throw forbiddenPath('Archive entry is outside the Worldweaver import allowlist', entry.path);
		}
	}

	const dataRoot = entries.find((entry) => entry.path === IMPORT_ARCHIVE_ROOT);
	if (!dataRoot || dataRoot.kind !== 'directory') {
		throw archiveError('Import archive must contain an explicit data/ directory root');
	}

	const includedPaths = entries.map((entry) => entry.path);
	const optionalPaths = includedPaths.filter(isOptionalPath);
	const warnings = includedPaths.some((path) => path === `${IMPORT_ARCHIVE_ROOT}/world` || path.startsWith(`${IMPORT_ARCHIVE_ROOT}/world/`))
		? []
		: ['Primary data/world was not detected; review the source before creating a shard.'];

	return { schemaVersion: IMPORT_ARCHIVE_SCHEMA_VERSION, entries, includedPaths, optionalPaths, warnings };
}

export interface ImportSourceMetadata {
	displayName?: unknown;
	slug?: unknown;
	minecraftVersion?: unknown;
	modpackProjectId?: unknown;
	modpackVersionId?: unknown;
	loader?: unknown;
	javaVersion?: unknown;
	memoryMb?: unknown;
	port?: unknown;
}

export interface UnverifiedSuggestion<T = string | number> {
	value: T;
	verified: false;
	source: 'source-metadata' | 'archive-layout';
}

export interface ImportSourceInventory {
	schemaVersion: typeof IMPORT_ARCHIVE_SCHEMA_VERSION;
	bounded: true;
	entriesScanned: number;
	totalBytes: number;
	worldRoots: string[];
	optionalPaths: string[];
	dimensions: { overworld: boolean; nether: boolean; theEnd: boolean };
	suggestions: Partial<Record<keyof ImportSourceMetadata, UnverifiedSuggestion>>;
	warnings: string[];
}

function safeMetadataValue(value: unknown): string | number | undefined {
	if (typeof value === 'string') {
		const trimmed = value.trim();
		return trimmed && trimmed.length <= MAX_IMPORT_METADATA_VALUE_LENGTH ? trimmed : undefined;
	}
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 65535) return value;
	return undefined;
}

/**
 * Produce bounded, informational source inventory. No returned suggestion is
 * verified, and the function deliberately emits no target runtime inputs.
 */
export function inspectImportInventory(
	input: ImportArchiveManifest | readonly (ImportArchiveEntry | string)[],
	metadata: ImportSourceMetadata = {}
): ImportSourceInventory {
	const validated = validateImportArchive(input);
	const worldRoots = IMPORT_WORLD_ROOTS.filter((root) =>
		validated.includedPaths.some((path) => path === `${IMPORT_ARCHIVE_ROOT}/${root}` || path.startsWith(`${IMPORT_ARCHIVE_ROOT}/${root}/`))
	);
	const dimensions = {
		overworld: worldRoots.includes('world'),
		nether: worldRoots.includes('world_nether'),
		theEnd: worldRoots.includes('world_the_end')
	};
	const totalBytes = validated.entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
	const suggestions: ImportSourceInventory['suggestions'] = {};
	for (const key of Object.keys(metadata) as (keyof ImportSourceMetadata)[]) {
		const value = safeMetadataValue(metadata[key]);
		if (value !== undefined) suggestions[key] = { value, verified: false, source: 'source-metadata' };
	}
	if (!suggestions.displayName && dimensions.overworld) {
		suggestions.displayName = { value: 'Imported Fabric world', verified: false, source: 'archive-layout' };
	}

	return {
		schemaVersion: IMPORT_ARCHIVE_SCHEMA_VERSION,
		bounded: true,
		entriesScanned: validated.entries.length,
		totalBytes,
		worldRoots,
		optionalPaths: validated.optionalPaths,
		dimensions,
		suggestions,
		warnings: validated.warnings
	};
}

export const validateImportArchiveContract = validateImportArchive;
export const inspectSourceInventory = inspectImportInventory;
