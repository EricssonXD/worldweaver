import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ShardDeploymentSpec, ShardSecrets } from '$lib/server/core/deployment';
import type { ContainerRuntime, CommandResult } from './container-runtime';

export interface CreateShardContext {
	shardRoot: string;
}

export interface BackupPreparationResult {
	ok: boolean;
	saveCommands?: string[];
	needsStop?: boolean;
}

export interface ServerDriver<CreateInput = unknown> {
	readonly id: string;
	readonly displayName: string;
	readonly description: string;

	parseCreateInput(raw: unknown): CreateInput;
	createManifest(input: CreateInput, context: CreateShardContext): ShardManifestV1;
	createDeployment(manifest: ShardManifestV1, secrets: ShardSecrets): ShardDeploymentSpec;

	gracefulStopCommand(manifest: ShardManifestV1): string | null;

	prepareBackup(
		manifest: ShardManifestV1,
		runtime: ContainerRuntime
	): Promise<BackupPreparationResult>;

	readinessCheck?(
		manifest: ShardManifestV1,
		runtime: ContainerRuntime
	): Promise<boolean>;
}
