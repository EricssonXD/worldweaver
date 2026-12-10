import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dockerSocketGid } from '../../../src/lib/server/adapters/runtime/https-settings';
import {
	makeWorldweaverPullArgs,
	makeWorldweaverUpArgs,
	makeWorldweaverUpdateHelperArgs,
	markWorldweaverUpdateReady,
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

	it('pulls in-process, then hands the recreate to a detached helper container', async () => {
		const root = tempRoot();
		mkdirSync(root, { recursive: true });
		await Bun.write(join(root, 'compose.yaml'), 'name: worldweaver\n');
		const calls: string[][] = [];
		const execute = async ({ args }: { args: string[] }) => {
			calls.push(args);
			return { exitCode: 0, stdout: args[0] === 'inspect' ? 'ghcr.io/ericssonxd/worldweaver:latest\n' : '', stderr: '' };
		};

		await performWorldweaverUpdate(root, execute);

		expect(calls.map((args) => args[0])).toEqual(['compose', 'inspect', 'run']);
		expect(calls[0].slice(-2)).toEqual(['pull', 'worldweaver']);
		expect(calls.flat()).not.toContain('up');
		// The helper writes the final status; until then the update is restarting.
		expect(readWorldweaverUpdateStatus(root).state).toBe('restarting');
		rmSync(root, { recursive: true, force: true });
	});

	it('builds detached helper args with the host Docker group and a unique name', () => {
		const root = tempRoot();
		const previous = process.env.DOCKER_GID;
		process.env.DOCKER_GID = '966';
		try {
			const args = makeWorldweaverUpdateHelperArgs(root, 'worldweaver:test');
			const again = makeWorldweaverUpdateHelperArgs(root, 'worldweaver:test');
			expect(args.slice(0, 3)).toEqual(['run', '--detach', '--rm']);
			expect(args[args.indexOf('--name') + 1]).toMatch(/^worldweaver-update-[0-9a-f]{8}$/);
			expect(args[args.indexOf('--name') + 1]).not.toBe(again[again.indexOf('--name') + 1]);
			expect(args[args.indexOf('--group-add') + 1]).toBe('966');
			// `--env NAME` hands the helper the caller's value, so compose keeps a raised upload limit.
			expect(args.join(' ')).toContain('--env BODY_SIZE_LIMIT --env WORLDWEAVER_TRUST_PROXY');
			expect(args).toContain(`${root}:${root}`);
			expect(args).toContain('worldweaver:test');
			const script = args.at(-1)!;
			expect(script).toContain("'up' '-d' '--no-deps' 'worldweaver'");
			// Stale `created` copies are cleared before the first try and before the retry.
			expect(script.match(/status=created \| xargs -r docker rm -f/g)).toHaveLength(2);
			expect(script).toContain(join(root, 'state/worldweaver-update.json'));
			expect(script).toContain('"state":"complete"');
		} finally {
			if (previous === undefined) delete process.env.DOCKER_GID;
			else process.env.DOCKER_GID = previous;
		}
	});

	it('falls back to the Docker socket group when DOCKER_GID is not in the environment', () => {
		const previous = process.env.DOCKER_GID;
		delete process.env.DOCKER_GID;
		try {
			const gid = dockerSocketGid();
			expect(gid).toMatch(/^\d+$/);
			const args = makeWorldweaverUpdateHelperArgs(tempRoot(), 'worldweaver:test');
			expect(args[args.indexOf('--group-add') + 1]).toBe(gid);
		} finally {
			if (previous !== undefined) process.env.DOCKER_GID = previous;
		}
	});

	it('records a failed helper launch without locking future updates', async () => {
		const root = tempRoot();
		mkdirSync(root, { recursive: true });
		await Bun.write(join(root, 'compose.yaml'), 'name: worldweaver\n');
		const execute = async ({ args }: { args: string[] }) =>
			args[0] === 'run' ? { exitCode: 1, stdout: '', stderr: 'name conflict' } : { exitCode: 0, stdout: 'worldweaver:test', stderr: '' };

		await expect(performWorldweaverUpdate(root, execute)).rejects.toThrow('name conflict');
		expect(readWorldweaverUpdateStatus(root).state).toBe('failed');
		expect(requestWorldweaverUpdate(root, () => new Promise(() => undefined)).state).toBe('updating');
		rmSync(root, { recursive: true, force: true });
	});

	it('recovers a stale updating or restarting status on startup', async () => {
		const root = tempRoot();
		mkdirSync(join(root, 'state'), { recursive: true });
		const status = join(root, 'state/worldweaver-update.json');

		await Bun.write(status, JSON.stringify({ state: 'updating', message: 'Downloading…' }));
		markWorldweaverUpdateReady(root);
		expect(readWorldweaverUpdateStatus(root).state).toBe('failed');

		await Bun.write(status, JSON.stringify({ state: 'restarting', message: 'Restarting…' }));
		markWorldweaverUpdateReady(root);
		expect(readWorldweaverUpdateStatus(root).state).toBe('complete');

		await Bun.write(join(root, 'compose.yaml'), 'name: worldweaver\n');
		expect(requestWorldweaverUpdate(root, () => new Promise(() => undefined)).state).toBe('updating');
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
