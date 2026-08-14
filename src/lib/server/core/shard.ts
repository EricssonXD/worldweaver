import type { JavaVersion } from '$lib/shared/constants';

export type ShardId = string;

export type DriverId =
	| 'minecraft.paper'
	| 'minecraft.vanilla'
	| 'minecraft.custom'
	| 'minecraft.fabric'
	| 'minecraft.forge'
	| 'minecraft.neoforge'
	| 'minecraft.quilt'
	| 'minecraft.modrinth'
	| 'minecraft.curseforge'
	| 'minecraft.ftb'
	| 'corekeeper';

export type Protocol = 'tcp' | 'udp';

export interface PortMapping {
	name: string;
	hostPort: number;
	containerPort: number;
	protocol: Protocol;
}

export interface ShardResources {
	memoryMb: number;
	/** Initial JVM heap size; omitted on legacy manifests. */
	initMemoryMb?: number;
	cpuLimit: number;
	pidsLimit: number;
}

export interface ShardRuntime {
	projectName: string;
	containerName: string;
	autoRestart?: boolean;
	/** User policy; image is derived from this and game.version. */
	javaVersion?: JavaVersion;
	image: string;
	resources: ShardResources;
	ports: PortMapping[];
}

export interface ShardManifestV1 {
	schemaVersion: 1;
	id: ShardId;
	slug: string;
	displayName: string;
	driver: DriverId;
	createdAt: string;
	runtime: ShardRuntime;
	game: Record<string, unknown>;
}

export type ShardManifest = ShardManifestV1;

export function manifestFilePath(shardRoot: string): string {
	return `${shardRoot}/shard.json`;
}

export function composeFilePath(shardRoot: string): string {
	return `${shardRoot}/compose.yaml`;
}

export function envFilePath(shardRoot: string): string {
	return `${shardRoot}/.env`;
}

export function backupsDirPath(shardRoot: string): string {
	return `${shardRoot}/backups`;
}

export function dataDirPath(shardRoot: string): string {
	return `${shardRoot}/data`;
}

export function shardFamily(driver: DriverId): string {
	switch (driver) {
		case 'minecraft.paper':
		case 'minecraft.vanilla':
		case 'minecraft.custom':
		case 'minecraft.fabric':
		case 'minecraft.forge':
		case 'minecraft.neoforge':
		case 'minecraft.quilt':
		case 'minecraft.modrinth':
		case 'minecraft.curseforge':
		case 'minecraft.ftb':
			return 'minecraft';
		case 'corekeeper':
			return 'corekeeper';
	}
}

export function containerName(shardId: ShardId): string {
	return `ww-${shardId}`;
}

export function projectName(shardId: ShardId): string {
	return `ww-${shardId}`;
}
