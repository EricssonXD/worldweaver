import { WorldweaverError } from '$lib/server/core/errors';
import { DIRECT_MINECRAFT_DRIVER_IDS } from '$lib/shared/constants';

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
	return path === IMPORT_ARCHIVE_ROOT || path.startsWith(`${IMPORT_ARCHIVE_ROOT}/`);
}

function isOptionalPath(path: string): boolean {
	if (!path.startsWith(`${IMPORT_ARCHIVE_ROOT}/`)) return false;
	const relative = path.slice(`${IMPORT_ARCHIVE_ROOT}/`.length);
	return (IMPORT_OPTIONAL_ROOTS as readonly string[]).some((root) => relative === root || relative.startsWith(`${root}/`)) ||
		(IMPORT_OPTIONAL_FILES as readonly string[]).includes(relative);
}

/**
 * Validate the versioned import envelope. Every regular entry below data/ is
 * retained, including runtime files; archive parsing, links, quotas, and
 * extraction belong to the staging preflight unit.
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

export const DIRECT_IMPORT_DRIVER_IDS = DIRECT_MINECRAFT_DRIVER_IDS;
export const IMPORT_MINECRAFT_DRIVER_IDS = ['minecraft.custom', ...DIRECT_IMPORT_DRIVER_IDS] as const;

export type DirectImportDriverId = typeof DIRECT_IMPORT_DRIVER_IDS[number];
export type ImportMinecraftDriverId = typeof IMPORT_MINECRAFT_DRIVER_IDS[number];

export interface ImportSourceMetadata {
	displayName?: unknown;
	slug?: unknown;
	driver?: unknown;
	minecraftVersion?: unknown;
	modpackProjectId?: unknown;
	modpackVersionId?: unknown;
	loader?: unknown;
	loaderVersion?: unknown;
	customServer?: unknown;
	javaVersion?: unknown;
	memoryMb?: unknown;
	port?: unknown;
}

export interface ImportRuntimeHint {
	value: string;
	confidence: 'high';
	evidence: string[];
}

export interface ImportRuntimeConflict {
	field: 'driver' | 'minecraftVersion';
	values: string[];
	evidence: string[];
}

export interface ImportRuntimeHints {
	driver?: ImportRuntimeHint & { value: DirectImportDriverId };
	minecraftVersion?: ImportRuntimeHint;
	loaderVersion?: ImportRuntimeHint;
	customServer?: ImportRuntimeHint;
	runtimeAvailable?: boolean;
	conflicts: ImportRuntimeConflict[];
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
	includedPaths: string[];
	worldRoots: string[];
	optionalPaths: string[];
	dimensions: { overworld: boolean; nether: boolean; theEnd: boolean };
	suggestions: Partial<Record<keyof ImportSourceMetadata, UnverifiedSuggestion>>;
	runtimeHints: ImportRuntimeHints;
	warnings: string[];
}

const DRIVER_BY_MARKER: Record<string, DirectImportDriverId> = {
	paper: 'minecraft.paper',
	fabric: 'minecraft.fabric',
	forge: 'minecraft.forge',
	neoforge: 'minecraft.neoforge',
	quilt: 'minecraft.quilt',
	vanilla: 'minecraft.vanilla'
};

function addEvidence(target: Map<string, Set<string>>, value: string, evidence: string): void {
	const sources = target.get(value) ?? new Set<string>();
	sources.add(evidence.slice(0, MAX_IMPORT_METADATA_VALUE_LENGTH));
	target.set(value, sources);
}

function addDriverMarker(drivers: Map<string, Set<string>>, marker: string, evidence: string): void {
	const driver = DRIVER_BY_MARKER[marker];
	if (driver) addEvidence(drivers, driver, evidence);
}

function minecraftVersion(value: string): string | undefined {
	const match = value.match(/(?:^|[^0-9])(1\.\d{1,2}(?:\.\d{1,2})?)(?:$|[^0-9])/);
	return match?.[1];
}

/** Detect only bounded, high-confidence hints from names and already-read metadata. */
export function detectImportRuntimeHints(
	entries: readonly ImportArchiveEntry[],
	metadata: Readonly<Record<string, string>> = {}
): ImportRuntimeHints {
	const drivers = new Map<string, Set<string>>();
	const versions = new Map<string, Set<string>>();
	const loaderVersions = new Map<string, Set<string>>();
	const jars = new Map<string, Set<string>>();
	for (const entry of entries) {
		const path = entry.path.toLocaleLowerCase('en-US');
		const name = path.slice(path.lastIndexOf('/') + 1);
		if (entry.kind !== 'directory') {
			if (/(^|[-_.])paper(?:[-_.]|$)/.test(name)) addDriverMarker(drivers, 'paper', entry.path);
			if (name.includes('fabric-server') || name.includes('fabric-loader')) addDriverMarker(drivers, 'fabric', entry.path);
			if (name.includes('neoforge') || path.includes('/neoforged/')) addDriverMarker(drivers, 'neoforge', entry.path);
			else if (name.includes('forge') || path.includes('/minecraftforge/')) addDriverMarker(drivers, 'forge', entry.path);
			if (name.includes('quilt') || path.includes('/quiltmc/')) addDriverMarker(drivers, 'quilt', entry.path);
			if (name === 'server.jar' || name.includes('minecraft_server') || name === 'vanilla-server.jar') addDriverMarker(drivers, 'vanilla', entry.path);
		}
		if (entry.kind !== 'directory' && name.endsWith('.jar')) {
			const serverPath = entry.path.startsWith('data/') ? entry.path.slice('data/'.length) : entry.path;
			if (!serverPath.includes('/')) addEvidence(jars, serverPath, entry.path);
		}
		for (const source of [entry.path, name]) {
			const version = minecraftVersion(source);
			if (version && /(paper|fabric|forge|neoforge|quilt|minecraft|server)/.test(source.toLocaleLowerCase('en-US'))) addEvidence(versions, version, entry.path);
			const loader = source.match(/neoforge[-/]([0-9]+(?:\.[0-9]+)+)/i)?.[1];
			if (loader) addEvidence(loaderVersions, loader, entry.path);
		}
	}
	for (const [path, value] of Object.entries(metadata)) {
		const lower = value.toLocaleLowerCase('en-US');
		for (const marker of Object.keys(DRIVER_BY_MARKER)) {
			if (new RegExp(`\\b${marker}\\b`, 'i').test(lower)) addDriverMarker(drivers, marker, path);
		}
		for (const match of lower.matchAll(/(?:minecraft(?:[-_ ]?version)?|game[-_ ]?version)["']?\s*[=:]\s*["']?(1\.\d+(?:\.\d+)?)/gi)) addEvidence(versions, match[1], path);
		const directVersion = minecraftVersion(lower);
		if (directVersion && /(paper|fabric|forge|neoforge|quilt|minecraft|server|version)/.test(`${path} ${lower}`)) addEvidence(versions, directVersion, path);
	}
	const conflicts: ImportRuntimeConflict[] = [];
	const conflict = (field: ImportRuntimeConflict['field'], values: Map<string, Set<string>>): void => {
		if (values.size < 2) return;
		conflicts.push({
			field,
			values: [...values.keys()].sort(),
			evidence: [...values.values()].flatMap((items) => [...items]).slice(0, 16)
		});
	};
	conflict('driver', drivers);
	conflict('minecraftVersion', versions);
	const result: ImportRuntimeHints = { conflicts };
	if (drivers.size === 1) {
		const [value, evidence] = [...drivers.entries()][0];
		result.driver = { value: value as DirectImportDriverId, confidence: 'high', evidence: [...evidence].slice(0, 8) };
	}
	if (versions.size === 1) {
		const [value, evidence] = [...versions.entries()][0];
		result.minecraftVersion = { value, confidence: 'high', evidence: [...evidence].slice(0, 8) };
	}
	if (loaderVersions.size === 1) {
		const [value, evidence] = [...loaderVersions.entries()][0];
		result.loaderVersion = { value, confidence: 'high', evidence: [...evidence].slice(0, 8) };
	}
	const preferredJar = [...jars.keys()].find((path) => path.toLocaleLowerCase('en-US') === 'server.jar') ?? (jars.size === 1 ? [...jars.keys()][0] : undefined);
	if (preferredJar) {
		result.customServer = { value: preferredJar, confidence: 'high', evidence: [...(jars.get(preferredJar) ?? [])].slice(0, 8) };
		result.runtimeAvailable = true;
	}
	return result;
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
	metadata: ImportSourceMetadata = {},
	runtimeHints: ImportRuntimeHints = { conflicts: [] }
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
	if (runtimeHints.driver && !runtimeHints.conflicts.some((conflict) => conflict.field === 'driver')) {
		suggestions.driver = { value: runtimeHints.driver.value, verified: false, source: 'source-metadata' };
	}
	if (runtimeHints.minecraftVersion && !runtimeHints.conflicts.some((conflict) => conflict.field === 'minecraftVersion')) {
		suggestions.minecraftVersion = { value: runtimeHints.minecraftVersion.value, verified: false, source: 'source-metadata' };
	}
	if (runtimeHints.loaderVersion) suggestions.loaderVersion = { value: runtimeHints.loaderVersion.value, verified: false, source: 'source-metadata' };
	if (runtimeHints.customServer) suggestions.customServer = { value: runtimeHints.customServer.value, verified: false, source: 'source-metadata' };
	if (!suggestions.displayName && dimensions.overworld) {
		suggestions.displayName = { value: 'Imported Minecraft world', verified: false, source: 'archive-layout' };
	}

	return {
		schemaVersion: IMPORT_ARCHIVE_SCHEMA_VERSION,
		bounded: true,
		entriesScanned: validated.entries.length,
		totalBytes,
		includedPaths: validated.includedPaths,
		worldRoots,
		optionalPaths: validated.optionalPaths,
		dimensions,
		suggestions,
		runtimeHints,
		warnings: validated.warnings
	};
}

export const validateImportArchiveContract = validateImportArchive;
export const inspectSourceInventory = inspectImportInventory;
