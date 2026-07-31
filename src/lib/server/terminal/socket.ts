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

const SOCKET_PATH = '/socket.io/';
const HISTORY_LIMIT = 256_000;
const LOG_PRELOAD_LINES = 500;

const ORPHAN_TIMEOUT_MS = 30_000;
const DOCKER_SOCKET_PATH = process.env.DOCKER_SOCKET_PATH ?? '/var/run/docker.sock';
const STATUS_POLL_MS = 3_000;

interface TerminalProcess {
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
	onData(callback: (data: string) => void): void;
	onExit(callback: (event: { exitCode: number; signal?: string }) => void): void;
}

interface TerminalSession {
	pty: TerminalProcess;
	clients: Set<Socket>;
	history: string;
	orphanTimer?: ReturnType<typeof setTimeout>;
	statusTimer?: ReturnType<typeof setInterval>;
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

function getCookie(request: Request, name: string): string | null {
	const value = request.headers.get('cookie')
		?.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${name}=`))
		?.slice(name.length + 1);
	return value ? decodeURIComponent(value) : null;
}

function isAuthenticated(request: Request): boolean {
	const token = getCookie(request, 'session');
	if (!token) return false;

	const session = getSession(getDatabaseSync(resolveRoot()), hashSessionToken(token));
	return Boolean(session && new Date(session.expires_at) > new Date());
}

function isNodeAuthenticated(request: IncomingMessage): boolean {
	const token = request.headers.cookie
		?.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith('session='))
		?.slice('session='.length);
	if (!token) return false;

	const session = getSession(getDatabaseSync(resolveRoot()), hashSessionToken(decodeURIComponent(token)));
	return Boolean(session && new Date(session.expires_at) > new Date());
}

function getShard(shardId: string) {
	const entry = scanManifests(resolveRoot()).valid.find(({ manifest }) => manifest.id === shardId);
	if (!entry) throw new Error('Shard not found');
	return entry;
}

function validDimension(value: unknown, max: number): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

function appendHistory(session: TerminalSession, data: string): void {
	session.history = `${session.history}${data}`.slice(-HISTORY_LIMIT);
}

function removeClient(shardId: string, socket: Socket): void {
	const session = sessions.get(shardId);
	if (!session) return;
	if (!session.clients.delete(socket) || session.clients.size > 0) return;

	session.orphanTimer = setTimeout(() => {
		if (session.clients.size === 0) {
			session.pty.kill();
			sessions.delete(shardId);
		}
	}, ORPHAN_TIMEOUT_MS);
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
	socket.once('end', () => stream.push(null));
	socket.once('close', () => stream.destroy());
	socket.once('error', (error) => stream.destroy(error));
	if (head.length > 0) stream.push(head);
	return stream;
}

export function attachDockerContainer(containerName: string): Promise<Duplex> {
	return new Promise((resolve, reject) => {
		const socket = createConnection({ path: DOCKER_SOCKET_PATH });
		let buffer = Buffer.alloc(0);
		let settled = false;

		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			reject(error);
		};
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
			resolve(bridgeDockerSocket(socket, response.head));
		};

		socket.on('data', onData);
		socket.once('error', fail);
		socket.once('connect', () => socket.write(
			`POST /containers/${encodeURIComponent(containerName)}/attach?stream=1&stdout=1&stderr=1&stdin=1 HTTP/1.1\r\n` +
			'Host: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n'
		));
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
	// Preload recent Docker logs as history so the terminal has context.
	let initialHistory = '';
	try {
		const logResult = await runProcess({
			executable: 'docker',
			args: ['logs', '--tail', String(LOG_PRELOAD_LINES), containerName],
			timeoutMs: 10_000
		});
		initialHistory = (logResult.stdout || '') + (logResult.stderr || '');
	} catch {
		// Container may not exist yet — proceed without history.
	}

	// Docker's hijacked attach stream is the PTY; unlike `docker attach`, it does not require the server process itself to have a TTY.
	const stream = await attachDockerContainer(containerName);
	const process: TerminalProcess = {
		write: (data) => stream.write(data),
		resize: (width, height) => resizeDockerContainer(containerName, width, height),
		kill: () => stream.destroy(),
		onData: (callback) => stream.on('data', (data) => callback(data.toString())),
		onExit: (callback) => stream.once('close', () => callback({ exitCode: 0 }))
	};
	const session: TerminalSession = {
		pty: process,
		clients: new Set(),
		history: initialHistory.slice(-HISTORY_LIMIT),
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
		clearInterval(session.statusTimer);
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
		// If the session's Docker attach stream died (container restarted), recreate.
		if (!existing.closed) return existing;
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
	const currentShardId = socket.data.terminalShardId as string | undefined;
	if (currentShardId && currentShardId !== shardId) removeClient(currentShardId, socket);

	const session = await getOrCreateSession(shardId, entry.manifest.runtime.containerName, cols, rows);
	if (session.orphanTimer) clearTimeout(session.orphanTimer);
	if (!session.clients.has(socket)) {
		session.clients.add(socket);
		socket.data.terminalShardId = shardId;
		socket.emit('terminal:history', session.history);
	}
	session.pty.resize(cols, rows);
	startStatusPolling(session);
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
			const authenticated = isNodeAuthenticated(request);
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
	socket.on('terminal:attach', (payload) => {
		void attachSocket(socket, payload).catch((error) => {
			socket.emit('terminal:error', error instanceof Error ? error.message : 'Terminal attach failed');
		});
	});

	socket.on('terminal:input', (payload) => {
		const shardId = socket.data.terminalShardId as string | undefined;
		const data = typeof payload === 'object' && payload !== null
			? (payload as { data?: unknown }).data
			: payload;
		const session = shardId && sessions.get(shardId);
		if (session && typeof data === 'string' && data.length <= 16_384) session.pty.write(data);
	});

	socket.on('terminal:resize', (payload) => {
		const shardId = socket.data.terminalShardId as string | undefined;
		const session = shardId && sessions.get(shardId);
		if (!session || !payload || typeof payload !== 'object') return;
		const { cols, rows } = payload as Record<string, unknown>;
		if (validDimension(cols, 400) && validDimension(rows, 200)) session.pty.resize(cols, rows);
	});

	socket.on('terminal:detach', () => {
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

// ── Status polling per session ──────────────────────────────────────────

function startStatusPolling(session: TerminalSession): void {
	if (session.statusTimer) return;
	session.statusTimer = setInterval(async () => {
		if (session.clients.size === 0 || session.closed) {
			clearInterval(session.statusTimer);
			session.statusTimer = undefined;
			return;
		}
		try {
			const result = await runProcess({
				executable: 'docker',
				args: ['inspect', '--format', '{{.State.Status}}|{{.State.Running}}', session.containerName],
				timeoutMs: 5_000
			});
			const trimmed = result.stdout.trim();
			const [state, running] = trimmed.split('|');
			const runtimeState = (running === 'true' && state === 'running') ? 'running' : 'stopped';
			for (const client of session.clients) {
				client.emit('terminal:status', { state: runtimeState, containerName: session.containerName });
			}
		} catch {
			// Docker unavailable — skip this poll.
		}
	}, STATUS_POLL_MS);
}

export function sendTerminalInput(shardId: string, data: string): boolean {
	const session = sessions.get(shardId);
	if (!session) return false;
	session.pty.write(data);
	return true;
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
