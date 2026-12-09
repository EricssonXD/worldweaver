import type { ServerDriver, CreateShardContext, BackupPreparationResult } from '$lib/server/contracts/server-driver';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ShardManifestV1 } from '$lib/server/core/shard';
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
	minecraftImage
} from '$lib/server/core/policies/validation';
import { minecraftMemoryEnvironment } from './minecraft-shared';

interface CustomCreateInput {
	displayName: string;
	slug: string;
	customServer: string;
	javaVersion: JavaVersion;
	memoryMb: number;
	initMemoryMb: number;
	cpuLimit: number;
	port: number;
	onlineMode: boolean;
	whitelistEnabled: boolean;
}

const GAME_PORT = 25565;

function customServerPath(value: unknown): string {
	const path = typeof value === 'string' && value.startsWith('data/') ? value.slice('data/'.length) : value;
	if (typeof path !== 'string' || !path || path.length > 256 || /[\r\n\0]/.test(path) || path.includes('\\') || path.startsWith('/') || path.includes('/') || path === '.' || path === '..' || !path.toLowerCase().endsWith('.jar')) {
		throw new WorldweaverError('VALIDATION_FAILED', 'A safe root-level custom JAR path is required');
	}
	return path;
}

function parseCustomInput(raw: unknown): CustomCreateInput {
	if (typeof raw !== 'object' || raw === null) throw new WorldweaverError('VALIDATION_FAILED', 'Input must be a non-null object');
	const data = raw as Record<string, unknown>;
	const slug = validateSlug(data.slug);
	const name = validateDisplayName(data.displayName);
	if (!slug.success || !name.success) throw new WorldweaverError('VALIDATION_FAILED', [...slug.issues, ...name.issues].map((issue) => issue.message).join('; '));
	const java = validateJavaVersion(data.javaVersion ?? 'auto');
	if (!java.success) throw new WorldweaverError('VALIDATION_FAILED', java.issues.map((issue) => issue.message).join('; '));
	const memoryMb = data.memoryMb ?? defaultMemoryMb('minecraft.custom');
	const memory = validateMemoryMb(memoryMb);
	const initMemory = validateInitMemoryMb(data.initMemoryMb ?? defaultInitMemoryMb('minecraft.custom', Number(memoryMb)), memoryMb);
	const cpu = validateCpuLimit(data.cpuLimit ?? 2);
	if (!memory.success || !initMemory.success || !cpu.success) throw new WorldweaverError('VALIDATION_FAILED', [...memory.issues, ...initMemory.issues, ...cpu.issues].map((issue) => issue.message).join('; '));
	const port = data.port ?? 0;
	if (port !== 0 && !validatePort(port).success) throw new WorldweaverError('VALIDATION_FAILED', 'Port must be between 1 and 65535');
	return {
		displayName: name.value!,
		slug: slug.value!,
		customServer: customServerPath(data.customServer),
		javaVersion: java.value!,
		memoryMb: memory.value!,
		initMemoryMb: initMemory.value!,
		cpuLimit: cpu.value!,
		port: Number(port),
		onlineMode: data.onlineMode !== false,
		whitelistEnabled: data.whitelistEnabled === true
	};
}

function createCustomManifest(input: CustomCreateInput, _context: CreateShardContext): ShardManifestV1 {
	const id = crypto.randomUUID();
	return {
		schemaVersion: 1,
		id,
		slug: input.slug,
		displayName: input.displayName,
		driver: 'minecraft.custom',
		createdAt: new Date().toISOString(),
		runtime: {
			projectName: `ww-${id}`,
			containerName: `ww-${id}`,
			autoRestart: false,
			javaVersion: input.javaVersion,
			image: minecraftImage('LATEST', input.javaVersion),
			resources: { memoryMb: input.memoryMb, initMemoryMb: input.initMemoryMb, cpuLimit: input.cpuLimit, pidsLimit: 512 },
			ports: [{ name: 'game', hostPort: input.port, containerPort: GAME_PORT, protocol: 'tcp' }]
		},
		game: {
			customServer: input.customServer,
			onlineMode: input.onlineMode,
			whitelistEnabled: input.whitelistEnabled
		}
	};
}

function createCustomDeployment(manifest: ShardManifestV1, secrets: ShardSecrets): ShardDeploymentSpec {
	const game = manifest.game as Record<string, unknown>;
	return {
		image: minecraftImage('LATEST', manifest.runtime.javaVersion, manifest.runtime.image),
		containerDataPath: '/data',
		environment: {
			EULA: 'TRUE',
			TYPE: 'CUSTOM',
			CUSTOM_SERVER: game.customServer as string,
			...minecraftMemoryEnvironment(manifest.runtime.resources.memoryMb, manifest.runtime.resources.initMemoryMb ?? defaultInitMemoryMb('minecraft.custom', manifest.runtime.resources.memoryMb)),
			ENABLE_RCON: isPtyTerminalEnabled() ? 'false' : 'true',
			...(isPtyTerminalEnabled() ? {} : { RCON_PASSWORD: secrets.rconPassword ?? crypto.randomUUID() }),
			FORCE_WORLD_OWNERSHIP: 'FALSE',
			...((game.onlineMode as boolean) === false ? { ONLINE_MODE: 'FALSE' } : { ONLINE_MODE: 'TRUE' }),
			...((game.whitelistEnabled as boolean) ? { ENABLE_WHITELIST: 'true' } : {})
		},
		ports: manifest.runtime.ports,
		resources: manifest.runtime.resources,
		stopGracePeriodSeconds: 30,
		readiness: { type: 'tcp', port: GAME_PORT, timeoutSeconds: 120 }
	};
}

async function prepareCustomBackup(_manifest: ShardManifestV1, _runtime: ContainerRuntime): Promise<BackupPreparationResult> {
	return { ok: true, saveCommands: ['save-all', 'save-off'], needsStop: false };
}

export const CustomDriver: ServerDriver<CustomCreateInput> = {
	id: 'minecraft.custom',
	displayName: 'Minecraft Custom JAR',
	description: 'Minecraft server from an imported custom JAR',
	parseCreateInput: parseCustomInput,
	createManifest: createCustomManifest,
	createDeployment: createCustomDeployment,
	gracefulStopCommand: () => 'stop',
	prepareBackup: prepareCustomBackup
};
