// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { buildProduction, freePort, startServer as startProdServer } from '../helpers/prod-server';
import { mkdirSync, rmSync } from 'node:fs';

const ROOT = '/tmp/worldweaver-test-proxy-trust';
const DIRECT_PORT = await freePort();
const PROXIED_PORT = await freePort();
// ORIGIN fixes event.url, so a non-loopback name keeps the capability HTTPS guard active.
const DIRECT_ORIGIN = `http://ww-direct.test:${DIRECT_PORT}`;
const PROXIED_ORIGIN = `https://ww-proxied.test:${PROXIED_PORT}`;
const servers: Awaited<ReturnType<typeof startProdServer>>[] = [];

async function startServer(port: number, root: string, env: Record<string, string>): Promise<string> {
	mkdirSync(root, { recursive: true });
	const server = await startProdServer(root, { PORT: String(port), COMPOSE_PROFILES: '', WORLDWEAVER_TRUST_PROXY: '', ...env });
	servers.push(server);
	return server.baseUrl;
}

let direct: string;
let proxied: string;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	buildProduction();
	direct = await startServer(DIRECT_PORT, `${ROOT}/direct`, { ORIGIN: DIRECT_ORIGIN });
	proxied = await startServer(PROXIED_PORT, `${ROOT}/proxied`, { ORIGIN: PROXIED_ORIGIN, COMPOSE_PROFILES: 'https' });
}, 120000);

afterAll(async () => {
	await Promise.all(servers.map((server) => server.stop()));
	rmSync(ROOT, { recursive: true, force: true });
});

describe('X-Forwarded-* trust', () => {
	it('direct HTTP mode ignores a forged X-Forwarded-Host in the origin check', async () => {
		// Same-origin is allowed by Host; a forged X-Forwarded-Host must not make evil.test count as same-origin.
		const forged = await fetch(`${direct}/login`, { headers: { Origin: 'http://evil.test', 'X-Forwarded-Host': 'evil.test' } });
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
