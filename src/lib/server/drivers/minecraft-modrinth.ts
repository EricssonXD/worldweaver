import type {
	ServerDriver,
	CreateShardContext,
	BackupPreparationResult
} from '$lib/server/contracts/server-driver';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ShardDeploymentSpec, ShardSecrets } from '$lib/server/core/deployment';
import { WorldweaverError } from '$lib/server/core/errors';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { MINECRAFT_IMAGE } from './minecraft-shared';
import {
	validateSlug,
	validateDisplayName,
	validateMemoryMb,
	validateCpuLimit,
	validatePort
} from '$lib/server/core/policies/validation';

// ── Types ──────────────────────────────────────────────────────────────

export type ModrinthLoader = 'forge' | 'fabric' | 'quilt';

export interface ModrinthCreateInput {
	displayName: string;
	slug: string;
	/** Exact Modrinth project ID (not slug) — persisted for reproducibility. */
	modpackProjectId: string;
	/** Exact Modrinth version ID — persisted so the install is reproducible. */
	modpackVersionId: string;
	minecraftVersion: string;
	loader: ModrinthLoader;
	memoryMb: number;
	cpuLimit: number;
	port: number;
	onlineMode: boolean;
	whitelistEnabled: boolean;
}

const VALID_LOADERS: ModrinthLoader[] = ['forge', 'fabric', 'quilt'];
const GAME_PORT = 25565;

function parseModrinthInput(raw: unknown): ModrinthCreateInput {
	if (typeof raw !== 'object' || raw === null) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Input must be a non-null object');
	}

	const data = raw as Record<string, unknown>;

	const slugResult = validateSlug(data.slug);
	if (!slugResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', slugResult.issues.map(i => i.message).join('; '));
	}

	const nameResult = validateDisplayName(data.displayName);
	if (!nameResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', nameResult.issues.map(i => i.message).join('; '));
	}

	if (typeof data.modpackProjectId !== 'string' || data.modpackProjectId.length === 0) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Modpack project ID is required');
	}
	if (typeof data.modpackVersionId !== 'string' || data.modpackVersionId.length === 0) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Modpack version ID is required');
	}
	if (typeof data.minecraftVersion !== 'string' || data.minecraftVersion.length === 0) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Minecraft version is required');
	}

	const loader = data.loader ?? 'fabric';
	if (!VALID_LOADERS.includes(loader as ModrinthLoader)) {
		throw new WorldweaverError(
			'VALIDATION_FAILED',
			`Loader must be one of: ${VALID_LOADERS.join(', ')}`
		);
	}

	const memoryResult = validateMemoryMb(data.memoryMb ?? 1024);
	if (!memoryResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', memoryResult.issues.map(i => i.message).join('; '));
	}

	const cpuResult = validateCpuLimit(data.cpuLimit ?? 2);
	if (!cpuResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', cpuResult.issues.map(i => i.message).join('; '));
	}

	const portValue = data.port ?? 0;
	if (portValue !== 0) {
		const portResult = validatePort(portValue);
		if (!portResult.success) {
			throw new WorldweaverError('VALIDATION_FAILED', portResult.issues.map(i => i.message).join('; '));
		}
	}

	return {
		displayName: nameResult.value!,
		slug: slugResult.value!,
		modpackProjectId: data.modpackProjectId as string,
		modpackVersionId: data.modpackVersionId as string,
		minecraftVersion: data.minecraftVersion as string,
		loader: loader as ModrinthLoader,
		memoryMb: memoryResult.value!,
		cpuLimit: cpuResult.value!,
		port: portValue === 0 ? 0 : Number(portValue),
		onlineMode: data.onlineMode !== false,
		whitelistEnabled: data.whitelistEnabled === true
	};
}

function createModrinthManifest(
	input: ModrinthCreateInput,
	_context: CreateShardContext
): ShardManifestV1 {
	const id = crypto.randomUUID();
	const now = new Date().toISOString();

	return {
		schemaVersion: 1,
		id,
		slug: input.slug,
		displayName: input.displayName,
		driver: 'minecraft.modrinth',
		createdAt: now,
		runtime: {
			projectName: `ww-${id}`,
			containerName: `ww-${id}`,
			autoRestart: false,
			image: MINECRAFT_IMAGE,
			resources: {
				memoryMb: input.memoryMb,
				cpuLimit: input.cpuLimit,
				pidsLimit: 512
			},
			ports: [
				{
					name: 'game',
					hostPort: input.port,
					containerPort: GAME_PORT,
					protocol: 'tcp'
				}
			]
		},
		game: {
			version: input.minecraftVersion,
			modpackProjectId: input.modpackProjectId,
			modpackVersionId: input.modpackVersionId,
			loader: input.loader,
			onlineMode: input.onlineMode,
			whitelistEnabled: input.whitelistEnabled
		}
	};
}

function createModrinthDeployment(
	manifest: ShardManifestV1,
	secrets: ShardSecrets
): ShardDeploymentSpec {
	const mcVersion = (manifest.game.version as string) ?? 'latest';
	const projectId = manifest.game.modpackProjectId as string;
	const versionId = manifest.game.modpackVersionId as string;
	const loader = (manifest.game.loader as ModrinthLoader) ?? 'fabric';
	const onlineMode = (manifest.game.onlineMode as boolean) ?? true;
	const whitelist = (manifest.game.whitelistEnabled as boolean) ?? false;
	// Paths relative to /data whose absence is expected: the UI renames a jar to
	// "foo.jar.disabled" and lists it here, so the image's missing-file check
	// skips it instead of re-downloading it on the next start.
	const disabledMods = Array.isArray(manifest.game.disabledMods)
		? (manifest.game.disabledMods as string[]).filter((m) => m.trim().length > 0)
		: [];

	return {
		image: manifest.runtime.image,
		containerDataPath: '/data',
		environment: {
			EULA: 'TRUE',
			TYPE: 'MODRINTH',
			MODRINTH_MODPACK: projectId,
			// Exact version pin — the image resolves no newer version on restart.
			MODRINTH_VERSION: versionId,
			MODRINTH_LOADER: loader,
			VERSION: mcVersion,
			ENABLE_RCON: isPtyTerminalEnabled() ? 'false' : 'true',
			...(isPtyTerminalEnabled()
				? {}
				: { RCON_PASSWORD: secrets.rconPassword ?? crypto.randomUUID() }),
			FORCE_WORLD_OWNERSHIP: 'FALSE',
			...(onlineMode ? { ONLINE_MODE: 'TRUE' } : { ONLINE_MODE: 'FALSE' }),
			...(whitelist ? { ENABLE_WHITELIST: 'true' } : {}),
			...(disabledMods.length > 0 ? { MODRINTH_IGNORE_MISSING_FILES: disabledMods.join(',') } : {})
		},
		ports: manifest.runtime.ports,
		resources: manifest.runtime.resources,
		stopGracePeriodSeconds: 30,
		// Modpack install (download + extract + mod loader) can take minutes.
		readiness: {
			type: 'tcp',
			port: GAME_PORT,
			timeoutSeconds: 600
		}
	};
}

async function prepareModrinthBackup(
	_manifest: ShardManifestV1,
	_runtime: ContainerRuntime
): Promise<BackupPreparationResult> {
	return {
		ok: true,
		saveCommands: ['save-all', 'save-off'],
		needsStop: false
	};
}

/** Modrinth modpack shard via itzg/minecraft-server (TYPE=MODRINTH). */
export const ModrinthDriver: ServerDriver<ModrinthCreateInput> = {
	id: 'minecraft.modrinth',
	displayName: 'Minecraft Modrinth',
	description: 'Minecraft Modrinth modpack server',

	parseCreateInput: parseModrinthInput,
	createManifest: createModrinthManifest,
	createDeployment: createModrinthDeployment,

	gracefulStopCommand: () => 'stop',
	prepareBackup: prepareModrinthBackup
};
