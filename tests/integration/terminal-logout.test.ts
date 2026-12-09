// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { buildAndSeed, startServer } from '../helpers/prod-server';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { io } from 'socket.io-client';

const TEST_ROOT = '/tmp/worldweaver-test-terminal-logout';
let baseUrl: string;
let server: Awaited<ReturnType<typeof startServer>>;
const sockets: ReturnType<typeof io>[] = [];

beforeAll(async () => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
	buildAndSeed(TEST_ROOT);
	// PTY transport (default) enables the Socket.IO terminal.
	server = await startServer(TEST_ROOT, { WORLDWEAVER_TERMINAL_TRANSPORT: 'pty' });
	baseUrl = server.baseUrl;
}, 120000);

afterAll(async () => {
	for (const socket of sockets) socket.close();
	await server?.stop();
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
