// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const ROOT = '/tmp/worldweaver-test-proxy-trust';
const DIRECT_PORT = 5498 + Math.floor(Math.random() * 100);
const PROXIED_PORT = DIRECT_PORT + 100;
// ORIGIN fixes event.url, so a non-loopback name keeps the capability HTTPS guard active.
const DIRECT_ORIGIN = `http://ww-direct.test:${DIRECT_PORT}`;
const PROXIED_ORIGIN = `https://ww-proxied.test:${PROXIED_PORT}`;
const servers: ReturnType<typeof spawn>[] = [];

async function startServer(port: number, root: string, env: Record<string, string>): Promise<string> {
	mkdirSync(root, { recursive: true });
	const server = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, NODE_ENV: 'production', WORLDWEAVER_ROOT: root, PORT: String(port), HOST: '127.0.0.1', COMPOSE_PROFILES: '', WORLDWEAVER_TRUST_PROXY: '', ...env },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	servers.push(server);
	const base = `http://127.0.0.1:${port}`;
	for (let attempt = 0; attempt < 60; attempt++) {
		try {
			if ((await fetch(`${base}/health`)).ok) return base;
		} catch {}
		await Bun.sleep(250);
	}
	throw new Error(`server on ${port} did not start`);
}

let direct: string;
let proxied: string;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT });
	if (build.exitCode !== 0) throw new Error(`Build failed: ${build.stderr.toString()}`);
	direct = await startServer(DIRECT_PORT, `${ROOT}/direct`, { ORIGIN: DIRECT_ORIGIN });
	proxied = await startServer(PROXIED_PORT, `${ROOT}/proxied`, { ORIGIN: PROXIED_ORIGIN, COMPOSE_PROFILES: 'https' });
}, 120000);

afterAll(() => {
	for (const server of servers) try { server.kill('SIGTERM'); } catch {}
	rmSync(ROOT, { recursive: true, force: true });
});

describe('X-Forwarded-* trust', () => {
	it('direct HTTP mode ignores a forged X-Forwarded-Host in the origin check', async () => {
		const forged = await fetch(`${direct}/login`, { headers: { 'X-Forwarded-Host': new URL(DIRECT_ORIGIN).host } });
		expect(forged.status).toBe(403);
		const real = await fetch(`${direct}/login`, { headers: { Origin: DIRECT_ORIGIN } });
		expect(real.status).toBe(200);
	});

	it('direct HTTP mode ignores a forged X-Forwarded-Proto for capability requests', async () => {
		const res = await fetch(`${direct}/imports/some-session/status`, {
			headers: { Origin: DIRECT_ORIGIN, Authorization: 'Bearer forged', 'X-Forwarded-Proto': 'https' }
		});
		expect(res.status).toBe(400);
		expect((await res.json()).message).toBe('Capability requests require HTTPS');
	});

	it('the https Compose profile still honours the nginx forwarded headers', async () => {
		const host = new URL(PROXIED_ORIGIN).host;
		const page = await fetch(`${proxied}/login`, { headers: { 'X-Forwarded-Host': host, 'X-Forwarded-Proto': 'https' } });
		expect(page.status).toBe(200);
		const capability = await fetch(`${proxied}/imports/some-session/status`, {
			headers: { 'X-Forwarded-Host': host, 'X-Forwarded-Proto': 'https', Authorization: 'Bearer forged' }
		});
		// Passed the HTTPS guard; rejected only because the token is fake.
		expect(capability.status).toBe(401);
	});
});
