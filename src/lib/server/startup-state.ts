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
