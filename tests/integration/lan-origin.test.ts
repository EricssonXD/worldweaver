// @ts-nocheck — integration test, not part of SvelteKit build
// A fresh HTTP install must accept whatever LAN address the browser used, without WORLDWEAVER_ORIGINS listing it.
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { buildAndSeed, startServer } from '../helpers/prod-server';
import { rmSync } from 'node:fs';

const ROOT = '/tmp/worldweaver-test-lan-origin';
const DEFAULT_ORIGIN = 'http://localhost:25555';
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	buildAndSeed(ROOT);
	// Same env the release compose.yaml gives a fresh install.
	server = await startServer(ROOT, { ORIGIN: DEFAULT_ORIGIN, WORLDWEAVER_ORIGINS: DEFAULT_ORIGIN, COMPOSE_PROFILES: '', WORLDWEAVER_TRUST_PROXY: '' });
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
});

function loginAs(host: string, origin?: string) {
	return fetch(`${server.baseUrl}/login`, {
		method: 'POST',
		headers: { Host: host, ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
		body: 'username=admin&password=admin',
		redirect: 'manual'
	});
}

describe('LAN HTTP origin', () => {
	it('logs in from an unlisted LAN address (same-origin)', async () => {
		for (const host of ['192.168.1.50:25555', 'myhost.lan:25555']) {
			const res = await loginAs(host, `http://${host}`);
			expect(res.status).toBe(200);
			expect(res.headers.get('set-cookie')).toMatch(/session=[^;]+/);
			expect(res.headers.get('set-cookie')).not.toMatch(/;\s*Secure/i);
		}
		const page = await fetch(`${server.baseUrl}/login`, { headers: { Host: '192.168.1.50:25555' } });
		expect(page.status).toBe(200);
	});

	it('still rejects cross-origin and Origin-less form posts', async () => {
		expect((await loginAs('192.168.1.50:25555', 'http://evil.example')).status).toBe(403);
		expect((await loginAs('192.168.1.50:25555')).status).toBe(403);
	});
});
