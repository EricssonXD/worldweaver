// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-smoke-test';

let server: ReturnType<typeof spawn>;
let baseUrl: string;

function waitForServer(url: string, maxRetries = 40): Promise<void> {
	return new Promise((resolve, reject) => {
		let attempts = 0;
		const tryFetch = () => {
			attempts++;
			fetch(url)
				.then(() => resolve())
				.catch(() => {
					if (attempts >= maxRetries) {
						reject(new Error(`Server not ready after ${maxRetries} attempts`));
					} else {
						setTimeout(tryFetch, 500);
					}
				});
		};
		tryFetch();
	});
}

beforeAll(async () => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });

	// Build production server first
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT });
	if (build.exitCode !== 0) {
		throw new Error(`Build failed: ${build.stderr.toString()}`);
	}

	// Start production server
	const port = 5199;
	baseUrl = `http://127.0.0.1:${port}`;

	server = spawn('bun', ['.svelte-kit/adapter-bun/server.js'], {
		cwd: PROJECT_ROOT,
		env: {
			...process.env,
			WORLDWEAVER_ROOT: TEST_ROOT,
			PORT: String(port),
			HOST: '127.0.0.1'
		},
		stdio: ['ignore', 'pipe', 'pipe'],
		shell: true
	});

	await waitForServer(`${baseUrl}/health`);
}, 60000);

afterAll(() => {
	try { server.kill('SIGTERM'); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('smoke tests', () => {
	it('health endpoint returns 200', async () => {
		const res = await fetch(`${baseUrl}/health`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.status).toBe('ok');
		expect(body.database).toBe('ok');
		expect(body.root).toBe(TEST_ROOT);
		expect(body.setupComplete).toBe(false);
	});

	it('setup page loads', async () => {
		const res = await fetch(`${baseUrl}/setup`);
		expect(res.status).toBe(200);
	});

	it('login page loads', async () => {
		const res = await fetch(`${baseUrl}/login`);
		expect(res.status).toBe(200);
	});

	it('dashboard redirects to login when unauthenticated', async () => {
		const res = await fetch(`${baseUrl}/`, { redirect: 'manual' });
		expect(res.status).toBe(303);
		expect(res.headers.get('location')).toBe('/login');
	});
});
