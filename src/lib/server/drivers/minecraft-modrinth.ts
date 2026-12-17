import type { ServerDriver, CreateShardContext, BackupPreparationResult } from '$lib/server/contracts/server-driver';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { JavaVersion } from '$lib/shared/constants';
import type { ShardDeploymentSpec, ShardSecrets } from '$lib/server/core/deployment';
import { WorldweaverError } from '$lib/server/core/errors';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { minecraftMemoryEnvironment } from './minecraft-shared';
import { sanitizeMissingModUrls } from '$lib/server/core/missing-mods';
import { isSafeExcludedJar } from '$lib/server/core/client-mod-crash';
import {
	validateSlug,
	validateDisplayName,
	validateMemoryMb,
	validateCpuLimit,
	validatePort,
	defaultMemoryMb,
	defaultInitMemoryMb,
	validateInitMemoryMb,
	validateJavaVersion,
	minecraftImage,
	isSafeEnvToken
} from '$lib/server/core/policies/validation';

// ── Types ──────────────────────────────────────────────────────────────

export interface ModrinthCreateInput {
	displayName: string;
	slug: string;
	/** Exact Modrinth project ID (not slug) — persisted for reproducibility. */
	modpackProjectId: string;
	/** Exact Modrinth version ID — persisted so the install is reproducible. */
	modpackVersionId: string;
	minecraftVersion: string;
	javaVersion: JavaVersion;
	memoryMb: number;
	initMemoryMb: number;
	cpuLimit: number;
	port: number;
	onlineMode: boolean;
	whitelistEnabled: boolean;
	/** Validated CDN URLs of mods the pack cannot redistribute; the container downloads them. */
	missingModUrls: string[];
}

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

	if (!isSafeEnvToken(data.modpackProjectId)) {
		throw new WorldweaverError('VALIDATION_FAILED', 'A valid modpack project ID is required');
	}
	if (!isSafeEnvToken(data.modpackVersionId)) {
		throw new WorldweaverError('VALIDATION_FAILED', 'A valid modpack version ID is required');
	}
	if (!isSafeEnvToken(data.minecraftVersion)) {
		throw new WorldweaverError('VALIDATION_FAILED', 'A valid Minecraft version is required');
	}

	const javaResult = validateJavaVersion(data.javaVersion ?? 'auto');
	if (!javaResult.success) {
		throw new WorldweaverError('VALIDATION_FAILED', javaResult.issues.map(i => i.message).join('; '));
	}

	const memoryMb = data.memoryMb ?? defaultMemoryMb('minecraft.modrinth');
	const memoryResult = validateMemoryMb(memoryMb);
	const initMemoryResult = validateInitMemoryMb(data.initMemoryMb ?? defaultInitMemoryMb('minecraft.modrinth', Number(memoryMb)), memoryMb);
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
		modpackProjectId: data.modpackProjectId as string,
		modpackVersionId: data.modpackVersionId as string,
		minecraftVersion: data.minecraftVersion as string,
		javaVersion: javaResult.value!,
		memoryMb: memoryResult.value!,
		initMemoryMb: initMemoryResult.value!,
		cpuLimit: cpuResult.value!,
		port: portValue === 0 ? 0 : Number(portValue),
		onlineMode: data.onlineMode !== false,
		whitelistEnabled: data.whitelistEnabled === true,
		missingModUrls: sanitizeMissingModUrls(data.missingModUrls)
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
			modpackProjectId: input.modpackProjectId,
			modpackVersionId: input.modpackVersionId,
			onlineMode: input.onlineMode,
			whitelistEnabled: input.whitelistEnabled,
			...(input.missingModUrls.length > 0 ? { missingModUrls: input.missingModUrls } : {})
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
	const onlineMode = (manifest.game.onlineMode as boolean) ?? true;
	const whitelist = (manifest.game.whitelistEnabled as boolean) ?? false;
	// Paths relative to /data whose absence is expected: the UI renames a jar to
	// "foo.jar.disabled" and lists it here, so the image's missing-file check
	// skips it instead of re-downloading it on the next start.
	// Re-validated: the manifest is a file on disk and the value lands in a comma-separated env var.
	// Client-only jars Worldweaver found crashing the server. Re-validated like missingModUrls: the values land in comma-separated env vars.
	// The installer re-copies override jars and re-downloads pack-listed jars every start, so both settings are emitted;
	// each only matches its own kind of file.
	const excluded = Array.isArray(manifest.game.excludedClientMods) ? [...new Set((manifest.game.excludedClientMods as unknown[]).filter(isSafeExcludedJar))] : [];
	const missingModUrls = sanitizeMissingModUrls(manifest.game.missingModUrls)
		.filter((url) => !excluded.some((name) => url.endsWith(`/${name}`)));
	const disabledMods = Array.isArray(manifest.game.disabledMods)
		? (manifest.game.disabledMods as string[]).filter((m) => m.trim().length > 0)
		: [];

	return {
		image: minecraftImage(manifest.game.version, manifest.runtime.javaVersion, manifest.runtime.image),
		containerDataPath: '/data',
		environment: {
			EULA: 'TRUE',
			TYPE: 'MODRINTH',
			...minecraftMemoryEnvironment(manifest.runtime.resources.memoryMb, manifest.runtime.resources.initMemoryMb ?? defaultInitMemoryMb('minecraft.modrinth', manifest.runtime.resources.memoryMb)),
			MODRINTH_MODPACK: projectId,
			// Exact version pin — the image resolves no newer version on restart.
			// No MODRINTH_LOADER: with a pinned version ID the image ignores it and
			// installs the loader declared in the mrpack itself (fabric/forge/
			// quilt/neoforge). The pack is authoritative.
			MODRINTH_VERSION: versionId,
			VERSION: mcVersion,
			ENABLE_RCON: isPtyTerminalEnabled() ? 'false' : 'true',
			...(isPtyTerminalEnabled()
				? {}
				: { RCON_PASSWORD: secrets.rconPassword ?? crypto.randomUUID() }),
			FORCE_WORLD_OWNERSHIP: 'FALSE',
			...(onlineMode ? { ONLINE_MODE: 'TRUE' } : { ONLINE_MODE: 'FALSE' }),
			...(whitelist ? { ENABLE_WHITELIST: 'true' } : {}),
			// render.ts merges this with the extra-mods mount.
			...(missingModUrls.length > 0 ? { MODS: missingModUrls.join(',') } : {}),
			...(disabledMods.length > 0 ? { MODRINTH_IGNORE_MISSING_FILES: disabledMods.join(',') } : {}),
			...(excluded.length > 0 ? { MODRINTH_OVERRIDES_EXCLUSIONS: excluded.map((name) => `mods/${name}`).join(','), MODRINTH_EXCLUDE_FILES: excluded.join(',') } : {})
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
