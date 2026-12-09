import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dir, '../../scripts/worldweaver-import.ts');
const ROOT = `/tmp/worldweaver-test-import-cli-${process.pid}`;
const SOURCE = join(ROOT, 'server');
const CWD = join(ROOT, 'cwd');
const FAKE_BIN = join(ROOT, 'bin');

let server: ReturnType<typeof Bun.serve>;
let requests: string[] = [];

beforeAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(join(SOURCE, 'world'), { recursive: true });
	writeFileSync(join(SOURCE, 'world', 'level.dat'), 'world');
	mkdirSync(FAKE_BIN, { recursive: true });
	writeFileSync(join(FAKE_BIN, 'tar'), '#!/bin/sh\nprintf partial\nexit 2\n');
	chmodSync(join(FAKE_BIN, 'tar'), 0o755);
	server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			requests.push(`${request.method} ${path}`);
			if (path.endsWith('/status')) return Response.json({ session: { receivedOffset: 0 } });
			if (path.endsWith('/upload')) {
				const length = (await request.arrayBuffer()).byteLength;
				return Response.json({ offset: Number(request.headers.get('Upload-Offset')) + length });
			}
			return Response.json({ state: 'finalized' });
		}
	});
});

beforeEach(() => {
	requests = [];
	rmSync(CWD, { recursive: true, force: true });
	mkdirSync(CWD, { recursive: true });
});

afterAll(() => {
	server.stop(true);
	rmSync(ROOT, { recursive: true, force: true });
});

async function runCli(extraArgs: string[], env: Record<string, string> = {}): Promise<number> {
	const child = Bun.spawn(['bun', SCRIPT, '--server', `http://localhost:${server.port}`, '--session', 'session-1', '--source', SOURCE, '--source-stopped', ...extraArgs], {
		cwd: CWD,
		env: { ...process.env, ...env },
		stdin: new Blob(['capability-token']),
		stdout: 'ignore',
		stderr: 'ignore'
	});
	return child.exited;
}

describe('worldweaver-import CLI archive safety', () => {
	it('never touches an existing file at the old default archive path', async () => {
		const existing = join(CWD, 'worldweaver-import.tar.zst');
		writeFileSync(existing, 'precious backup');
		expect(await runCli([])).toBe(0);
		expect(requests).toContain('PATCH /imports/session-1/upload');
		expect(readFileSync(existing, 'utf8')).toBe('precious backup');
		expect(readdirSync(CWD)).toEqual(['worldweaver-import.tar.zst']);
	});

	it('refuses to overwrite an existing --archive path', async () => {
		const existing = join(CWD, 'mine.tar.zst');
		writeFileSync(existing, 'precious backup');
		expect(await runCli(['--archive', existing])).not.toBe(0);
		expect(readFileSync(existing, 'utf8')).toBe('precious backup');
		expect(requests.some((request) => request.startsWith('PATCH'))).toBe(false);
	});

	it('aborts before upload when tar fails', async () => {
		const archive = join(CWD, 'out.tar.zst');
		expect(await runCli(['--archive', archive], { PATH: `${FAKE_BIN}:${process.env.PATH ?? ''}` })).not.toBe(0);
		expect(requests.some((request) => request.startsWith('PATCH'))).toBe(false);
		expect(existsSync(archive)).toBe(false);
	});
});
