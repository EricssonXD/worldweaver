// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { io } from 'socket.io-client';
import { Database } from 'bun:sqlite';
import { PROJECT_ROOT, buildAndSeed, freePort, stopProcess, login, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-terminal-attach';
const FRESH_ROOT = `${ROOT}-fresh`;
const BIN = `${ROOT}-bin`;
const DOCKER_SOCK = `${ROOT}-docker.sock`;
const A = 'aaaaaaaa-9999-4999-8999-999999999991';
const B = 'bbbbbbbb-9999-4999-8999-999999999992';
const env = { WORLDWEAVER_TERMINAL_TRANSPORT: 'pty', DOCKER_SOCKET_PATH: DOCKER_SOCK, PATH: `${BIN}:${process.env.PATH}` };
let server;
let fresh;
let docker;
const sockets = [];
/** Fake Docker attach streams by container name. ww-A answers the attach slowly. */
const attaches = new Map<string, { closed: boolean; received: string }>();
/** Containers currently reported as stopped by the fake Docker inspect endpoint. */
const stoppedContainers = new Set<string>();
/** Request lines of Docker resize calls, e.g. `/containers/ww-x/resize?w=80&h=24`. */
const resizes: string[] = [];

beforeAll(async () => {
	for (const path of [ROOT, FRESH_ROOT, BIN, DOCKER_SOCK]) rmSync(path, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, 'exit 0\n'); // `docker logs` preload: empty
	seedShard(ROOT, A, 'attach-a');
	seedShard(ROOT, B, 'attach-b');
	docker = createServer((client) => {
		let head = '';
		let record;
		client.on('error', () => {});
		client.on('data', (chunk) => {
			if (record) return void (record.received += chunk.toString());
			head += chunk.toString();
			if (!head.includes('\r\n\r\n')) return;
			const [, container, kind] = /\/containers\/([^/]+)\/(attach|resize|json)/.exec(head);
			if (kind === 'json') {
				const body = JSON.stringify({ State: { Running: !stoppedContainers.has(container) } });
				return void client.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
			}
			if (kind === 'resize') resizes.push(head.split(' ')[1]);
			if (kind === 'resize') return void client.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
			record = { closed: false, received: '' };
			attaches.set(container, record);
			client.on('close', () => (record.closed = true));
			setTimeout(() => client.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\n\r\n'), container === `ww-${A}` ? 500 : 0);
		});
	});
	await new Promise((ok) => docker.listen(DOCKER_SOCK, ok));
	server = await startServer(ROOT, env);
}, 120000);

afterAll(async () => {
	for (const socket of sockets) socket.close();
	await server?.stop();
	if (fresh) await stopProcess(fresh);
	docker?.close();
	for (const path of [ROOT, FRESH_ROOT, BIN, DOCKER_SOCK]) rmSync(path, { recursive: true, force: true });
});

async function connect(session: string) {
	const socket = io(server.baseUrl, { path: '/socket.io/', transports: ['websocket'], extraHeaders: { Cookie: `session=${session}`, Origin: server.baseUrl }, reconnection: false });
	sockets.push(socket);
	await new Promise((ok, fail) => { socket.once('connect', ok); socket.once('connect_error', fail); });
	return socket;
}

const handshake = (baseUrl: string, cookie: string) => fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, { headers: { Cookie: cookie } });

describe('terminal socket', () => {
	it('keeps only the newest of two back-to-back attaches and releases the other', async () => {
		const socket = await connect(await login(server.baseUrl));
		const attached = [];
		socket.on('terminal:attached', ({ shardId }) => attached.push(shardId));
		socket.emit('terminal:attach', { shardId: A, cols: 80, rows: 24 });
		socket.emit('terminal:attach', { shardId: B, cols: 80, rows: 24 });

		await waitFor(() => attaches.get(`ww-${A}`)?.closed, 5000); // the superseded attach is torn down
		await Bun.sleep(200);
		expect(attached).toEqual([B]);
		expect(attaches.get(`ww-${B}`).closed).toBe(false);

		socket.emit('terminal:input', { data: 'list\n' });
		await waitFor(() => attaches.get(`ww-${B}`).received.includes('list'));
		socket.close();
		await waitFor(() => attaches.get(`ww-${B}`).closed); // no client left behind in either session
	});

	it('keeps the session when a superseded attach targets the same shard', async () => {
		const socket = await connect(await login(server.baseUrl));
		const attached = [];
		socket.on('terminal:attached', ({ shardId }) => attached.push(shardId));
		socket.emit('terminal:attach', { shardId: A, cols: 80, rows: 24 });
		socket.emit('terminal:attach', { shardId: A, cols: 100, rows: 30 });
		await waitFor(() => attached.length > 0, 5000);
		await Bun.sleep(200);
		expect(attached).toEqual([A]);
		socket.emit('terminal:input', { data: 'say hi\n' });
		await waitFor(() => attaches.get(`ww-${A}`).received.includes('say hi'));
		expect(attaches.get(`ww-${A}`).closed).toBe(false);
		socket.close();
	});

	it('refuses to attach to a stopped container instead of hanging on Docker 101', async () => {
		stoppedContainers.add(`ww-${B}`);
		const socket = await connect(await login(server.baseUrl));
		const errors: string[] = [];
		const attached: string[] = [];
		socket.on('terminal:error', (msg) => errors.push(msg));
		socket.on('terminal:attached', ({ shardId }) => attached.push(shardId));
		try {
			socket.emit('terminal:attach', { shardId: B, cols: 80, rows: 24 });
			await waitFor(() => errors.length > 0, 5000);
			expect(errors).toEqual(['Container is not running']);
			expect(attached).toEqual([]);
		} finally {
			stoppedContainers.delete(`ww-${B}`);
			socket.close();
		}
	});

	it('ignores terminal:resize while an import holds the shard mutation lock', async () => {
		const socket = await connect(await login(server.baseUrl));
		const attached = [];
		socket.on('terminal:attached', ({ shardId }) => attached.push(shardId));
		socket.emit('terminal:attach', { shardId: B, cols: 80, rows: 24 });
		await waitFor(() => attached.length > 0, 5000);

		const db = new Database(`${ROOT}/worldweaver.db`);
		db.run(`INSERT INTO mutation_leases (target_shard_id, session_id, owner_id, acquired_at, expires_at) VALUES (?, 'import-session', 1, ?, NULL)`, [B, new Date().toISOString()]);
		try {
			socket.emit('terminal:resize', { cols: 123, rows: 45 });
			await Bun.sleep(500);
			expect(resizes.some((line) => line.includes('w=123'))).toBe(false);
		} finally {
			db.run('DELETE FROM mutation_leases WHERE target_shard_id = ?', [B]);
			db.close();
		}

		// Same resize goes through once the lock is released (the check above is not vacuous).
		socket.emit('terminal:resize', { cols: 124, rows: 45 });
		await waitFor(() => resizes.some((line) => line.includes(`ww-${B}/resize?w=124&h=45`)), 5000);
		socket.close();
	});

	it('checks auth against a migrated database when /socket.io/ is the first request', async () => {
		mkdirSync(FRESH_ROOT, { recursive: true });
		const { hostname } = new URL(server.baseUrl);
		const port = await freePort();
		const baseUrl = `http://${hostname}:${port}`;
		fresh = spawn(process.execPath, ['./build/index.js'], {
			cwd: PROJECT_ROOT,
			env: { ...process.env, ...env, NODE_ENV: 'production', WORLDWEAVER_ROOT: FRESH_ROOT, ORIGIN: baseUrl, PORT: String(port), HOST: hostname },
			stdio: ['ignore', 'pipe', 'pipe']
		});
		// Wait for the listener without an HTTP probe: any other request would run initialize() first.
		await new Promise((ok, fail) => {
			const timer = setTimeout(() => fail(new Error('fresh server did not start')), 20000);
			fresh.stdout.on('data', (d) => d.toString().includes('Listening') && (clearTimeout(timer), ok()));
		});
		const res = await handshake(baseUrl, 'session=not-a-session');
		expect(res.status).toBe(403);
		expect((await res.json()).message).toEqual({}); // the plain auth Error, not { code: 'SQLITE_ERROR' } (no such table)
		const db = new Database(`${FRESH_ROOT}/worldweaver.db`, { readonly: true });
		expect(db.query("SELECT name FROM sqlite_master WHERE name = 'sessions'").get()).toBeTruthy();
		db.close();
	}, 30000);
});
