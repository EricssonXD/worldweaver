import type {
	ServerDriver,
	CreateShardContext,
	BackupPreparationResult
} from '$lib/server/contracts/server-driver';
import { DEFAULT_INIT_MEMORY_MB } from '$lib/shared/constants';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { DriverId, ShardManifestV1 } from '$lib/server/core/shard';
import type { JavaVersion } from '$lib/shared/constants';
import type { ShardDeploymentSpec, ShardSecrets } from '$lib/server/core/deployment';
import { WorldweaverError } from '$lib/server/core/errors';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import {
	validateSlug,
	validateDisplayName,
	validateMemoryMb,
	validateInitMemoryMb,
	validateCpuLimit,
	validatePort,
	defaultMemoryMb,
	defaultInitMemoryMb,
	validateJavaVersion,
	minecraftImage,
	isSafeEnvToken
} from '$lib/server/core/policies/validation';

// ── Shared create input for Minecraft variants ─────────────────────────

export interface MinecraftCreateInput {
	displayName: string;
	slug: string;
	minecraftVersion: string;
	loaderVersion?: string;
	javaVersion: JavaVersion;
	memoryMb: number;
	initMemoryMb: number;
	cpuLimit: number;
	port: number;
	onlineMode: boolean;
	whitelistEnabled: boolean;
}

export function minecraftMemoryEnvironment(
	memoryMb: number,
	initMemoryMb = DEFAULT_INIT_MEMORY_MB
): Record<string, string> {
	return { INIT_MEMORY: `${initMemoryMb}M`, MAX_MEMORY: `${memoryMb}M` };
}

export interface MinecraftDriverConfig {
	id: DriverId;
	displayName: string;
	description: string;
	/** The `TYPE` environment value consumed by the itzg/minecraft-server image. */
	serverType: 'PAPER' | 'VANILLA' | 'FABRIC' | 'FORGE' | 'NEOFORGE' | 'QUILT' | 'AUTO_CURSEFORGE' | 'FTBA';
}

const GAME_PORT = 25565;

function parseMinecraftCreateInput(raw: unknown, driver: DriverId): MinecraftCreateInput {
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

	if (!isSafeEnvToken(data.minecraftVersion)) {
		throw new WorldweaverError('VALIDATION_FAILED', 'A valid Minecraft version is required');
	}
	if (data.loaderVersion !== undefined && (typeof data.loaderVersion !== 'string' || !/^[A-Za-z0-9._+-]{1,64}$/.test(data.loaderVersion))) {
		throw new WorldweaverError('VALIDATION_FAILED', 'Loader version is invalid');
	}

	const javaResult = validateJavaVersion(data.javaVersion ?? 'auto');
	if (!javaResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', javaResult.issues.map(i => i.message).join('; '));
	}

	const memoryMb = data.memoryMb ?? defaultMemoryMb(driver);
	const memoryResult = validateMemoryMb(memoryMb);
	const initMemoryResult = validateInitMemoryMb(data.initMemoryMb ?? defaultInitMemoryMb(driver, Number(memoryMb)), memoryMb);
	if (!memoryResult.success || !initMemoryResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', [...memoryResult.issues, ...initMemoryResult.issues].map(i => i.message).join('; '));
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
		minecraftVersion: data.minecraftVersion as string,
		...(data.loaderVersion === undefined ? {} : { loaderVersion: data.loaderVersion as string }),
		javaVersion: javaResult.value!,
		memoryMb: memoryResult.value!,
		initMemoryMb: initMemoryResult.value!,
		cpuLimit: cpuResult.value!,
		port: portValue === 0 ? 0 : Number(portValue),
		onlineMode: data.onlineMode !== false,
		whitelistEnabled: data.whitelistEnabled === true
	};
}

function createMinecraftManifest(
	config: MinecraftDriverConfig,
	input: MinecraftCreateInput,
	_context: CreateShardContext
): ShardManifestV1 {
	const id = crypto.randomUUID();
	const now = new Date().toISOString();

	return {
		schemaVersion: 1,
		id,
		slug: input.slug,
		displayName: input.displayName,
		driver: config.id,
		createdAt: now,
		runtime: {
			projectName: `ww-${id}`,
			containerName: `ww-${id}`,
			autoRestart: false,
			javaVersion: input.javaVersion,
			image: minecraftImage(input.minecraftVersion, input.javaVersion),
			resources: {
				memoryMb: input.memoryMb,
				initMemoryMb: input.initMemoryMb,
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
			...(input.loaderVersion ? { loaderVersion: input.loaderVersion } : {}),
			onlineMode: input.onlineMode,
			whitelistEnabled: input.whitelistEnabled
		}
	};
}

function createMinecraftDeployment(
	config: MinecraftDriverConfig,
	manifest: ShardManifestV1,
	secrets: ShardSecrets
): ShardDeploymentSpec {
	const mcVersion = (manifest.game.version as string) ?? 'latest';
	const onlineMode = (manifest.game.onlineMode as boolean) ?? true;
	const whitelist = (manifest.game.whitelistEnabled as boolean) ?? false;

	return {
		image: minecraftImage(manifest.game.version, manifest.runtime.javaVersion, manifest.runtime.image),
		containerDataPath: '/data',
		environment: {
			EULA: 'TRUE',
			TYPE: config.serverType,
			...minecraftMemoryEnvironment(
				manifest.runtime.resources.memoryMb,
				manifest.runtime.resources.initMemoryMb ?? defaultInitMemoryMb(config.id, manifest.runtime.resources.memoryMb)
			),
			VERSION: mcVersion,
			...(config.id === 'minecraft.neoforge' && typeof manifest.game.loaderVersion === 'string' ? { NEOFORGE_VERSION: manifest.game.loaderVersion } : {}),
			...(config.id === 'minecraft.forge' && typeof manifest.game.loaderVersion === 'string' ? { FORGE_VERSION: manifest.game.loaderVersion } : {}),
			...(config.id === 'minecraft.fabric' && typeof manifest.game.loaderVersion === 'string' ? { FABRIC_LOADER_VERSION: manifest.game.loaderVersion } : {}),
			...(config.id === 'minecraft.quilt' && typeof manifest.game.loaderVersion === 'string' ? { QUILT_LOADER_VERSION: manifest.game.loaderVersion } : {}),
			ENABLE_RCON: isPtyTerminalEnabled() ? 'false' : 'true',
			...(isPtyTerminalEnabled()
				? {}
				: { RCON_PASSWORD: secrets.rconPassword ?? crypto.randomUUID() }),
			// Skip chown on bind mount — we ensure the dir is 777 on the host
			FORCE_WORLD_OWNERSHIP: 'FALSE',
			...(onlineMode ? { ONLINE_MODE: 'TRUE' } : { ONLINE_MODE: 'FALSE' }),
			...(whitelist ? { ENABLE_WHITELIST: 'true' } : {})
		},
		ports: manifest.runtime.ports,
		resources: manifest.runtime.resources,
		stopGracePeriodSeconds: 30,
		readiness: {
			type: 'tcp',
			port: GAME_PORT,
			timeoutSeconds: 120
		}
	};
}

async function prepareMinecraftBackup(
	_manifest: ShardManifestV1,
	_runtime: ContainerRuntime
): Promise<BackupPreparationResult> {
	return {
		ok: true,
		saveCommands: ['save-all', 'save-off'],
		needsStop: false
	};
}

/**
 * Build a Minecraft variant driver. The two variants differ only in identity
 * and the image `TYPE` value — everything else is shared.
 */
export function createMinecraftDriver(config: MinecraftDriverConfig): ServerDriver<MinecraftCreateInput> {
	return {
		id: config.id,
		displayName: config.displayName,
		description: config.description,

		parseCreateInput: raw => parseMinecraftCreateInput(raw, config.id),
		createManifest: (input, context) => createMinecraftManifest(config, input, context),
		createDeployment: (manifest, secrets) => createMinecraftDeployment(config, manifest, secrets),

		gracefulStopCommand: () => 'stop',
		prepareBackup: prepareMinecraftBackup
	};
}
