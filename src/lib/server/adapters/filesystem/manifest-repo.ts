import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { shardStorageRoot } from './root';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { WorldweaverError } from '$lib/server/core/errors';
import { validateSlug, validateDriver, validateJavaVersion } from '$lib/server/core/policies/validation';
import { readJsonFile, writeJsonAtomic } from './atomic';

// ── Schema validation ─────────────────────────────────────────────────

export interface ManifestValidationResult {
	valid: boolean;
	errors: string[];
}

/**
 * Validate a parsed manifest object against the schema.
 * Returns a list of error messages (empty = valid).
 */
export function validateManifest(data: unknown): ManifestValidationResult {
	const errors: string[] = [];

	if (data === null || data === undefined || typeof data !== 'object') {
		return { valid: false, errors: ['Manifest must be a non-null object'] };
	}

	const m = data as Record<string, unknown>;

	// schemaVersion
	if (m.schemaVersion === undefined) errors.push('Missing required field: schemaVersion');
	else if (m.schemaVersion !== 1) errors.push(`Unsupported schemaVersion: ${m.schemaVersion}`);

	// id
	if (typeof m.id !== 'string' || m.id.length === 0) errors.push('Missing or invalid required field: id');

	// slug
	if (typeof m.slug !== 'string') {
		errors.push('Missing required field: slug');
	} else {
		const slugResult = validateSlug(m.slug);
		if (!slugResult.success) errors.push(`Invalid slug: ${slugResult.issues.map(i => i.message).join(', ')}`);
	}

	// displayName
	if (typeof m.displayName !== 'string' || m.displayName.trim().length === 0) {
		errors.push('Missing or invalid required field: displayName');
	}

	// driver
	if (m.driver === undefined) {
		errors.push('Missing required field: driver');
	} else {
		const driverResult = validateDriver(m.driver);
		if (!driverResult.success) errors.push(`Invalid driver: ${driverResult.issues.map(i => i.message).join(', ')}`);
	}

	// createdAt
	if (typeof m.createdAt !== 'string' || m.createdAt.length === 0) {
		errors.push('Missing or invalid required field: createdAt');
	}

	// runtime
	if (typeof m.runtime !== 'object' || m.runtime === null) {
		errors.push('Missing required field: runtime');
	} else {
		const rt = m.runtime as Record<string, unknown>;
		if (typeof rt.projectName !== 'string') errors.push('runtime.projectName must be a string');
		if (typeof rt.containerName !== 'string') errors.push('runtime.containerName must be a string');
		if (rt.autoRestart !== undefined && typeof rt.autoRestart !== 'boolean') errors.push('runtime.autoRestart must be a boolean');
		if (rt.javaVersion !== undefined && !validateJavaVersion(rt.javaVersion).success) errors.push('runtime.javaVersion is invalid');
		if (typeof rt.image !== 'string' || rt.image.length === 0) errors.push('runtime.image is required');
		if (typeof rt.resources !== 'object' || rt.resources === null) errors.push('runtime.resources is required');
		if (!Array.isArray(rt.ports)) errors.push('runtime.ports must be an array');
	}

	// game
	if (typeof m.game !== 'object' || m.game === null) {
		errors.push('Missing required field: game');
	}

	return { valid: errors.length === 0, errors };
}

// ── Read / Write / Scan ────────────────────────────────────────────────

const MANIFEST_FILENAME = 'shard.json';

/**
 * Write a manifest to shard.json atomically.
 * Validates the manifest before writing.
 */
export function writeManifest(shardRoot: string, manifest: ShardManifestV1): void {
	const validation = validateManifest(manifest);
	if (!validation.valid) {
		throw new WorldweaverError(
			'SHARD_MANIFEST_INVALID',
			`Cannot write invalid manifest: ${validation.errors.join('; ')}`,
			{ errors: validation.errors }
		);
	}

	writeJsonAtomic(join(shardRoot, MANIFEST_FILENAME), manifest);
}

/**
 * Read and validate a manifest from a shard directory.
 * Returns null if the file doesn't exist or fails validation.
 */
export function readManifest(shardRoot: string): ShardManifestV1 | null {
	const path = join(shardRoot, MANIFEST_FILENAME);
	if (!existsSync(path)) return null;

	let data: unknown;
	try {
		data = readJsonFile(path);
	} catch {
		return null;
	}

	const validation = validateManifest(data);
	if (!validation.valid) return null;

	return data as ShardManifestV1;
}

/**
 * Result of a single manifest scan path.
 */
export interface ManifestScanEntry {
	shardRoot: string;
	manifest: ShardManifestV1;
}

export interface InvalidManifestEntry {
	shardRoot: string;
	errors: string[];
}

export interface ScanResult {
	valid: ManifestScanEntry[];
	invalid: InvalidManifestEntry[];
}

/**
 * Scan the entire servers directory tree under root.
 *
 * Reads every <family>/<slug>/shard.json and validates it.
 * Detects duplicate IDs and duplicate slugs and marks those as invalid.
 *
 * v0.1 uses O(number of shards) scan — acceptable for the single-host scale.
 */
export function scanManifests(root: string): ScanResult {
	const shardsDir = shardStorageRoot(root);
	if (!existsSync(shardsDir)) {
		return { valid: [], invalid: [] };
	}

	const entries: Array<{ shardRoot: string; data: unknown; parseErrors: string[] }> = [];
	const families = readdirSync(shardsDir, { withFileTypes: true });

	for (const family of families) {
		if (!family.isDirectory()) continue;
		const familyPath = join(shardsDir, family.name);
		const slugs = readdirSync(familyPath, { withFileTypes: true });

		for (const slug of slugs) {
			if (!slug.isDirectory()) continue;
			const shardRoot = join(familyPath, slug.name);
			const manifestPath = join(shardRoot, MANIFEST_FILENAME);

			if (!existsSync(manifestPath)) continue;

			let data: unknown;
			try {
				data = readJsonFile(manifestPath);
			} catch {
				entries.push({ shardRoot, data: null, parseErrors: ['File is not valid JSON'] });
				continue;
			}

			const validation = validateManifest(data);
			if (!validation.valid) {
				entries.push({ shardRoot, data, parseErrors: validation.errors });
			} else {
				entries.push({ shardRoot, data, parseErrors: [] });
			}
		}
	}

	// Gather valid entries and check for duplicates
	const validEntries: ManifestScanEntry[] = [];
	const idCount = new Map<string, number>();
	const slugCount = new Map<string, number>();

	for (const entry of entries) {
		if (entry.parseErrors.length > 0) continue;
		const m = entry.data as ShardManifestV1;
		idCount.set(m.id, (idCount.get(m.id) ?? 0) + 1);
		slugCount.set(m.slug, (slugCount.get(m.slug) ?? 0) + 1);
	}

	// Build results
	const valid: ManifestScanEntry[] = [];
	const invalid: InvalidManifestEntry[] = [];

	for (const entry of entries) {
		if (entry.parseErrors.length > 0) {
			invalid.push({ shardRoot: entry.shardRoot, errors: entry.parseErrors });
			continue;
		}

		const m = entry.data as ShardManifestV1;
		const dupErrors: string[] = [];

		if ((idCount.get(m.id) ?? 0) > 1) dupErrors.push(`Duplicate shard ID: ${m.id}`);
		if ((slugCount.get(m.slug) ?? 0) > 1) dupErrors.push(`Duplicate slug: ${m.slug}`);

		if (dupErrors.length > 0) {
			invalid.push({ shardRoot: entry.shardRoot, errors: dupErrors });
		} else {
			valid.push({ shardRoot: entry.shardRoot, manifest: m });
		}
	}

	return { valid, invalid };
}
