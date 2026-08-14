import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Catalog } from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';
import { IMPORT_ARCHIVE_SCHEMA_VERSION, inspectImportInventory, type ImportSourceMetadata, type ImportSourceInventory } from './contract';
import { validateImportCompatibility, type ImportCompatibilityResult } from './compatibility';
import { preflightImportArchive, type ImportPreflightResult, type ImportArchiveLayout, IMPORT_PREFLIGHT_LIMITS, validateImportLayout } from '$lib/server/adapters/import/preflight';

export interface InspectImportInput {
	archivePath: string;
	expectedSize?: number | null;
	expectedDigest?: string | null;
	diskRoot?: string;
	reservedBytes?: number;
	metadata?: ImportSourceMetadata;
	/** Reviewed exact target, when available; source metadata is never used here. */
	target?: unknown;
	catalog?: Catalog;
	limits?: Partial<typeof IMPORT_PREFLIGHT_LIMITS>;
	/** Exact persisted archive-relative layout for re-verification. */
	selectedLayout?: ImportArchiveLayout | Record<string, unknown>;
}

export interface ImportInspection {
	inventory: ImportSourceInventory;
	preflight: ImportPreflightResult;
	compatibility?: ImportCompatibilityResult;
}

async function digestFile(path: string): Promise<string> {
	const { createReadStream } = await import('node:fs');
	return new Promise((resolve, reject) => {
		const hash = createHash('sha256');
		const stream = createReadStream(path);
		stream.on('data', (chunk) => hash.update(chunk));
		stream.on('end', () => resolve(hash.digest('hex')));
		stream.on('error', reject);
	});
}

/** Verify the on-disk staged identity, then preflight and inspect only bounded entries. */
export async function inspectImport(input: InspectImportInput): Promise<ImportInspection> {
	let size: number;
	try { size = (await stat(input.archivePath)).size; } catch { throw new WorldweaverError('IMPORT_STAGING_FAILED', 'Staged import archive is unavailable'); }
	if (input.expectedSize !== undefined && input.expectedSize !== null && size !== input.expectedSize) {
		throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive size does not match the expected size');
	}
	if (input.expectedDigest) {
		if (!/^[0-9a-f]{64}$/.test(input.expectedDigest)) throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive checksum is invalid');
		if (await digestFile(input.archivePath) !== input.expectedDigest) throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive checksum does not match');
	}
	let selectedLayout: ImportArchiveLayout | undefined;
	if (input.selectedLayout !== undefined) {
		selectedLayout = validateImportLayout(input.selectedLayout);
		const persistedDigest = (input.selectedLayout as Record<string, unknown>).digest;
		if (persistedDigest !== undefined && persistedDigest !== input.expectedDigest) {
			throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Selected import layout does not match the staged archive');
		}
	}
	const preflight = await preflightImportArchive({
		archivePath: input.archivePath,
		diskRoot: input.diskRoot,
		reservedBytes: input.reservedBytes,
		limits: input.limits,
		selectedLayout
	});
	const inventory: ImportSourceInventory = preflight.status === 'selection_required'
		? {
			schemaVersion: IMPORT_ARCHIVE_SCHEMA_VERSION,
			bounded: true,
			entriesScanned: 0,
			totalBytes: 0,
			includedPaths: [],
			worldRoots: [],
			optionalPaths: [],
			dimensions: { overworld: false, nether: false, theEnd: false },
			suggestions: {},
			runtimeHints: { conflicts: [] },
			warnings: ['Choose an archive root before inspecting world data.']
		}
		: inspectImportInventory(preflight.entries, input.metadata, preflight.runtimeHints);
	const compatibility = input.target === undefined
		? undefined
		: await validateImportCompatibility({ target: input.target });
	return { inventory, preflight, ...(compatibility ? { compatibility } : {}) };
}

export const inspectImportArchive = inspectImport;
