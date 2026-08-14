import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	makeWorldweaverPullArgs,
	makeWorldweaverUpArgs,
	performWorldweaverUpdate,
	readWorldweaverUpdateStatus,
	requestWorldweaverUpdate
} from '../../../src/lib/server/adapters/runtime/worldweaver-update';

const tempRoot = () => `/tmp/worldweaver-update-${crypto.randomUUID()}`;
const composeProfiles = process.env.COMPOSE_PROFILES;

beforeAll(() => { delete process.env.COMPOSE_PROFILES; });
afterAll(() => {
	if (composeProfiles === undefined) delete process.env.COMPOSE_PROFILES;
	else process.env.COMPOSE_PROFILES = composeProfiles;
});

describe('Worldweaver updater', () => {
	it('builds service-scoped Compose commands using the installation root', () => {
		const root = tempRoot();
		expect(makeWorldweaverPullArgs(root)).toEqual([
			'compose', '--project-name', 'worldweaver', '--project-directory', root, '--file', join(root, 'compose.yaml'), 'pull', 'worldweaver'
		]);
		expect(makeWorldweaverUpArgs(root)).toEqual([
			'compose', '--project-name', 'worldweaver', '--project-directory', root, '--file', join(root, 'compose.yaml'), 'up', '-d', '--no-deps', 'worldweaver'
		]);
	});

	it('includes the local production override when present', () => {
		const root = tempRoot();
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, 'compose.local.yaml'), 'services: {}\n');
		expect(makeWorldweaverUpArgs(root)).toContain(join(root, 'compose.local.yaml'));
		rmSync(root, { recursive: true, force: true });
	});

	it('keeps the HTTPS override for an active deployment', () => {
		const root = tempRoot();
		mkdirSync(join(root, 'state'), { recursive: true });
		writeFileSync(join(root, 'compose.https.yaml'), 'services: {}\n');
		writeFileSync(join(root, 'state/https-settings.json'), JSON.stringify({ enabled: true, host: '192.168.50.7', bind: '192.168.50.7', origin: 'https://192.168.50.7:25555', origins: 'https://192.168.50.7:25555' }));
		expect(makeWorldweaverUpArgs(root)).toEqual(expect.arrayContaining([join(root, 'compose.https.yaml'), '--profile', 'https']));
		rmSync(root, { recursive: true, force: true });
	});

	it('pulls, restarts, and records completion', async () => {
		const root = tempRoot();
		mkdirSync(root, { recursive: true });
		await Bun.write(join(root, 'compose.yaml'), 'name: worldweaver\n');
		const calls: string[][] = [];
		const execute = async ({ args }: { args: string[] }) => {
			calls.push(args);
			return { exitCode: 0, stdout: '', stderr: '' };
		};

		await performWorldweaverUpdate(root, execute);

		expect(calls).toHaveLength(2);
		expect(readWorldweaverUpdateStatus(root).state).toBe('complete');
		rmSync(root, { recursive: true, force: true });
	});

	it('prevents duplicate requests while an update is running', async () => {
		const root = tempRoot();
		mkdirSync(root, { recursive: true });
		await Bun.write(join(root, 'compose.yaml'), 'name: worldweaver\n');
		const execute = async () => new Promise<{ exitCode: number; stdout: string; stderr: string }>(() => undefined);

		requestWorldweaverUpdate(root, execute);
		expect(() => requestWorldweaverUpdate(root, execute)).toThrow('already in progress');
		rmSync(root, { recursive: true, force: true });
	});
});
