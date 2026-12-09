import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Runs each compose file's permissions script as the current user against a temp root.
function permissionsCommand(file: string, service: string) {
	const compose = Bun.YAML.parse(readFileSync(resolve(import.meta.dir, '../../..', file), 'utf8')) as {
		services: Record<string, { command: string[] }>;
	};
	return compose.services[service].command;
}

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const mode = (path: string) => statSync(path).mode & 0o777;

describe.each([
	['compose.yaml', 'worldweaver-permissions'],
	['compose.dev.yaml', 'worldweaver-dev-permissions']
])('%s permissions boot script', (file, service) => {
	it('keeps secrets and .env owner-only and shard data writable by game containers', () => {
		const [shell, flags, script] = permissionsCommand(file, service);
		const root = mkdtempSync('/tmp/worldweaver-test-permissions-');
		roots.push(root);
		const shard = join(root, 'servers/minecraft/paper');
		mkdirSync(join(root, 'secrets'), { recursive: true, mode: 0o700 });
		writeFileSync(join(root, 'secrets/curseforge-api-key'), 'key\n', { mode: 0o600 });
		mkdirSync(join(shard, 'data/world'), { recursive: true, mode: 0o755 });
		writeFileSync(join(shard, '.env'), 'EULA=TRUE\n', { mode: 0o600 });
		writeFileSync(join(shard, 'compose.yaml'), 'services: {}\n', { mode: 0o644 });
		writeFileSync(join(shard, 'data/world/level.dat'), '', { mode: 0o644 });

		// The dev script also prepares the node_modules volume at /app/node_modules.
		const nodeModules = join(root, 'node_modules-volume');
		const result = spawnSync(shell, [flags, script.replaceAll('$$', '$').replaceAll('/app/node_modules', nodeModules)], {
			env: {
				...process.env,
				WORLDWEAVER_HOST_ROOT: root,
				WORLDWEAVER_ROOT: root,
				WORLDWEAVER_UID: String(process.getuid!()),
				WORLDWEAVER_GID: String(process.getgid!())
			},
			encoding: 'utf8'
		});
		expect(result.stderr).toBe('');
		expect(result.status).toBe(0);

		expect(mode(join(root, 'secrets'))).toBe(0o700);
		expect(mode(join(root, 'secrets/curseforge-api-key'))).toBe(0o600);
		expect(mode(join(shard, '.env'))).toBe(0o600);
		// "Other" bits: writable by the UID-1000 game whatever WORLDWEAVER_UID is.
		expect(mode(join(shard, 'data')) & 0o007).toBe(0o007);
		expect(mode(join(shard, 'data/world')) & 0o007).toBe(0o007);
		expect(mode(join(shard, 'data/world/level.dat')) & 0o006).toBe(0o006);
		// Everything else is still group-shared and closed to other host users.
		expect(mode(join(shard, 'compose.yaml'))).toBe(0o660);
		expect(mode(join(root, 'servers')) & 0o007).toBe(0);
		expect(mode(shard) & 0o007).toBe(0);
	});
});
