import type { PortMapping, ShardResources } from './shard';

export interface ReadinessRule {
	type: 'tcp' | 'http' | 'command';
	port?: number;
	path?: string;
	timeoutSeconds: number;
	expectedStatus?: number;
}

export interface ShardDeploymentSpec {
	image: string;
	containerDataPath: string;
	environment: Record<string, string>;
	ports: PortMapping[];
	resources: ShardResources;
	stopGracePeriodSeconds: number;
	readiness: ReadinessRule;
	secretFiles?: { curseforgeApiKey?: string };
}

export interface ShardSecrets {
	rconPassword?: string;
}
