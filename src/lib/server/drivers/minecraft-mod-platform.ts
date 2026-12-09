import type { ServerDriver, CreateShardContext, BackupPreparationResult } from '$lib/server/contracts/server-driver';
import { defaultInitMemoryMb, validateInitMemoryMb, validateSlug, validateDisplayName, validateMemoryMb, validateCpuLimit, validatePort, defaultMemoryMb, validateJavaVersion, minecraftImage, isSafeEnvToken } from '$lib/server/core/policies/validation';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { JavaVersion } from '$lib/shared/constants';
import type { ShardDeploymentSpec, ShardSecrets } from '$lib/server/core/deployment';
import { WorldweaverError } from '$lib/server/core/errors';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { minecraftMemoryEnvironment } from './minecraft-shared';
import { curseforgeApiKeyPath, readCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';

type Platform = 'curseforge' | 'ftb';
export interface ModPlatformCreateInput {
	displayName: string;
	slug: string;
	minecraftVersion: string;
	javaVersion: JavaVersion;
	memoryMb: number;
	initMemoryMb: number;
	cpuLimit: number;
	port: number;
	onlineMode: boolean;
	whitelistEnabled: boolean;
	curseforgeSlug?: string;
	curseforgeFileId?: string;
	ftbModpackId?: string;
	ftbVersionId?: string;
}

const GAME_PORT = 25565;

function required(data: Record<string, unknown>, name: string): string {
	if (typeof data[name] !== 'string' || data[name].trim() === '') {
		throw new WorldweaverError('VALIDATION_FAILED', `${name} is required`);
	}
	return optional(data, name) as string;
}

/** Optional catalog field: absent/empty, or a safe env token. */
function optional(data: Record<string, unknown>, name: string): string | undefined {
	const value = data[name];
	if (typeof value !== 'string' || value === '') return undefined;
	if (!isSafeEnvToken(value)) throw new WorldweaverError('VALIDATION_FAILED', `${name} is invalid`);
	return value;
}

function parseInput(raw: unknown, platform: Platform): ModPlatformCreateInput {
	if (typeof raw !== 'object' || raw === null) throw new WorldweaverError('VALIDATION_FAILED', 'Input must be a non-null object');
	const data = raw as Record<string, unknown>;
	const slug = validateSlug(data.slug), name = validateDisplayName(data.displayName);
	if (!slug.success || !name.success) throw new WorldweaverError('VALIDATION_FAILED', [...slug.issues, ...name.issues].map(i => i.message).join('; '));
	const driverId = platform === 'curseforge' ? 'minecraft.curseforge' : 'minecraft.ftb';
	const javaResult = validateJavaVersion(data.javaVersion ?? 'auto');
	if (!javaResult.success) throw new WorldweaverError('VALIDATION_FAILED', javaResult.issues.map(i => i.message).join('; '));
	const memoryMb = data.memoryMb ?? defaultMemoryMb(driverId);
	const memory = validateMemoryMb(memoryMb), initMemory = validateInitMemoryMb(data.initMemoryMb ?? defaultInitMemoryMb(driverId, Number(memoryMb)), memoryMb), cpu = validateCpuLimit(data.cpuLimit ?? 2);
	if (!memory.success || !initMemory.success || !cpu.success) throw new WorldweaverError('VALIDATION_FAILED', [...memory.issues, ...initMemory.issues, ...cpu.issues].map(i => i.message).join('; '));
	const port = data.port ?? 0;
	if (port !== 0 && !validatePort(port).success) throw new WorldweaverError('VALIDATION_FAILED', 'Port must be between 1 and 65535');
	if (platform === 'curseforge') required(data, 'curseforgeSlug');
	else required(data, 'ftbModpackId');
	return {
		displayName: name.value!, slug: slug.value!, minecraftVersion: optional(data, 'minecraftVersion') ?? 'LATEST',
		javaVersion: javaResult.value!,
		memoryMb: memory.value!, initMemoryMb: initMemory.value!, cpuLimit: cpu.value!, port: Number(port), onlineMode: data.onlineMode !== false, whitelistEnabled: data.whitelistEnabled === true,
		...(platform === 'curseforge' ? { curseforgeSlug: data.curseforgeSlug as string, curseforgeFileId: optional(data, 'curseforgeFileId') } : { ftbModpackId: data.ftbModpackId as string, ftbVersionId: optional(data, 'ftbVersionId') })
	};
}

function createDriver(platform: Platform): ServerDriver<ModPlatformCreateInput> {
	const isCurseForge = platform === 'curseforge';
	const id: 'minecraft.curseforge' | 'minecraft.ftb' = isCurseForge ? 'minecraft.curseforge' : 'minecraft.ftb';
	return {
		id,
		displayName: isCurseForge ? 'Minecraft CurseForge' : 'Minecraft FTB',
		description: isCurseForge ? 'CurseForge modpack Minecraft server' : 'Feed The Beast modpack Minecraft server',
		parseCreateInput: raw => parseInput(raw, platform),
		createManifest: (input, _context) => {
			const shardId = crypto.randomUUID();
			return {
				schemaVersion: 1, id: shardId, slug: input.slug, displayName: input.displayName, driver: id,
				// Keyed by the shard UUID like every other driver: a recreated slug must never reuse an old container.
				createdAt: new Date().toISOString(), runtime: { projectName: `ww-${shardId}`, containerName: `ww-${shardId}`, autoRestart: false, javaVersion: input.javaVersion, image: minecraftImage(input.minecraftVersion, input.javaVersion), resources: { memoryMb: input.memoryMb, initMemoryMb: input.initMemoryMb, cpuLimit: input.cpuLimit, pidsLimit: 512 }, ports: [{ name: 'game', hostPort: input.port, containerPort: GAME_PORT, protocol: 'tcp' }] },
				game: { version: input.minecraftVersion, onlineMode: input.onlineMode, whitelistEnabled: input.whitelistEnabled, ...(isCurseForge ? { curseforgeSlug: input.curseforgeSlug, curseforgeFileId: input.curseforgeFileId } : { ftbModpackId: input.ftbModpackId, ftbVersionId: input.ftbVersionId }) }
			};
		},
		createDeployment: (manifest, secrets) => createDeployment(manifest, secrets, platform),
		gracefulStopCommand: () => 'stop',
		prepareBackup: async (_manifest, _runtime): Promise<BackupPreparationResult> => ({ ok: true, saveCommands: ['save-all', 'save-off'], needsStop: false })
	};
}

function createDeployment(manifest: ShardManifestV1, secrets: ShardSecrets, platform: Platform): ShardDeploymentSpec {
	const game = manifest.game as Record<string, unknown>;
	const env: Record<string, string> = {
		EULA: 'TRUE', TYPE: platform === 'curseforge' ? 'AUTO_CURSEFORGE' : 'FTBA', ...minecraftMemoryEnvironment(manifest.runtime.resources.memoryMb, manifest.runtime.resources.initMemoryMb ?? defaultInitMemoryMb(platform === 'curseforge' ? 'minecraft.curseforge' : 'minecraft.ftb', manifest.runtime.resources.memoryMb)), ENABLE_RCON: isPtyTerminalEnabled() ? 'false' : 'true',
		...(isPtyTerminalEnabled() ? {} : { RCON_PASSWORD: secrets.rconPassword ?? crypto.randomUUID() }), FORCE_WORLD_OWNERSHIP: 'FALSE',
		...((game.onlineMode as boolean) === false ? { ONLINE_MODE: 'FALSE' } : { ONLINE_MODE: 'TRUE' }), ...((game.whitelistEnabled as boolean) ? { ENABLE_WHITELIST: 'true' } : {})
	};
	const secretFiles = platform === 'curseforge' && readCurseforgeApiKey()
		? { curseforgeApiKey: curseforgeApiKeyPath() }
		: undefined;
	if (platform === 'curseforge') {
		env.CF_SLUG = game.curseforgeSlug as string;
		if (game.curseforgeFileId) env.CF_FILE_ID = game.curseforgeFileId as string;
		const disabledMods = Array.isArray(game.disabledMods)
			? game.disabledMods.filter((mod): mod is string => typeof mod === 'string' && mod.trim().length > 0)
			: [];
		if (disabledMods.length > 0) env.CF_IGNORE_MISSING_FILES = disabledMods.join(',');
	} else {
		env.FTB_MODPACK_ID = game.ftbModpackId as string;
		if (game.ftbVersionId) env.FTB_MODPACK_VERSION_ID = game.ftbVersionId as string;
	}
	return { image: minecraftImage(manifest.game.version, manifest.runtime.javaVersion, manifest.runtime.image), containerDataPath: '/data', environment: env, ports: manifest.runtime.ports, resources: manifest.runtime.resources, stopGracePeriodSeconds: 30, readiness: { type: 'tcp', port: GAME_PORT, timeoutSeconds: 600 }, secretFiles };
}

export const CurseForgeDriver = createDriver('curseforge');
export const FtbDriver = createDriver('ftb');
