import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Shared in-memory state for shard startup (pull + up) progress.
 * Lives only for the lifetime of the server process.
 */
export interface StartupProgress {
	lines: string[];
	done: boolean;
	error: string | null;
	controller: AbortController;
}

export const startupProgressMap = new Map<string, StartupProgress>();

/** How long a finished startup stays readable, so /pull can still show its final error. */
export const FINISHED_STARTUP_TTL_MS = 60_000;
/** Longest a /pull stream follows one startup; image pulls are slow but must not hold a stream forever. */
export const PULL_MAX_WAIT_MS = 30 * 60_000;

/** Mark a startup finished and drop it from the map after `ttlMs` (unless a newer start replaced it). */
export function finishStartup(shardId: string, progress: StartupProgress, ttlMs = FINISHED_STARTUP_TTL_MS): void {
	progress.done = true;
	// unref: a pending cleanup must not keep a SIGTERMed server alive.
	setTimeout(() => {
		if (startupProgressMap.get(shardId) === progress) startupProgressMap.delete(shardId);
	}, ttlMs).unref?.();
}

/** Send progress lines as SSE until the startup finishes, the client leaves, or `maxWaitMs` passes. */
export async function streamStartupProgress(
	progress: StartupProgress,
	send: (event: string) => void,
	signal: AbortSignal,
	maxWaitMs = PULL_MAX_WAIT_MS
): Promise<void> {
	const deadline = Date.now() + maxWaitMs;
	let lastIndex = 0;
	const flush = () => {
		for (; lastIndex < progress.lines.length; lastIndex++) send(`data: ${progress.lines[lastIndex]}\n\n`);
	};
	// A disconnect rejects the sleep and ends the loop.
	while (!progress.done) {
		if (Date.now() >= deadline) {
			flush();
			send('event: error\ndata: Timed out waiting for startup progress\n\n');
			return;
		}
		flush();
		await sleep(200, undefined, { signal });
	}
	flush();
	send(progress.error ? `event: error\ndata: ${progress.error}\n\n` : 'event: done\ndata: complete\n\n');
}
