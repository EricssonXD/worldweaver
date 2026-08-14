import type { DriverId } from '$lib/server/core/shard';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import { WorldweaverError } from '$lib/server/core/errors';
import { IMPORT_MINECRAFT_DRIVER_IDS, type ImportMinecraftDriverId } from './contract';

export interface ImportCompatibilityInput {
	target: unknown;
	/** Optional registry check for callers that already own the composition root. */
	registry?: DriverRegistry;
}

export interface ImportCompatibilityResult {
	compatible: true;
	driverId: ImportMinecraftDriverId;
	minecraftVersion: string;
	warnings: string[];
}

function targetManifest(input: unknown): { driver: DriverId; game?: Record<string, unknown> } {
	if (typeof input !== 'object' || input === null) {
		throw new WorldweaverError('IMPORT_TARGET_UNSUPPORTED', 'An explicit Worldweaver target is required');
	}
	const target = input as { driver?: unknown; game?: unknown };
	if (typeof target.driver !== 'string' || !(IMPORT_MINECRAFT_DRIVER_IDS as readonly string[]).includes(target.driver)) {
		throw new WorldweaverError('IMPORT_TARGET_UNSUPPORTED', 'The selected target driver is not an importable Minecraft runtime');
	}
	return {
		driver: target.driver as DriverId,
		game: target.game && typeof target.game === 'object' && !Array.isArray(target.game) ? target.game as Record<string, unknown> : undefined
	};
}

/** Validate a reviewed import target against the registered direct Minecraft runtime contract. */
export async function validateImportCompatibility(
	input: ImportCompatibilityInput | unknown,
	_registry?: DriverRegistry
): Promise<ImportCompatibilityResult> {
	const options = typeof input === 'object' && input !== null && 'target' in input
		? input as ImportCompatibilityInput
		: { target: input, registry: _registry };
	const target = targetManifest(options.target);
	if (options.registry) options.registry.get(target.driver);
	const customServer = target.game?.customServer;
	if (target.driver === 'minecraft.custom') {
		if (typeof customServer !== 'string' || !customServer.trim()) {
			throw new WorldweaverError('IMPORT_TARGET_INCOMPATIBLE', 'A custom JAR is required for a custom import runtime');
		}
		return { compatible: true, driverId: target.driver as ImportMinecraftDriverId, minecraftVersion: '', warnings: [] };
	}
	const minecraftVersion = target.game?.version;
	if (typeof minecraftVersion !== 'string' || !minecraftVersion.trim()) {
		throw new WorldweaverError('IMPORT_TARGET_INCOMPATIBLE', 'A Minecraft version is required for a direct import runtime');
	}
	return { compatible: true, driverId: target.driver as ImportMinecraftDriverId, minecraftVersion: minecraftVersion.trim(), warnings: [] };
}

export const checkImportCompatibility = validateImportCompatibility;
