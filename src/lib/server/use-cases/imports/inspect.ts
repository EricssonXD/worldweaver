import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Catalog } from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';
import { inspectImportInventory, type ImportSourceMetadata, type ImportSourceInventory } from './contract';
import { validateImportCompatibility, type ImportCompatibilityResult } from './compatibility';
import { preflightImportArchive, type ImportPreflightResult, IMPORT_PREFLIGHT_LIMITS } from '$lib/server/adapters/import/preflight';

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
	const preflight = await preflightImportArchive({
		archivePath: input.archivePath,
		diskRoot: input.diskRoot,
		reservedBytes: input.reservedBytes,
		limits: input.limits
	});
	const inventory = inspectImportInventory(preflight.entries, input.metadata);
	const compatibility = input.target === undefined
		? undefined
		: await validateImportCompatibility({ target: input.target, catalog: input.catalog });
	return { inventory, preflight, ...(compatibility ? { compatibility } : {}) };
}

export const inspectImportArchive = inspectImport;
