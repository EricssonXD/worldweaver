import { Server, type Socket } from 'socket.io';
import { createHash } from 'node:crypto';
import { request as httpRequest, type IncomingMessage, type Server as NodeHttpServer } from 'node:http';
import { createConnection } from 'node:net';
import { Duplex } from 'node:stream';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getSession } from '$lib/server/adapters/persistence/session-store';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { runProcess } from '$lib/server/adapters/runtime/process-runner';
import { getAppServices } from '$lib/server/composition';
import { WorldweaverError } from '$lib/server/core/errors';
import { initialize } from '$lib/server/startup/init';

const SOCKET_PATH = '/socket.io/';
const HISTORY_LIMIT = 256_000;
const LOG_PRELOAD_LINES = 200;
const DOCKER_ATTACH_TIMEOUT_MS = 10_000;
const DOCKER_SOCKET_PATH = process.env.DOCKER_SOCKET_PATH ?? '/var/run/docker.sock';

interface TerminalProcess {
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
	isAlive(): boolean;
	onData(callback: (data: string) => void): void;
	onExit(callback: (event: { exitCode: number; signal?: string }) => void): void;
}

interface TerminalSession {
	pty: TerminalProcess;
	clients: Set<Socket>;
	history: string;
	closed: boolean;
	containerName: string;
}

const sessions = new Map<string, TerminalSession>();
const pendingSessions = new Map<string, Promise<TerminalSession>>();
let engine: any = null;
let nodeHttpServer: NodeHttpServer | null = null;
let initializing: Promise<void> | null = null;

function hashSessionToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function sessionHashFromCookies(cookieHeader: string | null | undefined): string | null {
	const value = cookieHeader
		?.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith('session='))
		?.slice('session='.length);
	if (!value) return null;
	try {
		return hashSessionToken(decodeURIComponent(value));
	} catch {
		return null; // malformed % escape: URIError would otherwise escape the auth check
	}
}

function isSessionActive(sessionHash: string | null | undefined): boolean {
	if (!sessionHash) return false;
	const session = getSession(getDatabaseSync(resolveRoot()), sessionHash);
	return Boolean(session && new Date(session.expires_at) > new Date());
}

function isAuthenticated(request: Request): boolean {
	return isSessionActive(sessionHashFromCookies(request.headers.get('cookie')));
}

function isNodeAuthenticated(request: IncomingMessage): boolean {
	return isSessionActive(sessionHashFromCookies(request.headers.cookie));
}

/** Auth is checked at handshake only, so re-check before acting and drop sockets whose login ended. */
function assertSocketSession(socket: Socket): boolean {
	if (isSessionActive(socket.data.sessionHash as string | undefined)) return true;
	socket.emit('terminal:error', 'Session expired');
	socket.disconnect(); // not (true): closing the transport could drop the error before it is flushed
	return false;
}

/** Called on logout: close every terminal socket opened with that login session. */
export function disconnectTerminalSockets(sessionHash: string): void {
	for (const socket of io.sockets.sockets.values()) {
		if (socket.data.sessionHash === sessionHash) socket.disconnect(true);
	}
}

function getShard(shardId: string) {
	const entry = scanManifests(resolveRoot()).valid.find(({ manifest }) => manifest.id === shardId);
	if (!entry) throw new Error('Shard not found');
	return entry;
}

function validDimension(value: unknown, max: number): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

export function limitTerminalHistory(history: string): string {
	return history.slice(-HISTORY_LIMIT);
}

function appendHistory(session: TerminalSession, data: string): void {
	session.history = limitTerminalHistory(`${session.history}${data}`);
}

function removeClient(shardId: string, socket: Socket): void {
	const session = sessions.get(shardId);
	if (!session || !session.clients.delete(socket) || session.clients.size > 0) return;

	// Recreate the Docker attach on the next connection instead of retaining a
	// possibly dead stream that can accept writes but never produce output.
	session.pty.kill();
	if (sessions.get(shardId) === session) sessions.delete(shardId);
}

export function parseDockerAttachHeaders(data: Buffer): { statusCode: number; head: Buffer } | null {
	const headerEnd = data.indexOf('\r\n\r\n');
	if (headerEnd < 0) return null;
	const statusLine = data.subarray(0, headerEnd).toString().split('\r\n', 1)[0];
	const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(statusLine);
	if (!match) throw new Error('Invalid Docker attach response');
	return { statusCode: Number(match[1]), head: data.subarray(headerEnd + 4) };
}

function bridgeDockerSocket(socket: Duplex, head: Buffer): Duplex {
	const stream = new Duplex({
		read() {},
		write(chunk, encoding, callback) {
			if (!socket.write(chunk, encoding)) socket.once('drain', callback);
			else callback();
		},
		destroy(error, callback) {
			socket.destroy(error ?? undefined);
			callback(error);
		}
	});
	socket.on('data', (chunk) => stream.push(chunk));
	socket.once('end', () => {
		stream.push(null);
		stream.destroy();
	});
	socket.once('close', () => stream.destroy());
	socket.once('error', (error) => stream.destroy(error));
	if (head.length > 0) stream.push(head);
	return stream;
}

export function attachDockerContainer(containerName: string, timeoutMs = DOCKER_ATTACH_TIMEOUT_MS): Promise<Duplex> {
	return new Promise((resolve, reject) => {
		const socket = createConnection({ path: DOCKER_SOCKET_PATH });
		let buffer = Buffer.alloc(0);
		let settled = false;
		let timeout: ReturnType<typeof setTimeout>;

		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			socket.destroy();
			reject(error);
		};
		timeout = setTimeout(() => fail(new Error('Docker attach timed out')), timeoutMs);
		const onData = (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk]);
			if (buffer.length > 65_536) return fail(new Error('Docker attach response headers too large'));

			let response: ReturnType<typeof parseDockerAttachHeaders>;
			try {
				response = parseDockerAttachHeaders(buffer);
			} catch (error) {
				return fail(error instanceof Error ? error : new Error(String(error)));
			}
			if (!response) return;
			socket.off('data', onData);
			if (response.statusCode !== 101) {
				return fail(new Error(`Docker attach failed (${response.statusCode})`));
			}
			settled = true;
			clearTimeout(timeout);
			resolve(bridgeDockerSocket(socket, response.head));
		};

		socket.on('data', onData);
		socket.once('error', fail);
		socket.once('connect', () => socket.write(
			`POST /containers/${encodeURIComponent(containerName)}/attach?logs=0&stream=1&stdout=1&stderr=1&stdin=1 HTTP/1.1\r\n` +
			'Host: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n'
		));
	});
}

export function isDockerContainerRunning(containerName: string, timeoutMs = DOCKER_ATTACH_TIMEOUT_MS): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const request = httpRequest({
			socketPath: DOCKER_SOCKET_PATH,
			method: 'GET',
			path: `/containers/${encodeURIComponent(containerName)}/json`,
			agent: false
		}, (response) => {
			let body = '';
			response.setEncoding('utf8');
			response.on('data', (chunk) => { body += chunk; });
			response.on('end', () => {
				if (response.statusCode === 404) return resolve(false);
				if (response.statusCode !== 200) return reject(new Error(`Docker inspect failed (${response.statusCode})`));
				try {
					const parsed = JSON.parse(body) as { State?: { Running?: boolean } };
					resolve(parsed.State?.Running === true);
				} catch {
					reject(new Error('Invalid Docker inspect response'));
				}
			});
		});
		request.setTimeout(timeoutMs, () => request.destroy(new Error('Docker inspect timed out')));
		request.on('error', reject);
		request.end();
	});
}

function resizeDockerContainer(containerName: string, cols: number, rows: number): void {
	const request = httpRequest({
		socketPath: DOCKER_SOCKET_PATH,
		method: 'POST',
		path: `/containers/${encodeURIComponent(containerName)}/resize?w=${cols}&h=${rows}`
	}, (response) => response.resume());
	request.on('error', () => {});
	request.end();
}

async function createSession(shardId: string, containerName: string, cols: number, rows: number): Promise<TerminalSession> {
	// Docker's /attach?stream=1 returns 101 UPGRADED even on a stopped container and
	// holds the socket open forever, which freezes the UI terminal on stale logs.
	if (!(await isDockerContainerRunning(containerName))) {
		throw new Error('Container is not running');
	}

	// Docker attach has no tail option: logs=1 replays the container's entire
	// retained history on every restart. Preload a bounded tail, then attach only
	// to live output so the terminal always reaches the newest commands quickly.
	let initialHistory = '';
	try {
		const result = await runProcess({
			executable: 'docker',
			args: ['logs', '--tail', String(LOG_PRELOAD_LINES), containerName],
			timeoutMs: 10_000
		});
		initialHistory = limitTerminalHistory(`${result.stdout}${result.stderr}`);
	} catch {
		// Container may disappear between status and attach.
	}

	const stream = await attachDockerContainer(containerName);
	if (!(await isDockerContainerRunning(containerName))) {
		stream.destroy();
		throw new Error('Container is not running');
	}
	const process: TerminalProcess = {
		write: (data) => stream.write(data),
		resize: (width, height) => resizeDockerContainer(containerName, width, height),
		kill: () => stream.destroy(),
		isAlive: () => !stream.destroyed && !stream.writableEnded,
		onData: (callback) => stream.on('data', (data) => callback(data.toString())),
		onExit: (callback) => stream.once('close', () => callback({ exitCode: 0 }))
	};
	const session: TerminalSession = {
		pty: process,
		clients: new Set(),
		history: initialHistory,
		closed: false,
		containerName
	};

	process.onData((data) => {
		appendHistory(session, data);
		for (const client of session.clients) client.emit('terminal:output', data);
	});
	stream.on('error', (error) => {
		for (const client of session.clients) client.emit('terminal:error', error.message);
	});
	process.onExit(({ exitCode, signal }) => {
		session.closed = true;
		for (const client of session.clients) client.emit('terminal:exit', { exitCode, signal });
		if (sessions.get(shardId) === session) sessions.delete(shardId);
	});

	sessions.set(shardId, session);
	process.resize(cols, rows);
	return session;
}

async function getOrCreateSession(shardId: string, containerName: string, cols: number, rows: number): Promise<TerminalSession> {
	const existing = sessions.get(shardId);
	if (existing) {
		if (!existing.closed && existing.pty.isAlive()) return existing;
		existing.pty.kill();
		sessions.delete(shardId);
	}

	let pending = pendingSessions.get(shardId);
	if (!pending) {
		pending = createSession(shardId, containerName, cols, rows);
		pendingSessions.set(shardId, pending);
	}
	try {
		return await pending;
	} finally {
		if (pendingSessions.get(shardId) === pending) pendingSessions.delete(shardId);
	}
}

export async function ensureTerminalSession(shardId: string, cols = 80, rows = 24): Promise<void> {
	try { getAppServices().mutationLocks.assertAvailable(shardId); }
	catch (error) { if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') throw new WorldweaverError('SHARD_BUSY', 'Shard is busy'); throw error; }
	const entry = getShard(shardId);
	await getOrCreateSession(shardId, entry.manifest.runtime.containerName, cols, rows);
}

async function attachSocket(socket: Socket, payload: unknown): Promise<void> {
	if (!payload || typeof payload !== 'object') throw new Error('Invalid terminal payload');
	const { shardId, cols, rows } = payload as Record<string, unknown>;
	if (typeof shardId !== 'string' || !validDimension(cols, 400) || !validDimension(rows, 200)) {
		throw new Error('Invalid terminal dimensions or shard');
	}

	const entry = getShard(shardId);
	try { getAppServices().mutationLocks.assertAvailable(shardId); }
	catch (error) { if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') throw new WorldweaverError('SHARD_BUSY', 'Shard is busy'); throw error; }
	const currentShardId = socket.data.terminalShardId as string | undefined;
	if (currentShardId && currentShardId !== shardId) removeClient(currentShardId, socket);
	// Only the newest attach (or detach) for this socket may join a session; older pending ones clean up.
	const generation = socket.data.attachGeneration = ((socket.data.attachGeneration as number | undefined) ?? 0) + 1;
	socket.data.attachShardId = shardId;

	const session = await getOrCreateSession(shardId, entry.manifest.runtime.containerName, cols, rows);
	const superseded = socket.data.attachGeneration !== generation;
	if (!socket.connected || superseded) {
		// A newer attach to this same shard will reuse the session, so leave it running for that one.
		const reused = superseded && socket.connected && socket.data.attachShardId === shardId;
		if (!reused && session.clients.size === 0 && sessions.get(shardId) === session) {
			session.pty.kill();
			sessions.delete(shardId);
		}
		return;
	}
	if (!session.clients.has(socket)) {
		session.clients.add(socket);
		socket.data.terminalShardId = shardId;
		socket.emit('terminal:history', session.history);
	}
	session.pty.resize(cols, rows);
	socket.emit('terminal:attached', { shardId, cols, rows });
}

const io = new Server();

const socketOptions = {
	path: SOCKET_PATH,
	allowRequest: async (request: Request) => {
		if (!isAuthenticated(request)) throw new Error('Authentication required');
	}
};

export function initializeDevelopmentTerminalSocket(server: NodeHttpServer): void {
	if (nodeHttpServer === server) return;
	nodeHttpServer = server;
	io.attach(server, {
		path: SOCKET_PATH,
		allowRequest: (request, callback) => {
			let authenticated = false;
			try {
				// Same as hooks.server.ts: a first /socket.io/ request must see the migrated sessions table.
				initialize();
				authenticated = isNodeAuthenticated(request);
			} catch (error) {
				console.error('[terminal.socket] handshake auth failed', error); // a throw here would kill the dev server
			}
			callback(authenticated ? null : 'Authentication required', authenticated);
		}
	});
}

export async function initializeTerminalSocket(): Promise<void> {
	if (engine) return;
	if (initializing) return initializing;
	initializing = (async () => {
		try {
			const { Server: Engine } = await import('@socket.io/bun-engine');
			engine = new Engine(socketOptions);
			io.bind(engine);
		} catch (error) {
			initializing = null;
			console.error('[terminal.socket] initialization failed', error);
		}
	})();
	return initializing;
}

io.on('connection', (socket) => {
	socket.data.sessionHash = sessionHashFromCookies(socket.handshake.headers.cookie);

	socket.on('terminal:attach', (payload) => {
		if (!assertSocketSession(socket)) return;
		void attachSocket(socket, payload).catch((error) => {
			socket.emit('terminal:error', error instanceof Error ? error.message : 'Terminal attach failed');
		});
	});

	socket.on('terminal:input', (payload) => {
		if (!assertSocketSession(socket)) return;
		const shardId = socket.data.terminalShardId as string | undefined;
		const data = typeof payload === 'object' && payload !== null
			? (payload as { data?: unknown }).data
			: payload;
		const session = shardId && sessions.get(shardId);
		let allowed = true;
		if (shardId) {
			try { getAppServices().mutationLocks.assertAvailable(shardId); }
			catch (error) { allowed = !(error instanceof WorldweaverError && error.code === 'SHARD_BUSY'); }
		}
		if (allowed && session && typeof data === 'string' && data.length <= 16_384) session.pty.write(data);
	});

	socket.on('terminal:resize', (payload) => {
		const shardId = socket.data.terminalShardId as string | undefined;
		const session = shardId && sessions.get(shardId);
		if (!session || !payload || typeof payload !== 'object') return;
		try { getAppServices().mutationLocks.assertAvailable(shardId); }
		catch (error) { if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') return; }
		const { cols, rows } = payload as Record<string, unknown>;
		if (validDimension(cols, 400) && validDimension(rows, 200)) session.pty.resize(cols, rows);
	});

	socket.on('terminal:detach', () => {
		socket.data.attachGeneration = ((socket.data.attachGeneration as number | undefined) ?? 0) + 1;
		socket.data.attachShardId = undefined;
		const shardId = socket.data.terminalShardId as string | undefined;
		if (shardId) removeClient(shardId, socket);
		socket.data.terminalShardId = undefined;
	});

	socket.on('disconnect', () => {
		const shardId = socket.data.terminalShardId as string | undefined;
		if (shardId) removeClient(shardId, socket);
	});
});

process.once('sveltekit:shutdown', () => {
	for (const session of sessions.values()) session.pty.kill();
	sessions.clear();
	if (engine || nodeHttpServer) {
		io.close();
		engine?.close();
	}
});

export const terminalSocketWebsocket = {
	open(ws: any) {
		engine?.onWebSocketOpen(ws);
	},
	message(ws: any, message: any) {
		engine?.onWebSocketMessage(ws, message);
	},
	close(ws: any, code: number, message: string) {
		engine?.onWebSocketClose(ws, code, message);
	},
	maxPayloadLength: 1_000_000
};

export function sendTerminalInput(shardId: string, data: string): boolean {
	try { getAppServices().mutationLocks.assertAvailable(shardId); }
	catch (error) { if (error instanceof WorldweaverError && error.code === 'SHARD_BUSY') return false; throw error; }
	const session = sessions.get(shardId);
	if (!session || session.closed || !session.pty.isAlive()) {
		if (session && sessions.get(shardId) === session) sessions.delete(shardId);
		return false;
	}
	session.pty.write(data);
	return true;
}

export function releaseTerminalSession(shardId: string): void {
	const session = sessions.get(shardId);
	if (!session || session.clients.size > 0) return;
	session.pty.kill();
	if (sessions.get(shardId) === session) sessions.delete(shardId);
}

export async function handleTerminalSocket(
	request: Request,
	server: Bun.Server<any> | undefined
): Promise<Response> {
	await initializeTerminalSocket();
	if (!engine) return new Response('Socket.IO engine unavailable', { status: 503 });
	if (!server) return new Response('Socket.IO Bun server unavailable', { status: 503 });
	return engine.handleRequest(request, server);
}
