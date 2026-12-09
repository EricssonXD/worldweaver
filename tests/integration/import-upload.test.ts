// @ts-nocheck — production HTTP integration test
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAndSeed, login, openDb, startServer } from '../helpers/prod-server';
import { uploadImportArchive } from '../../src/lib/client/import-upload';

const ROOT = `/tmp/worldweaver-test-import-upload-${process.pid}`;
const PORT = 5800 + Math.floor(Math.random() * 1000);
// ORIGIN is a non-localhost plain-HTTP address, like the default LAN install where Bearer capabilities are refused.
const LAN = `http://worldweaver.lan:${PORT}`;
let server;
let session;
let archive: Uint8Array;
let uploadedId: string;

/** Send the browser uploader's requests from the LAN origin with its session cookie. */
function lanFetch(baseUrl: string, sent: Headers[]): typeof fetch {
	const realFetch = globalThis.fetch;
	return (async (input, init = {}) => {
		const headers = new Headers(init.headers);
		sent.push(new Headers(headers));
		headers.set('Origin', LAN);
		headers.set('Cookie', `session=${session}`);
		headers.set('Accept', 'application/json');
		return realFetch(new URL(String(input), baseUrl), { ...init, headers });
	}) as typeof fetch;
}

function detail(baseUrl: string, id: string) {
	return fetch(`${baseUrl}/imports/${id}`, { headers: { Cookie: `session=${session}`, Accept: 'application/json' } }).then((response) => response.json()).then((body) => body.session);
}

async function waitForState(baseUrl: string, id: string, state: string) {
	let current;
	for (let attempt = 0; attempt < 100; attempt++) {
		current = await detail(baseUrl, id);
		if (current.state === state) return current;
		await Bun.sleep(150);
	}
	throw new Error(`import stayed in ${current?.state}, expected ${state}`);
}

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(join(ROOT, 'src', 'world'), { recursive: true });
	writeFileSync(join(ROOT, 'src', 'world', 'level.dat'), 'level');
	writeFileSync(join(ROOT, 'src', 'server.properties'), 'motd=lan');
	writeFileSync(join(ROOT, 'src', 'server.jar'), 'jar');
	execFileSync('zip', ['-qr', join(ROOT, 'world.zip'), 'world', 'server.properties', 'server.jar'], { cwd: join(ROOT, 'src') });
	archive = readFileSync(join(ROOT, 'world.zip'));
	buildAndSeed(ROOT);
	server = await startServer(ROOT, { PORT: String(PORT), ORIGIN: LAN, WORLDWEAVER_ORIGINS: `http://127.0.0.1:${PORT},${LAN}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(() => {
	server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
});

describe('browser import upload over plain-HTTP LAN', () => {
	it('uploads and finalizes with the session cookie when crypto.subtle is unavailable', async () => {
		const originalFetch = globalThis.fetch;
		const sent: Headers[] = [];
		Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
		let result;
		try {
			globalThis.fetch = lanFetch(server.baseUrl, sent);
			result = await uploadImportArchive(new File([archive], 'world.zip'), { chunkSize: Math.ceil(archive.length / 3) });
		} finally {
			globalThis.fetch = originalFetch;
			delete globalThis.crypto.subtle;
		}
		expect(sent.length).toBeGreaterThanOrEqual(5);
		expect(sent.some((headers) => headers.has('authorization') || headers.has('upload-checksum'))).toBe(false);
		expect(result.state).toBe('verifying');
		const ready = await waitForState(server.baseUrl, result.id, 'ready_to_create');
		expect(ready.receivedOffset).toBe(archive.length);
		uploadedId = result.id;
	}, 30000);

	it('cancels a reviewed import waiting in creating_target and releases its disk reservation', async () => {
		const headers = { Cookie: `session=${session}`, Origin: server.baseUrl, 'content-type': 'application/json', Accept: 'application/json' };
		const post = (body) => fetch(`${server.baseUrl}/imports/${uploadedId}`, { method: 'POST', headers, body: JSON.stringify(body) });
		const reviewed = await post({ action: 'review', reviewedTarget: { displayName: 'LAN world', slug: 'lan-world', driver: 'minecraft.custom', customServer: 'server.jar', javaVersion: '21' } });
		expect(reviewed.status).toBe(200);
		expect((await reviewed.json()).session.state).toBe('creating_target');
		const cancelled = await post({ action: 'cancel' });
		expect(cancelled.status).toBe(200);
		expect((await cancelled.json()).session.state).toBe('cancelled');
		const db = openDb(ROOT);
		try {
			expect(db.query("SELECT COUNT(*) AS count FROM import_reservations WHERE session_id = ? AND state = 'active'").get(uploadedId).count).toBe(0);
		} finally { db.close(); }
	});

	it('still refuses Bearer capabilities over plain HTTP on a LAN host', async () => {
		const response = await fetch(`${server.baseUrl}/imports/some-id/status`, { headers: { Origin: LAN, Authorization: 'Bearer token' } });
		expect(response.status).toBe(400);
		expect((await response.json()).code).toBe('IMPORT_CAPABILITY_INVALID');
	});
});
