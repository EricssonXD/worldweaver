import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Runs each compose file's worldweaver boot script (self-signed cert generation) against a temp root.
function bootCommand(file: string) {
	const compose = Bun.YAML.parse(readFileSync(resolve(import.meta.dir, '../../..', file), 'utf8')) as {
		services: Record<string, { command: string[] }>;
	};
	const [shell, flags, script] = compose.services.worldweaver.command;
	// Stop before the server starts.
	return [shell, flags, script.replaceAll('$$', '$').replace(/^\s*(bun install|exec ).*$/gm, '').trimEnd() + '\nexit 0'];
}

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe.each([
	['compose.yaml', 'WORLDWEAVER_HTTPS_HOST', 'server'],
	['compose.dev.yaml', 'WORLDWEAVER_DEV_HTTPS_HOST', 'dev-server']
])('%s TLS boot script', (file, hostVar, prefix) => {
	it('generates the certificate without leaving mktemp files behind', () => {
		const [shell, flags, script] = bootCommand(file);
		const root = mkdtempSync('/tmp/worldweaver-test-tls-');
		roots.push(root);
		mkdirSync(join(root, 'state/tls'), { recursive: true });
		const result = spawnSync(shell, [flags, script], {
			env: { ...process.env, WORLDWEAVER_ROOT: root, [hostVar]: 'ww.test' },
			encoding: 'utf8'
		});
		expect(result.status).toBe(0);
		expect(readdirSync(join(root, 'state/tls')).sort()).toEqual(
			[`${prefix}.crt`, `${prefix}.key`, prefix === 'server' ? 'host' : 'dev-host'].sort()
		);
	});
});
