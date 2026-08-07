import { createConnection, type Socket } from 'node:net';
import { WorldweaverError } from '$lib/server/core/errors';

export const DEFAULT_READINESS_TIMEOUT_MS = 60_000;

export type HostTcpConnect = (host: string, port: number, timeoutMs: number) => Promise<void>;

/** The only network check used by import readiness: host loopback, published port. */
export const connectHostTcp: HostTcpConnect = (host, port, timeoutMs) => new Promise((resolve, reject) => {
	let settled = false;
	let socket: Socket | undefined;
	const finish = (error?: unknown) => {
		if (settled) return;
		settled = true;
		if (error) reject(error); else resolve();
	};
	try {
		socket = createConnection({ host, port });
		socket.setTimeout(timeoutMs);
		socket.once('connect', () => { socket?.destroy(); finish(); });
		socket.once('timeout', () => { socket?.destroy(); finish(new WorldweaverError('READINESS_TIMEOUT', 'Readiness probe timed out')); });
		socket.once('error', (error) => { socket?.destroy(); finish(error); });
	} catch (error) {
		finish(error);
	}
});

export interface ReadinessProbeOptions {
	hostPort: number;
	timeoutMs?: number;
	host?: string;
	connect?: HostTcpConnect;
}

/**
 * Probe the declared published host port. The timeout is also enforced around
 * injected connectors so tests and alternate runtimes cannot hang the worker.
 */
export async function probePublishedPort(options: ReadinessProbeOptions): Promise<void> {
	const { hostPort, timeoutMs = DEFAULT_READINESS_TIMEOUT_MS, host = '127.0.0.1', connect = connectHostTcp } = options;
	if (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new WorldweaverError('READINESS_FAILED', 'Readiness probe configuration is invalid');
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			connect(host, hostPort, timeoutMs),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new WorldweaverError('READINESS_TIMEOUT', 'Readiness probe timed out')), timeoutMs);
			})
		]);
	} catch (error) {
		if (error instanceof WorldweaverError) throw error;
		throw new WorldweaverError('READINESS_FAILED', 'Readiness probe failed');
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export const probeHostPort = probePublishedPort;
