import { validateDeploymentSpec } from './policy';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ShardDeploymentSpec } from '$lib/server/core/deployment';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { CURSEFORGE_API_KEY_CONTAINER_PATH } from '$lib/server/adapters/filesystem/curseforge-secret';
import { EXTRA_MODS_DIRECTORY, EXTRA_MODS_TARGET, supportsExtraMods } from '$lib/server/core/extra-mods';
import { join } from 'node:path';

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
	const curseforgeSecretPath = spec.secretFiles?.curseforgeApiKey;
	const secretConfig = curseforgeSecretPath
		? `\nsecrets:\n  cf_api_key:\n    file: ${curseforgeSecretPath}\n`
		: '';
	const extras = supportsExtraMods(manifest);
	const environment = [
		...(curseforgeSecretPath ? [`      CF_API_KEY_FILE: ${CURSEFORGE_API_KEY_CONTAINER_PATH}`] : []),
		...(extras ? [`      MODS: ${EXTRA_MODS_TARGET}`] : [])
	];
	const serviceEnvironment = environment.length ? `    environment:\n${environment.join('\n')}\n` : '';
	const serviceSecret = curseforgeSecretPath ? '    secrets:\n      - cf_api_key\n' : '';
	const extraMount = extras ? `\n      - type: bind\n        source: ${JSON.stringify(join(dataPath, EXTRA_MODS_DIRECTORY).replaceAll('$', '$$'))}\n        target: ${EXTRA_MODS_TARGET}\n        read_only: true\n        bind:\n          create_host_path: false` : '';

	// ponytail: fixed public DNS avoids broken Docker bridge forwarding; make DNS configurable per host if restricted networks need internal resolvers.
	return `name: ${runtime.projectName}
${secretConfig}
services:
  "${manifest.slug}":
    image: ${spec.image}
    container_name: ${runtime.containerName}
    restart: \${WORLDWEAVER_RESTART_POLICY:-no}
    init: true
    env_file: ${envFile}
${serviceEnvironment}${serviceSecret}    volumes:
      - ${dataPath}:${spec.containerDataPath}${extraMount}
    ports:
${ports}
    labels:
${labels}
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
    dns:
      - 1.1.1.1
      - 8.8.8.8
    stdin_open: ${isPtyTerminalEnabled()}
    tty: ${isPtyTerminalEnabled()}
`;
}
