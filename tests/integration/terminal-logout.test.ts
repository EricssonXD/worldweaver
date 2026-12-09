// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { io } from 'socket.io-client';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-test-terminal-logout';
const PORT = 5698 + Math.floor(Math.random() * 100);
const baseUrl = `http://127.0.0.1:${PORT}`;
let server: ReturnType<typeof spawn>;
const sockets: ReturnType<typeof io>[] = [];

beforeAll(async () => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
	// NODE_ENV=test (set by bun test) would build with import.meta.env.DEV and disable the socket.
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT, env: { ...process.env, NODE_ENV: 'production' } });
	if (build.exitCode !== 0) throw new Error(`Build failed: ${build.stderr.toString()}`);
	const seed = Bun.spawnSync(['bun', 'run', 'setup:dev'], { cwd: PROJECT_ROOT, env: { ...process.env, WORLDWEAVER_ROOT: TEST_ROOT } });
	if (seed.exitCode !== 0) throw new Error(`Setup script failed: ${seed.stderr.toString()}`);
	server = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		// PTY transport (default) enables the Socket.IO terminal.
		env: { ...process.env, NODE_ENV: 'production', WORLDWEAVER_ROOT: TEST_ROOT, WORLDWEAVER_TERMINAL_TRANSPORT: 'pty', ORIGIN: baseUrl, PORT: String(PORT), HOST: '127.0.0.1' },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	for (let attempt = 0; attempt < 60; attempt++) {
		try {
			if ((await fetch(`${baseUrl}/health`)).ok) return;
		} catch {}
		await Bun.sleep(250);
	}
	throw new Error('server did not start');
}, 120000);

afterAll(() => {
	for (const socket of sockets) socket.close();
	try { server.kill('SIGTERM'); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function login(): Promise<string> {
	const res = await fetch(`${baseUrl}/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl, Accept: 'application/json' },
		body: 'username=admin&password=admin',
		redirect: 'manual'
	});
	expect(res.status).toBe(200);
	return res.headers.get('set-cookie')!.match(/session=([^;]+)/)![1];
}

async function connect(session: string) {
	const socket = io(baseUrl, { path: '/socket.io/', transports: ['websocket'], extraHeaders: { Cookie: `session=${session}`, Origin: baseUrl }, reconnection: false });
	sockets.push(socket);
	await new Promise((ok, fail) => { socket.once('connect', ok); socket.once('connect_error', fail); });
	return socket;
}

function next(socket, event: string, timeoutMs = 5000): Promise<unknown> {
	return new Promise((ok, fail) => {
		const timer = setTimeout(() => fail(new Error(`no ${event}`)), timeoutMs);
		socket.once(event, (value) => { clearTimeout(timer); ok(value); });
	});
}

function expireSession(session: string): void {
	const db = new Database(`${TEST_ROOT}/worldweaver.db`);
	db.run('UPDATE sessions SET expires_at = ? WHERE id_hash = ?', ['2000-01-01T00:00:00.000Z', createHash('sha256').update(decodeURIComponent(session)).digest('hex')]);
	db.close();
}

describe('terminal sockets after logout or expiry', () => {
	it('disconnects only the logged-out session immediately', async () => {
		const [a, b] = [await login(), await login()];
		const socketA = await connect(a);
		const socketB = await connect(b);
		socketA.emit('terminal:attach', { shardId: 'no-such-shard', cols: 80, rows: 24 });
		expect(await next(socketA, 'terminal:error')).toBe('Shard not found'); // authenticated: reached the shard lookup

		const disconnected = next(socketA, 'disconnect');
		const logout = await fetch(`${baseUrl}/logout`, { method: 'POST', headers: { Cookie: `session=${a}`, Origin: baseUrl }, redirect: 'manual' });
		expect(logout.status).toBe(303);
		expect(await disconnected).toBe('io server disconnect');
		expect(socketB.connected).toBe(true);
	});

	it('rejects terminal:attach and terminal:input once the session has expired', async () => {
		const attachSession = await login();
		const attachSocket = await connect(attachSession);
		expireSession(attachSession);
		const attachError = next(attachSocket, 'terminal:error');
		const attachDisconnect = next(attachSocket, 'disconnect');
		attachSocket.emit('terminal:attach', { shardId: 'no-such-shard', cols: 80, rows: 24 });
		expect(await attachError).toBe('Session expired');
		expect(await attachDisconnect).toBe('io server disconnect');

		const inputSession = await login();
		const inputSocket = await connect(inputSession);
		expireSession(inputSession);
		const inputDisconnect = next(inputSocket, 'disconnect');
		inputSocket.emit('terminal:input', { data: 'op attacker\n' });
		expect(await inputDisconnect).toBe('io server disconnect');
	});
});
