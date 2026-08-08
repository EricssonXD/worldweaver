import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	makeHttpsComposeConfigArgs,
	makeHttpsComposeRemoveArgs,
	makeHttpsComposeUpArgs,
	makeHttpsSettingsApplyArgs,
	performHttpsSettingsApply,
	readHttpsSettings,
	readHttpsSettingsApplyStatus,
	writeHttpsComposeEnv
} from '../../../src/lib/server/adapters/runtime/https-settings';
import type { HttpsDeploymentSettings } from '../../../src/lib/shared/https-settings';

const roots: string[] = [];
const enabled: HttpsDeploymentSettings = {
	enabled: true,
	host: '192.168.50.7',
	bind: '0.0.0.0',
	origin: 'https://192.168.50.7',
	origins: 'https://192.168.50.7'
};

function tempRoot(): string {
	const root = mkdtempSync('/tmp/worldweaver-https-settings-');
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('HTTPS deployment runtime', () => {
	it('writes a complete Compose environment without secrets', () => {
		const root = tempRoot();
		const path = writeHttpsComposeEnv(root, enabled, {
			WORLDWEAVER_UID: '1001', WORLDWEAVER_GID: '1002', DOCKER_GID: '998', WORLDWEAVER_BIND: '127.0.0.1', TZ: 'UTC'
		});
		expect(readFileSync(path, 'utf8')).toContain('WORLDWEAVER_HTTPS_HOST="192.168.50.7"\n');
		expect(readFileSync(path, 'utf8')).toContain('COMPOSE_PROFILES="https"\n');
		expect(readFileSync(path, 'utf8')).not.toContain('PASSWORD');
	});

	it('reads the current SvelteKit ORIGIN when no override file exists', () => {
		const root = tempRoot();
		expect(readHttpsSettings(root, { ORIGIN: 'http://127.0.0.1:5217' }).origin).toBe('http://127.0.0.1:5217');
	});

	it('builds profile-aware Compose commands', () => {
		const root = '/srv/worldweaver';
		expect(makeHttpsComposeConfigArgs(root, enabled, '/srv/worldweaver/state/https-settings.env')).toContain('--profile');
		expect(makeHttpsComposeUpArgs(root, enabled, '/srv/worldweaver/state/https-settings.env')).toContain('up');
		expect(makeHttpsComposeRemoveArgs(root, '/srv/worldweaver/state/https-settings.env')).toContain('worldweaver-https');
		expect(makeHttpsSettingsApplyArgs(root, enabled, '/srv/worldweaver/state/https-settings.env', 'worldweaver:local')).toContain('worldweaver:local');
	});

	it('applies settings and records completion', async () => {
		const root = tempRoot();
		writeFileSync(join(root, 'compose.yaml'), 'name: worldweaver\n');
		writeFileSync(join(root, 'nginx.https.conf'), '');
		const commands: string[][] = [];
		await performHttpsSettingsApply(root, enabled, async ({ args }) => {
			commands.push(args);
			return { exitCode: 0, stdout: '', stderr: '' };
		});
		expect(commands.length).toBe(2);
		expect(readHttpsSettingsApplyStatus(root).state).toBe('complete');
		expect(existsSync(join(root, 'state/https-settings.env'))).toBe(true);
	});
});
