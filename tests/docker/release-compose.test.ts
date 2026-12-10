import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const RUN_DOCKER = process.env.RUN_DOCKER_TESTS === '1';

function compose(args: string[], env: Record<string, string> = {}) {
	return Bun.spawnSync(['docker', 'compose', ...args], {
		stdout: 'pipe',
		stderr: 'pipe',
		env: { ...process.env, ...env }
	});
}

describe.skipIf(!RUN_DOCKER)('release Compose contract (docker)', () => {
	it('validates the release file without a build context', () => {
		const root = `/tmp/worldweaver-compose-${process.pid}`;
		const result = compose(['-f', 'compose.yaml', 'config'], {
			COMPOSE_PROFILES: '',
			WORLDWEAVER_BIND: '',
			WORLDWEAVER_HOST_ROOT: root
		});
		const output = result.stdout.toString();

		expect(result.exitCode).toBe(0);
		expect(output).toContain('ghcr.io/ericssonxd/worldweaver:latest');
		expect(output).toContain(`source: ${root}`);
		expect(output).toContain(`target: ${root}`);
		expect(output).toContain(`WORLDWEAVER_ROOT: ${root}`);
		expect(output).toContain('BODY_SIZE_LIMIT: 16M');
		// Fresh HTTP installs are reachable from the LAN.
		expect(output).toContain('host_ip: 0.0.0.0');
		expect(output).not.toContain('worldweaver-https:');
		expect(readFileSync('compose.yaml', 'utf8')).not.toContain('build:');
		expect(readFileSync('compose.https.yaml', 'utf8')).toContain('ports: !reset []');
	});

	it('passes a non-default DOCKER_GID to both the socket group and the manager env', () => {
		const result = compose(['-f', 'compose.yaml', 'config', '--format', 'json'], {
			COMPOSE_PROFILES: '',
			WORLDWEAVER_HOST_ROOT: `/tmp/worldweaver-compose-${process.pid}`,
			DOCKER_GID: '966'
		});
		expect(result.exitCode).toBe(0);
		const manager = JSON.parse(result.stdout.toString()).services.worldweaver;
		expect(manager.group_add).toEqual(['966']);
		// Detached update/HTTPS helpers read it from the manager's environment.
		expect(manager.environment.DOCKER_GID).toBe('966');
	});

	it('validates the optional HTTPS gateway for a LAN IP', () => {
		const result = compose(['-f', 'compose.yaml', '-f', 'compose.https.yaml', '--profile', 'https', 'config'], {
			WORLDWEAVER_HOST_ROOT: `/tmp/worldweaver-compose-${process.pid}`,
			WORLDWEAVER_HTTPS_HOST: '192.168.50.7',
			WORLDWEAVER_HTTPS_BIND: '192.168.50.7'
		});
		const output = result.stdout.toString();

		expect(result.exitCode).toBe(0);
		expect(output).toContain('worldweaver-https:');
		expect(output).toContain('nginx:alpine');
		expect(output).toContain('192.168.50.7');
		expect(output).toContain('host_ip: 0.0.0.0');
		expect(output).toContain('published: "25555"');
		expect(output).not.toContain('target: 3000');
		expect(output).toContain('WORLDWEAVER_HTTPS_HOST is required when the https profile is enabled');
		expect(readFileSync('nginx.https.conf', 'utf8')).toContain('ssl_certificate /srv/worldweaver/state/tls/server.crt;');
		expect(readFileSync('nginx.https.conf', 'utf8')).toContain('client_max_body_size 16m;');
		expect(readFileSync('nginx.https.conf', 'utf8')).toContain('proxy_set_header Host $http_host;');
		expect(readFileSync('nginx.https.conf', 'utf8')).toContain('proxy_set_header Upgrade $http_upgrade;');
	});

	it('keeps the local production build override working', () => {
		const result = compose([
			'-f', 'compose.yaml',
			'-f', 'compose.local.yaml',
			'config',
			'--images'
		], {
			COMPOSE_PROFILES: '',
			WORLDWEAVER_HOST_ROOT: `/tmp/worldweaver-compose-${process.pid}`
		});

		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toContain('worldweaver:local');
	});

	it('validates HTTPS development with an internal app and gateway', () => {
		const result = compose(['-f', 'compose.dev.yaml', 'config'], {
			COMPOSE_PROFILES: '',
			WORLDWEAVER_HOST_ROOT: `/tmp/worldweaver-dev-compose-${process.pid}`,
			WORLDWEAVER_DEV_HTTPS_HOST: 'localhost',
			WORLDWEAVER_DEV_ORIGIN: 'https://localhost:25555',
			WORLDWEAVER_DEV_ORIGINS: 'https://localhost:25555'
		});
		const output = result.stdout.toString();

		expect(result.exitCode).toBe(0);
		expect(output).toContain('worldweaver-dev-https:');
		expect(output).toContain('host_ip: 0.0.0.0');
		expect(output).toContain('target: 443');
		expect(output).toContain('BODY_SIZE_LIMIT: 16M');
		expect(output).not.toContain('target: 5173');
		expect(readFileSync('compose.dev.yaml', 'utf8')).toContain('dev-server.crt');
		expect(readFileSync('nginx.dev.https.conf', 'utf8')).toContain('client_max_body_size 16m;');
		expect(readFileSync('nginx.dev.https.conf', 'utf8')).toContain('proxy_pass http://worldweaver:5173;');
		expect(readFileSync('vite.config.ts', 'utf8')).toContain('const hmrProtocol');
	});
});
