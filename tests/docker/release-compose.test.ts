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
			WORLDWEAVER_HOST_ROOT: root
		});
		const output = result.stdout.toString();

		expect(result.exitCode).toBe(0);
		expect(output).toContain('ghcr.io/ericssonxd/worldweaver:latest');
		expect(output).toContain(`source: ${root}`);
		expect(output).toContain(`target: ${root}`);
		expect(output).toContain(`WORLDWEAVER_ROOT: ${root}`);
		expect(output).not.toContain('worldweaver-https:');
		expect(readFileSync('compose.yaml', 'utf8')).not.toContain('build:');
	});

	it('validates the optional HTTPS gateway for a LAN IP', () => {
		const result = compose(['-f', 'compose.yaml', '--profile', 'https', 'config'], {
			WORLDWEAVER_HOST_ROOT: `/tmp/worldweaver-compose-${process.pid}`,
			WORLDWEAVER_HTTPS_HOST: '192.168.50.7',
			WORLDWEAVER_HTTPS_BIND: '192.168.50.7'
		});
		const output = result.stdout.toString();

		expect(result.exitCode).toBe(0);
		expect(output).toContain('worldweaver-https:');
		expect(output).toContain('nginx:alpine');
		expect(output).toContain('192.168.50.7');
		expect(output).toContain('published: "25555"');
		expect(output).toContain('WORLDWEAVER_HTTPS_HOST is required when the https profile is enabled');
		expect(readFileSync('nginx.https.conf', 'utf8')).toContain('ssl_certificate /srv/worldweaver/state/tls/server.crt;');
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
			WORLDWEAVER_HOST_ROOT: `/tmp/worldweaver-compose-${process.pid}`
		});

		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toContain('worldweaver:local');
	});
});
