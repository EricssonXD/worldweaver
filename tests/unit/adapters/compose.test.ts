import { afterEach, describe, it, expect } from 'bun:test';
import { containerMemoryLimitMb, formatEnvFile, renderCompose } from '../../../src/lib/server/adapters/compose/render';
import { validateDeploymentSpec } from '../../../src/lib/server/adapters/compose/policy';
import type { ShardDeploymentSpec } from '../../../src/lib/server/core/deployment';
import type { ShardManifestV1 } from '../../../src/lib/server/core/shard';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const validManifest: ShardManifestV1 = {
	schemaVersion: 1,
	id: 'abc-123',
	slug: 'my-world',
	displayName: 'My World',
	driver: 'minecraft.paper',
	createdAt: '2026-01-01T00:00:00.000Z',
	runtime: {
		projectName: 'ww-abc-123',
		containerName: 'ww-abc-123',
		image: 'itzg/minecraft-server:latest',
		resources: {
			memoryMb: 2048,
			cpuLimit: 2,
			pidsLimit: 512
		},
		ports: [
			{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' }
		]
	},
	game: {
		version: '1.21',
		motd: 'Welcome'
	}
};

const originalTransport = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;

afterEach(() => {
	if (originalTransport === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = originalTransport;
});

const validSpec: ShardDeploymentSpec = {
	image: 'itzg/minecraft-server:latest',
	containerDataPath: '/data',
	environment: { EULA: 'TRUE', TYPE: 'PAPER' },
	ports: [{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' }],
	resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 },
	stopGracePeriodSeconds: 30,
	readiness: { type: 'tcp', port: 25565, timeoutSeconds: 60 }
};

describe('validateDeploymentSpec', () => {
	it('accepts valid spec', () => {
		expect(() => validateDeploymentSpec(validSpec)).not.toThrow();
	});

	it('rejects missing image', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, image: '' })).toThrow(WorldweaverError);
	});

	it('rejects image with protocol', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, image: 'https://bad.com/image' })).toThrow(WorldweaverError);
	});

	it('rejects low memory', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, resources: { ...validSpec.resources, memoryMb: 16 } })).toThrow(WorldweaverError);
	});

	it('rejects zero CPU', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, resources: { ...validSpec.resources, cpuLimit: 0 } })).toThrow(WorldweaverError);
	});

	it('rejects missing ports', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, ports: [] })).toThrow(WorldweaverError);
	});

	it('rejects invalid host port', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, ports: [{ name: 'bad', hostPort: 0, containerPort: 25565, protocol: 'tcp' }] })).toThrow(WorldweaverError);
	});

	it('rejects stop grace period too high', () => {
		expect(() => validateDeploymentSpec({ ...validSpec, stopGracePeriodSeconds: 999 })).toThrow(WorldweaverError);
	});
});

describe('renderCompose', () => {
	it('enables stdin and tty only in PTY mode', () => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'pty';
		const ptyYaml = renderCompose({ manifest: validManifest, spec: validSpec, workspacePath: '/tmp', dataPath: '/tmp/data', envFilePath: '/tmp/.env' });
		expect(ptyYaml).toContain('stdin_open: true');
		expect(ptyYaml).toContain('tty: true');

		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
		const legacyYaml = renderCompose({ manifest: validManifest, spec: validSpec, workspacePath: '/tmp', dataPath: '/tmp/data', envFilePath: '/tmp/.env' });
		expect(legacyYaml).toContain('stdin_open: false');
		expect(legacyYaml).toContain('tty: false');
	});

	it('mounts the CurseForge key as a Compose secret', () => {
		const yaml = renderCompose({
			manifest: { ...validManifest, driver: 'minecraft.curseforge' },
			spec: { ...validSpec, secretFiles: { curseforgeApiKey: '/srv/worldweaver/secrets/curseforge-api-key' } },
			workspacePath: '/tmp', dataPath: '/tmp/data', envFilePath: '/tmp/.env'
		});
		expect(yaml).toContain('CF_API_KEY_FILE: /run/secrets/cf_api_key');
		expect(yaml).toContain('file: /srv/worldweaver/secrets/curseforge-api-key');
		expect(yaml).toContain('secrets:\n      - cf_api_key');
		expect(yaml).not.toContain('CF_API_KEY:');
	});

	it('caps container memory above the JVM heap in valid Compose YAML', () => {
		const yaml = renderCompose({ manifest: validManifest, spec: validSpec, workspacePath: '/tmp', dataPath: '/tmp/data', envFilePath: '/tmp/.env' });
		const service = (Bun.YAML.parse(yaml) as { services: Record<string, { mem_limit: string }> }).services[validManifest.slug];
		expect(service.mem_limit).toBe(`${containerMemoryLimitMb(validSpec.resources.memoryMb)}m`);
		expect(containerMemoryLimitMb(2048)).toBe(3072);
		expect(containerMemoryLimitMb(8192)).toBe(10240);
	});

	it('uses the restart policy from the generated environment', () => {
		const yaml = renderCompose({ manifest: validManifest, spec: validSpec, workspacePath: '/tmp', dataPath: '/tmp/data', envFilePath: '/tmp/.env' });
		expect(yaml).toContain('restart: ${WORLDWEAVER_RESTART_POLICY:-no}');
	});

	it('produces deterministic YAML output', () => {
		const yaml = renderCompose({
			manifest: validManifest,
			spec: validSpec,
			workspacePath: '/srv/worldweaver/shards/minecraft/my-world',
			dataPath: '/srv/worldweaver/shards/minecraft/my-world/data',
			envFilePath: '/srv/worldweaver/shards/minecraft/my-world/.env'
		});

		expect(yaml).toContain('name: ww-abc-123');
		expect(yaml).toContain('image: itzg/minecraft-server:latest');
		expect(yaml).toContain('container_name: ww-abc-123');
		expect(yaml).toContain('worldweaver.managed: "true"');
		expect(yaml).toContain('worldweaver.shard-id: "abc-123"');
		expect(yaml).toContain('worldweaver.shard-type: "minecraft.paper"');
		expect(yaml).toContain('worldweaver.shard-slug: "my-world"');
		expect(yaml).toContain('mem_limit: 3072m');
		expect(yaml).toContain('cpus: 2');
		expect(yaml).toContain('pids_limit: 512');
		expect(yaml).toContain('stop_grace_period: 30s');
		expect(yaml).toContain('dns:\n      - 1.1.1.1\n      - 8.8.8.8');
		expect(yaml).toContain('no-new-privileges:true');
		expect(yaml).toContain('cap_drop:\n      - ALL');
		expect(yaml).toContain('cap_add:\n      - SETUID\n      - SETGID\n      - KILL');
		expect(yaml).toContain('"25565:25565/tcp"');
	});

	it('renders multiple ports', () => {
		const multiPortSpec: ShardDeploymentSpec = {
			...validSpec,
			ports: [
				{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' },
				{ name: 'rcon', hostPort: 25575, containerPort: 25575, protocol: 'tcp' },
				{ name: 'query', hostPort: 25577, containerPort: 25577, protocol: 'udp' }
			]
		};

		const yaml = renderCompose({
			manifest: validManifest,
			spec: multiPortSpec,
			workspacePath: '/srv/worldweaver/shards/minecraft/my-world',
			dataPath: '/srv/worldweaver/shards/minecraft/my-world/data',
			envFilePath: '/srv/worldweaver/shards/minecraft/my-world/.env'
		});

		expect(yaml).toContain('"25565:25565/tcp"');
		expect(yaml).toContain('"25575:25575/tcp"');
		expect(yaml).toContain('"25577:25577/udp"');
	});

	it('includes env_file reference', () => {
		const yaml = renderCompose({
			manifest: validManifest,
			spec: validSpec,
			workspacePath: '/srv/worldweaver/shards/minecraft/my-world',
			dataPath: '/srv/worldweaver/shards/minecraft/my-world/data',
			envFilePath: '/srv/worldweaver/shards/minecraft/my-world/.env'
		});

		expect(yaml).toContain('env_file: /srv/worldweaver/shards/minecraft/my-world/.env');
	});

	it('includes data volume mount', () => {
		const yaml = renderCompose({
			manifest: validManifest,
			spec: validSpec,
			workspacePath: '/srv/worldweaver/shards/minecraft/my-world',
			dataPath: '/srv/worldweaver/shards/minecraft/my-world/data',
			envFilePath: '/srv/worldweaver/shards/minecraft/my-world/.env'
		});

		expect(yaml).toContain('- /srv/worldweaver/shards/minecraft/my-world/data:/data');
	});
});

describe('renderCompose MODS', () => {
	const url = 'https://edge.forgecdn.net/files/7296/748/ftb-library-forge-2001.2.12.jar';
	const paren = 'https://mediafilez.forgecdn.net/files/5000/123/BalloonBox1.20.1(Forge)vs.1.0.3.jar';
	const modrinth: ShardManifestV1 = {
		...validManifest, driver: 'minecraft.modrinth',
		game: { version: '1.21', modpackProjectId: 'p', modpackVersionId: 'v' }
	};
	const render = (manifest: ShardManifestV1, MODS?: string) => renderCompose({
		manifest, spec: { ...validSpec, environment: { ...validSpec.environment, ...(MODS ? { MODS } : {}) } },
		workspacePath: '/tmp/s', dataPath: '/tmp/s/data', envFilePath: '/tmp/s/.env'
	});

	it('merges /extras with URLs in the compose environment', () => {
		expect(render(modrinth, `${url},${paren}`)).toContain(`      MODS: /extras,${url},${paren}\n`);
	});
	it('keeps /extras alone when there are no URLs', () => {
		expect(render(modrinth)).toContain('      MODS: /extras\n');
	});
	it('leaves URLs to env_file when the extras mount is unsupported', () => {
		const yaml = render(validManifest, url);
		expect(yaml).not.toContain('MODS:');
		expect(formatEnvFile({ MODS: `${url},${paren}` })).toBe(`MODS=${url},${paren}\n`);
	});
});

describe('formatEnvFile', () => {
	it('renders one KEY=value line per entry', () => {
		expect(formatEnvFile({ EULA: 'TRUE', CF_SLUG: 'atm8' })).toBe('EULA=TRUE\nCF_SLUG=atm8\n');
	});

	it('rejects values that would inject extra variables and invalid keys', () => {
		for (const entries of [{ VERSION: '1.21\nJVM_OPTS=-Dx' }, { VERSION: '1.21\rX=1' }, { VERSION: 'a\0b' }, { 'BAD KEY': 'x' }, { 'A\nB': 'x' }, { lower: 'x' }]) {
			try {
				formatEnvFile(entries);
				throw new Error('expected rejection');
			} catch (err) {
				expect((err as WorldweaverError).code).toBe('VALIDATION_FAILED');
			}
		}
	});
});
