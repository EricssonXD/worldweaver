import type { Catalog } from '$lib/server/contracts/catalog';
import type { DriverId, ShardManifestV1 } from '$lib/server/core/shard';
import { WorldweaverError } from '$lib/server/core/errors';

const KNOWN_DRIVER_IDS: readonly DriverId[] = [
	'minecraft.paper',
	'minecraft.vanilla',
	'minecraft.modrinth',
	'minecraft.curseforge',
	'minecraft.ftb',
	'corekeeper'
];

export interface ImportCompatibilityInput {
	target: unknown;
	/** The catalog is required for Modrinth: loader metadata must be authoritative. */
	catalog?: Catalog;
}

export interface ImportCompatibilityResult {
	compatible: true;
	driverId: 'minecraft.modrinth';
	minecraftVersion: string;
	modpackProjectId: string;
	modpackVersionId: string;
	loader: 'fabric';
	warnings: string[];
}

function targetManifest(input: unknown): ShardManifestV1 {
	if (typeof input !== 'object' || input === null) {
		throw new WorldweaverError('IMPORT_TARGET_UNSUPPORTED', 'An explicit Worldweaver target is required');
	}
	const target = input as Partial<ShardManifestV1>;
	if (typeof target.driver !== 'string' || !(KNOWN_DRIVER_IDS as readonly string[]).includes(target.driver)) {
		throw new WorldweaverError('IMPORT_TARGET_UNSUPPORTED', 'The selected target driver is not supported for import');
	}
	return target as ShardManifestV1;
}

function gameValue(target: ShardManifestV1, key: string): unknown {
	return target.game && typeof target.game === 'object' ? target.game[key] : undefined;
}

function incompatible(message: string): never {
	throw new WorldweaverError('IMPORT_TARGET_INCOMPATIBLE', message);
}

/**
 * Check a reviewed target, never source metadata, against the authoritative
 * selected runtime. Fabric is supported only through an exact Modrinth pack.
 */
export async function validateImportCompatibility(
	input: ImportCompatibilityInput | unknown,
	catalog?: Catalog
): Promise<ImportCompatibilityResult> {
	const options = typeof input === 'object' && input !== null && 'target' in input
		? input as ImportCompatibilityInput
		: { target: input, catalog };
	const target = targetManifest(options.target);

	if (target.driver !== 'minecraft.modrinth') {
		throw new WorldweaverError(
			'IMPORT_TARGET_UNSUPPORTED',
			`Target driver "${target.driver}" cannot represent a verifiable Fabric runtime`
		);
	}

	const minecraftVersion = gameValue(target, 'version');
	const modpackProjectId = gameValue(target, 'modpackProjectId');
	const modpackVersionId = gameValue(target, 'modpackVersionId');
	if (typeof minecraftVersion !== 'string' || !minecraftVersion ||
		typeof modpackProjectId !== 'string' || !modpackProjectId ||
		typeof modpackVersionId !== 'string' || !modpackVersionId) {
		incompatible('An exact Minecraft version, Modrinth project, and Modrinth version are required');
	}
	if (!options.catalog) {
		throw new WorldweaverError(
			'IMPORT_LOADER_UNVERIFIED',
			'Fabric loader metadata could not be verified for the selected Modrinth version'
		);
	}

	let version;
	try {
		version = await options.catalog.getVersion(modpackVersionId, modpackProjectId);
	} catch {
		throw new WorldweaverError(
			'IMPORT_LOADER_UNVERIFIED',
			'Fabric loader metadata could not be verified for the selected Modrinth version'
		);
	}
	if (version.versionId !== modpackVersionId ||
		(version.projectId !== undefined && version.projectId !== modpackProjectId) ||
		!Array.isArray(version.gameVersions) || !version.gameVersions.includes(minecraftVersion)) {
		incompatible('The selected Modrinth project, version, and Minecraft version do not match authoritative metadata');
	}
	if (!Array.isArray(version.loaders) || version.loaders.length === 0) {
		throw new WorldweaverError(
			'IMPORT_LOADER_UNVERIFIED',
			'Fabric loader metadata is missing for the selected Modrinth version'
		);
	}
	if (!version.loaders.some((loader) => loader.toLowerCase() === 'fabric')) {
		incompatible('The selected Modrinth version is not declared as Fabric');
	}

	return {
		compatible: true,
		driverId: 'minecraft.modrinth',
		minecraftVersion,
		modpackProjectId,
		modpackVersionId,
		loader: 'fabric',
		warnings: []
	};
}

export const checkImportCompatibility = validateImportCompatibility;
