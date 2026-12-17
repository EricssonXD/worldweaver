import type { Database } from 'bun:sqlite';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import { WorldweaverError } from '$lib/server/core/errors';
import { writeManifest, scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { createOperation } from '$lib/server/adapters/persistence/operation-store';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { shardFamily } from '$lib/server/core/shard';
import { shardStorageRoot } from '$lib/server/adapters/filesystem/root';
import { join } from 'node:path';

/**
 * Input for the create-shard use case.
 * These are the raw form values from the browser.
 */
export interface CreateShardFormInput {
	displayName: string;
	slug: string;
	driver: string;
	minecraftVersion?: string;
	loaderVersion?: string;
	customServer?: string;
	javaVersion?: string;
	memoryMb?: number;
	initMemoryMb?: number;
	cpuLimit?: number;
	port?: number;
	onlineMode?: boolean;
	whitelistEnabled?: boolean;
	modpackProjectId?: string;
	modpackVersionId?: string;
	curseforgeSlug?: string;
	curseforgeFileId?: string;
	ftbModpackId?: string;
	ftbVersionId?: string;
	/** Modrinth only: CDN URLs of mods the pack omits; resolved by the route, validated by the driver. */
	missingModUrls?: string[];
}

/**
 * Result of the create-shard use case.
 */
export interface CreateShardResult {
	operationId: string;
	shardId: string;
	shardSlug: string;
}

/**
 * Options for the create-shard use case.
 */
export interface CreateShardOptions {
	db: Database;
	root: string;
	registry: DriverRegistry;
	input: CreateShardFormInput;
}

/**
 * Create a shard.
 *
 * 1. Validates the driver and input
 * 2. Checks slug uniqueness via manifest scan
 * 3. Creates the manifest via the driver
 * 4. Writes manifest atomically to disk
 * 5. Enqueues a CREATE_SHARD operation
 * 6. Writes audit event
 *
 * Returns the operation ID and shard ID so the UI can poll for progress.
 */
export function createShardUseCase(options: CreateShardOptions): CreateShardResult {
	const { db, root, registry, input } = options;

	// Look up driver
	const driver = registry.get(input.driver);

	// Parse and validate input through the driver
	const parsedInput: Record<string, unknown> = driver.parseCreateInput(input) as Record<string, unknown>;

	// Check slug uniqueness via manifest scan
	const scan = scanManifests(root);
	const slugExists = scan.valid.some((e: { manifest: { slug: string } }) => e.manifest.slug === parsedInput.slug);
	if (slugExists) {
		throw new WorldweaverError(
			'SHARD_ALREADY_EXISTS',
			`A shard with slug "${parsedInput.slug}" already exists`,
			{ slug: parsedInput.slug as string }
		);
	}

	// Create manifest
	const family = shardFamily(input.driver as any);
	const shardRoot = join(shardStorageRoot(root), family, parsedInput.slug as string);
	const manifest = driver.createManifest(parsedInput, { shardRoot });

	// Write manifest atomically
	writeManifest(shardRoot, manifest);

	// Enqueue CREATE_SHARD operation
	const operationId = crypto.randomUUID();
	createOperation(db, operationId, 'CREATE_SHARD', manifest.id, family, manifest.slug);

	// Record audit event
	writeAuditEvent(db, 'shard.create.requested', manifest.slug, {
		shardId: manifest.id,
		driver: manifest.driver,
		displayName: manifest.displayName
	});

	return {
		operationId,
		shardId: manifest.id,
		shardSlug: manifest.slug
	};
}
