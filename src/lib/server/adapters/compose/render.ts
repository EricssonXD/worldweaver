import { validateDeploymentSpec } from './policy';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ShardDeploymentSpec } from '$lib/server/core/deployment';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';

export interface RenderComposeInput {
	manifest: ShardManifestV1;
	spec: ShardDeploymentSpec;
	workspacePath: string;
	dataPath: string;
	envFilePath: string;
	secrets?: { rconPassword?: string };
}

export function renderCompose(input: RenderComposeInput): string {
	validateDeploymentSpec(input.spec);

	const { manifest, spec, workspacePath, dataPath, envFilePath } = input;
	const { runtime } = manifest;

	const envFile = envFilePath;

	const ports = spec.ports
		.map(p => `      - "${p.hostPort}:${p.containerPort}/${p.protocol}"`)
		.join('\n');

	const labels = [
		`      worldweaver.managed: "true"`,
		`      worldweaver.shard-id: "${manifest.id}"`,
		`      worldweaver.shard-type: "${manifest.driver}"`,
		`      worldweaver.shard-slug: "${manifest.slug}"`
	].join('\n');

	return `name: ${runtime.projectName}

services:
  "${manifest.slug}":
    image: ${spec.image}
    container_name: ${runtime.containerName}
    restart: \${WORLDWEAVER_RESTART_POLICY:-no}
    init: true
    env_file: ${envFile}
    volumes:
      - ${dataPath}:${spec.containerDataPath}
    ports:
${ports}
    labels:
${labels}
    mem_limit: ${spec.resources.memoryMb}m
    cpus: ${spec.resources.cpuLimit}
    pids_limit: ${spec.resources.pidsLimit}
    stop_grace_period: ${spec.stopGracePeriodSeconds}s
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    cap_add:
      - SETUID
      - SETGID
    network_mode: bridge
    stdin_open: ${isPtyTerminalEnabled()}
    tty: ${isPtyTerminalEnabled()}
`;
}
