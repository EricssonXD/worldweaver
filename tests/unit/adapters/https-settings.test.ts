import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	makeHttpsComposeConfigArgs,
	makeHttpsComposeRemoveArgs,
	makeHttpsComposeUpArgs,
	makeHttpsSettingsApplyArgs,
	performHttpsSettingsApply,
	readHttpsSettings,
	readHttpsSettingsApplyStatus,
	reconcileHttpsSettingsApplyStatus,
	requestHttpsSettingsApply,
	writeHttpsComposeEnv
} from '../../../src/lib/server/adapters/runtime/https-settings';
import type { HttpsDeploymentSettings } from '../../../src/lib/shared/https-settings';

const roots: string[] = [];
const enabled: HttpsDeploymentSettings = {
	enabled: true,
	host: '192.168.50.7',
	bind: '192.168.50.7',
	origin: 'https://192.168.50.7:25555',
	origins: 'https://192.168.50.7:25555'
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

	it('binds HTTP to all interfaces when HTTPS is off, loopback when nginx fronts it', () => {
		const root = tempRoot();
		const off = { enabled: false, host: '', bind: '0.0.0.0', origin: 'http://localhost:25555', origins: 'http://localhost:25555' };
		expect(readFileSync(writeHttpsComposeEnv(root, off, {}), 'utf8')).toContain('WORLDWEAVER_BIND="0.0.0.0"\n');
		expect(readFileSync(writeHttpsComposeEnv(root, enabled, {}), 'utf8')).toContain('WORLDWEAVER_BIND="127.0.0.1"\n');
	});

	it('reads the current SvelteKit ORIGIN when no override file exists', () => {
		const root = tempRoot();
		expect(readHttpsSettings(root, { ORIGIN: 'http://127.0.0.1:5217' }).origin).toBe('http://127.0.0.1:5217');
	});

	it('treats the persisted settings file as authoritative', () => {
		const root = tempRoot();
		mkdirSync(join(root, 'state'));
		writeFileSync(join(root, 'state/https-settings.json'), JSON.stringify({ ...enabled, enabled: false, origin: 'http://localhost:25555', origins: 'http://localhost:25555' }));
		expect(readHttpsSettings(root, { COMPOSE_PROFILES: 'https', WORLDWEAVER_ORIGIN: enabled.origin }).enabled).toBe(false);
	});

	it('builds profile-aware Compose commands', () => {
		const root = '/srv/worldweaver';
		expect(makeHttpsComposeConfigArgs(root, enabled, '/srv/worldweaver/state/https-settings.env')).toContain('--profile');
		expect(makeHttpsComposeUpArgs(root, enabled, '/srv/worldweaver/state/https-settings.env')).toContain('up');
		expect(makeHttpsComposeRemoveArgs(root, '/srv/worldweaver/state/https-settings.env')).toContain('worldweaver-https');
		expect(makeHttpsSettingsApplyArgs(root, enabled, '/srv/worldweaver/state/https-settings.env', 'worldweaver:local')).toContain('worldweaver:local');
	});

	it('includes the local production override when present', () => {
		const root = tempRoot();
		writeFileSync(join(root, 'compose.yaml'), 'name: worldweaver\n');
		writeFileSync(join(root, 'compose.local.yaml'), 'services: {}\n');
		const args = makeHttpsComposeConfigArgs(root, enabled, join(root, 'state/https-settings.env'));
		expect(args).toContain(join(root, 'compose.local.yaml'));
		expect(args).toContain(join(root, 'compose.https.yaml'));
	});

	it('applies settings and records completion', async () => {
		const root = tempRoot();
		writeFileSync(join(root, 'compose.yaml'), 'name: worldweaver\n');
		writeFileSync(join(root, 'compose.https.yaml'), 'services: {}\n');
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

	it('fails before persisting when the HTTPS override is missing', () => {
		const root = tempRoot();
		writeFileSync(join(root, 'compose.yaml'), 'name: worldweaver\n');
		writeFileSync(join(root, 'nginx.https.conf'), '');
		expect(() => requestHttpsSettingsApply(root, enabled)).toThrow('compose.https.yaml was not found');
		expect(existsSync(join(root, 'state/https-settings.json'))).toBe(false);
	});

	it('passes the host Docker group to the helper and commits staged files only after up', () => {
		const root = tempRoot();
		const previous = process.env.DOCKER_GID;
		process.env.DOCKER_GID = '966';
		try {
			const args = makeHttpsSettingsApplyArgs(root, enabled, join(root, 'state/https-settings.pending.env'), 'worldweaver:local');
			expect(args[args.indexOf('--group-add') + 1]).toBe('966');
			expect(args.join(' ')).toContain('--env BODY_SIZE_LIMIT --env WORLDWEAVER_TRUST_PROXY');
			expect(args[args.indexOf('--name') + 1]).toMatch(/^worldweaver-https-settings-apply-[0-9a-f]{8}$/);
			expect(args).toContain('worldweaver.helper=https-settings-apply');
			const script = args.at(-1)!;
			expect(script.indexOf("'up'")).toBeLessThan(script.indexOf(`mv -f '${join(root, 'state/https-settings.pending.json')}' '${join(root, 'state/https-settings.json')}'`));
			expect(script).toContain(`mv -f '${join(root, 'state/https-settings.pending.env')}' '${join(root, 'state/https-settings.env')}'`);
		} finally {
			if (previous === undefined) delete process.env.DOCKER_GID;
			else process.env.DOCKER_GID = previous;
		}
	});

	it('does not persist settings when the apply job cannot start, and allows a retry', async () => {
		const root = tempRoot();
		for (const file of ['compose.yaml', 'compose.https.yaml', 'nginx.https.conf']) writeFileSync(join(root, file), 'services: {}\n');
		const execute = async ({ args }: { args: string[] }) =>
			args[0] === 'run' ? { exitCode: 1, stdout: '', stderr: 'run boom' } : { exitCode: 0, stdout: 'worldweaver:local', stderr: '' };

		expect(requestHttpsSettingsApply(root, enabled, execute).state).toBe('applying');
		for (let i = 0; i < 50 && readHttpsSettingsApplyStatus(root).state === 'applying'; i++) await Bun.sleep(10);

		expect(readHttpsSettingsApplyStatus(root)).toMatchObject({ state: 'failed', message: 'run boom' });
		expect(existsSync(join(root, 'state/https-settings.json'))).toBe(false);
		expect(existsSync(join(root, 'state/https-settings.env'))).toBe(false);
		expect(readHttpsSettings(root, {}).enabled).toBe(false);
		expect(requestHttpsSettingsApply(root, enabled, () => new Promise(() => undefined)).state).toBe('applying');
	});

	it('clears a dead applying state on startup but keeps one a live helper still owns', async () => {
		const root = tempRoot();
		mkdirSync(join(root, 'state'));
		const seed = () => writeFileSync(join(root, 'state/https-settings-status.json'), JSON.stringify({ state: 'applying', message: 'Starting…' }));
		const ps = (stdout: string) => async ({ args }: { args: string[] }) => {
			expect(args).toEqual(['ps', '--quiet', '--filter', 'label=worldweaver.helper=https-settings-apply']);
			return { exitCode: 0, stdout, stderr: '' };
		};

		seed();
		await reconcileHttpsSettingsApplyStatus(root, ps('abc123\n'));
		expect(readHttpsSettingsApplyStatus(root).state).toBe('applying');

		await reconcileHttpsSettingsApplyStatus(root, ps(''));
		expect(readHttpsSettingsApplyStatus(root).state).toBe('failed');

		seed();
		await reconcileHttpsSettingsApplyStatus(root, async () => { throw new Error('docker unavailable'); });
		expect(readHttpsSettingsApplyStatus(root).state).toBe('failed');
	});

	it('explains that the development Compose stack is HTTP-only', () => {
		const previousMode = process.env.WORLDWEAVER_DEV_MODE;
		process.env.WORLDWEAVER_DEV_MODE = '1';
		try {
			expect(() => requestHttpsSettingsApply(tempRoot(), enabled)).toThrow('compose.dev.yaml is HTTP-only');
		} finally {
			if (previousMode === undefined) delete process.env.WORLDWEAVER_DEV_MODE;
			else process.env.WORLDWEAVER_DEV_MODE = previousMode;
		}
	});
});
