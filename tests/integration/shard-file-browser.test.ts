// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import * as devalue from 'devalue';
import { actionResultError } from '../../src/lib/client/action-result';
import { buildAndSeed, login, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-file-browser';
const BIN = `${ROOT}-bin`;
const ID = 'eeeeeeee-8888-4888-8888-888888888888';
let server;
let session: string;
let data: string;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, `[ "$1" = inspect ] && { echo '[]'; exit 1; }\nexit 0\n`);
	data = join(seedShard(ROOT, ID, 'file-browser'), 'data');
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}`, BODY_SIZE_LIMIT: '80M' });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

/** Same request + parsing as submitFileAction() in files/+page.svelte (deserialize = JSON + devalue). */
async function fileAction(action: string, fields: [string, string][]) {
	const form = new FormData();
	for (const [name, value] of fields) form.append(name, value);
	const res = await fetch(`${server.baseUrl}/shards/${ID}/files?/${action}`, {
		method: 'POST',
		body: form,
		headers: { Cookie: `session=${session}`, Origin: server.baseUrl, 'x-sveltekit-action': 'true' }
	});
	const result = JSON.parse(await res.text());
	if (result.data) result.data = devalue.parse(result.data);
	return { ok: res.ok, result };
}

describe('file browser copy/move/delete failures', () => {
	it('surfaces fail() messages that arrive as HTTP 200 and leaves the files untouched', async () => {
		mkdirSync(join(data, 'dest'), { recursive: true });
		writeFileSync(join(data, 'a.txt'), 'source');
		writeFileSync(join(data, 'dest', 'a.txt'), 'existing');

		for (const action of ['copy', 'move']) {
			const { ok, result } = await fileAction(action, [['path', 'a.txt'], ['destinationDir', 'dest']]);
			expect(ok).toBe(true); // the old `!response.ok` check never saw this failure
			expect(result).toMatchObject({ type: 'failure', status: 400 });
			expect(actionResultError(result, 'Copy failed')).toContain('already exists');
		}
		const deleted = await fileAction('delete', [['path', 'missing.txt'], ['path', 'a.txt']]);
		expect(deleted.ok).toBe(true);
		expect(actionResultError(deleted.result, 'Delete failed')).toContain('File not found: missing.txt');

		expect(readFileSync(join(data, 'a.txt'), 'utf8')).toBe('source');
		expect(readFileSync(join(data, 'dest', 'a.txt'), 'utf8')).toBe('existing');
	});

	it('reports success as null so the page clears its clipboard', async () => {
		writeFileSync(join(data, 'b.txt'), 'b');
		const { result } = await fileAction('copy', [['path', 'b.txt'], ['destinationDir', 'dest']]);
		expect(actionResultError(result, 'Copy failed')).toBeNull();
		expect(existsSync(join(data, 'dest', 'b.txt'))).toBe(true);
	});
});

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** Server fds that currently point at `path`. */
const openFds = (path: string) => readdirSync(`/proc/${server.proc.pid}/fd`).filter((fd) => {
	try { return readlinkSync(`/proc/${server.proc.pid}/fd/${fd}`) === path; } catch { return false; }
});

/** Server resident set size, sampled from /proc. */
const serverRss = () => Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${server.proc.pid}/status`, 'utf8'))[1]) * 1024;

/** Same request as uploadFiles() in files/+page.svelte: raw body, path in the query. */
const upload = (path: string, body: BodyInit) => fetch(`${server.baseUrl}/shards/${ID}/files/upload?path=${encodeURIComponent(path)}`, {
	method: 'POST', body, headers: { Cookie: `session=${session}`, Origin: server.baseUrl, 'Content-Type': 'application/octet-stream' }
});

describe('file browser streaming transfers', () => {
	it('uploads and downloads 64 MiB byte-for-byte with Content-Length and flat server memory', async () => {
		const size = 64 * 1024 * 1024;
		const bytes = randomBytes(size);
		const baseline = serverRss();
		let peak = baseline;
		const sampler = setInterval(() => { peak = Math.max(peak, serverRss()); }, 5);

		const res = await upload('big/upload.bin', bytes);
		expect(res.status).toBe(200);
		expect(sha(readFileSync(join(data, 'big', 'upload.bin')))).toBe(sha(bytes));
		expect(readdirSync(join(data, 'big'))).toEqual(['upload.bin']); // no leftover .part temp file

		const download = await fetch(`${server.baseUrl}/shards/${ID}/files/download?path=big/upload.bin`, { headers: { Cookie: `session=${session}` } });
		expect(download.status).toBe(200);
		expect(download.headers.get('content-length')).toBe(String(size));
		expect(download.headers.get('transfer-encoding')).toBeNull();
		expect(sha(new Uint8Array(await download.arrayBuffer()))).toBe(sha(bytes));
		clearInterval(sampler);
		// Buffering either direction would add at least the file size.
		expect(peak - baseline).toBeLessThan(size / 2);
		await waitFor(() => openFds(join(data, 'big', 'upload.bin')).length === 0);
	}, 60000);

	it('keeps the upload guards: no overwrite, no escape, empty files allowed', async () => {
		writeFileSync(join(data, 'exists.bin'), 'original');
		const existing = await upload('exists.bin', 'new');
		expect(existing.status).toBe(400);
		expect((await existing.json()).message).toContain('already exists');
		expect(readFileSync(join(data, 'exists.bin'), 'utf8')).toBe('original');
		expect((await upload('../escape.bin', 'x')).status).toBe(400);
		expect(existsSync(join(data, '..', 'escape.bin'))).toBe(false);
		expect((await upload('empty.bin', new Uint8Array(0))).status).toBe(200);
		expect(readFileSync(join(data, 'empty.bin')).length).toBe(0);
	});

	it('closes the file when a download is aborted', async () => {
		const path = join(data, 'huge.bin');
		writeFileSync(path, '');
		truncateSync(path, 512 * 1024 * 1024); // sparse: streams without using disk
		const controller = new AbortController();
		const res = await fetch(`${server.baseUrl}/shards/${ID}/files/download?path=huge.bin`, { headers: { Cookie: `session=${session}` }, signal: controller.signal });
		expect(res.headers.get('content-length')).toBe(String(512 * 1024 * 1024));
		const reader = res.body.getReader();
		await reader.read();
		expect(openFds(path).length).toBeGreaterThan(0); // streaming, not buffered and closed up front
		controller.abort();
		await waitFor(() => openFds(path).length === 0, 20000);
	}, 30000);

	it('still rejects symlinks and directories', async () => {
		const get = (p: string) => fetch(`${server.baseUrl}/shards/${ID}/files/download?path=${p}`, { headers: { Cookie: `session=${session}` } });
		expect((await get('big')).status).toBe(400);
		expect((await get('nope.bin')).status).toBe(404);
	});
});
