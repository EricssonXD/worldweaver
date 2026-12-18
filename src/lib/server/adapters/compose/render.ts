import { validateDeploymentSpec } from './policy';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ShardDeploymentSpec } from '$lib/server/core/deployment';
import { isPtyTerminalEnabled } from '$lib/server/terminal/config';
import { CURSEFORGE_API_KEY_CONTAINER_PATH } from '$lib/server/adapters/filesystem/curseforge-secret';
import { effectiveTimeZone } from '$lib/server/adapters/filesystem/timezone';
import { WorldweaverError } from '$lib/server/core/errors';

/** Render a Compose env_file; a newline in any value would inject extra container variables. */
export function formatEnvFile(entries: Record<string, string>): string {
	return Object.entries(entries).map(([key, value]) => {
		if (!/^[A-Z0-9_]+$/.test(key)) throw new WorldweaverError('VALIDATION_FAILED', `Invalid environment variable name: ${JSON.stringify(key)}`);
		if (/[\r\n\0]/.test(value)) throw new WorldweaverError('VALIDATION_FAILED', `Environment value for ${key} contains a line break or NUL`);
		return `${key}=${value}\n`;
	}).join('');
}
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

// memoryMb is the JVM heap (-Xmx); allow 25% (at least 1 GiB) on top for metaspace, threads, GC and direct buffers.
export function containerMemoryLimitMb(memoryMb: number): number {
	return memoryMb + Math.max(1024, Math.ceil(memoryMb / 4));
}

export const hostTimeZone = () => effectiveTimeZone();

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
	// compose `environment` overrides env_file, so MODS (extras mount + missing-mod URLs) is built only here.
	const mods = [...(extras ? [EXTRA_MODS_TARGET] : []), ...(spec.environment.MODS?.split(',').filter(Boolean) ?? [])];
	// Follow the host's timezone so in-game time and log timestamps match the machine.
	const environment = [
		`      TZ: ${hostTimeZone()}`,
		...(curseforgeSecretPath ? [`      CF_API_KEY_FILE: ${CURSEFORGE_API_KEY_CONTAINER_PATH}`] : []),
		...(extras && mods.length ? [`      MODS: ${mods.join(',')}`] : [])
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
    mem_limit: ${containerMemoryLimitMb(spec.resources.memoryMb)}m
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
      - KILL
    network_mode: bridge
    dns:
      - 1.1.1.1
      - 8.8.8.8
    stdin_open: ${isPtyTerminalEnabled()}
    tty: ${isPtyTerminalEnabled()}
`;
}
