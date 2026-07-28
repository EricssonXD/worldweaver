// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-smoke-test';
const PORT = 5198 + Math.floor(Math.random() * 100); // avoid port collisions

let server: ReturnType<typeof spawn>;
let baseUrl: string;

function waitForServer(url: string, maxRetries = 40): Promise<void> {
	return new Promise((resolve, reject) => {
		let attempts = 0;
		const tryFetch = () => {
			attempts++;
			fetch(url)
				.then((r) => {
					if (r.status === 200) resolve();
					else setTimeout(tryFetch, 500);
				})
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

	// Seed database with a dev owner (same as bun run setup:dev)
	const seed = Bun.spawnSync(['bun', 'run', 'setup:dev'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, WORLDWEAVER_ROOT: TEST_ROOT }
	});
	if (seed.exitCode !== 0) {
		throw new Error(`Setup script failed: ${seed.stderr.toString()}`);
	}

	// Verify the setup script actually created an owner
	const verify = Bun.spawnSync(['bun', '-e', `
		const { Database } = require('bun:sqlite');
		const db = new Database('${TEST_ROOT}/worldweaver.db');
		const row = db.query('SELECT COUNT(*) as c FROM owner').get();
		console.log(JSON.stringify(row));
		db.close();
	`]);
	console.log('Seed verify:', verify.stdout.toString().trim());

	// Set base URL before starting server (needed for ORIGIN env var)
	baseUrl = `http://127.0.0.1:${PORT}`;

	// Start production server
	server = spawn('bun', ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: {
			...process.env,
			WORLDWEAVER_ROOT: TEST_ROOT,
			ORIGIN: baseUrl,
			PORT: String(PORT),
			HOST: '127.0.0.1'
		},
		stdio: ['ignore', 'pipe', 'pipe'],
		shell: true
	});

	// Log server stderr for debugging
	const chunks = [];
	server.stderr.on('data', (d) => chunks.push(d.toString()));
	server.stderr.on('end', () => {
		if (chunks.length) console.log('Server stderr:', chunks.join(''));
	});

	await waitForServer(`${baseUrl}/health`);
}, 60000);

afterAll(() => {
	try { server.kill('SIGTERM'); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('smoke tests', () => {
	it('health endpoint returns 200 with setup complete', async () => {
		const res = await fetch(`${baseUrl}/health`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.status).toBe('ok');
		expect(body.database).toBe('ok');
		expect(body.root).toBe(TEST_ROOT);
		expect(body.setupComplete).toBe(true);
	});

	it('setup page blocked when owner exists', async () => {
		const res = await fetch(`${baseUrl}/setup`);
		expect(res.status).toBe(403);
	});

	it('login page loads', async () => {
		const res = await fetch(`${baseUrl}/login`);
		expect(res.status).toBe(200);
	});

	function loginPost(body: string): Promise<Response> {
		return fetch(`${baseUrl}/login`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Origin: baseUrl,
				Accept: 'application/json'
			},
			body,
			redirect: 'manual'
		});
	}

	it('login succeeds with correct credentials', async () => {
		const res = await loginPost('username=admin&password=admin');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('success');
		const cookie = res.headers.get('set-cookie');
		expect(cookie).toContain('session=');
	});

	it('login fails with wrong password', async () => {
		const res = await loginPost('username=admin&password=WRONG');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('failure');
		expect(body.status).toBe(401);
	});

	it('login fails with non-existent user', async () => {
		const res = await loginPost('username=nobody&password=admin');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('failure');
		expect(body.status).toBe(401);
	});

	it('dashboard redirects to login when unauthenticated', async () => {
		const res = await fetch(`${baseUrl}/`, { redirect: 'manual' });
		expect(res.status).toBe(303);
		expect(res.headers.get('location')).toBe('/login');
	});
});
