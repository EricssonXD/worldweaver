import { spawn } from 'node:child_process';
import { WorldweaverError } from '$lib/server/core/errors';

/**
 * Result of a completed process execution.
 */
export interface ProcessResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	/** True when output exceeded maxOutputBytes and was cut off. */
	stdoutTruncated: boolean;
	stderrTruncated: boolean;
}

/**
 * Configuration for running a process to completion.
 */
export interface RunProcessOptions {
	/** Executable name (must be in the allowlist) */
	executable: string;
	/** Arguments as a string array — never a shell string */
	args: string[];
	/** Optional timeout in milliseconds */
	timeoutMs?: number;
	/** Optional abort signal for cancellation */
	signal?: AbortSignal;
	/** Maximum bytes to capture from stdout/stderr each (default: 1 MB) */
	maxOutputBytes?: number;
	/** Optional function to redact sensitive values from logged output */
	redact?: (line: string) => string;
	/** Optional environment overrides */
	env?: NodeJS.ProcessEnv;
}

/**
 * Configuration for streaming process output (logs).
 */
export interface SpawnProcessOptions {
	executable: string;
	args: string[];
	signal?: AbortSignal;
	/** Optional function to redact sensitive values */
	redact?: (line: string) => string;
}

/**
 * Allowlist of executables that may be spawned through the guarded runner.
 * Only executables in this list can be run.
 */
/** SIGTERM → SIGKILL grace for cancelled streaming processes. */
const SPAWN_KILL_GRACE_MS = 2000;

const ALLOWED_EXECUTABLES = new Set<string>(['docker', 'tar', 'unzip', 'zstd']);

function assertAllowed(executable: string): void {
	if (!ALLOWED_EXECUTABLES.has(executable)) {
		throw new WorldweaverError(
			'VALIDATION_FAILED',
			`Executable "${executable}" is not in the allowed list`,
			{ executable }
		);
	}
}

function assertNoShellChars(args: string[]): void {
	for (let i = 0; i < args.length; i++) {
		// Reject NUL bytes — they can truncate the argument in C-level exec
		if (args[i].includes('\0')) {
			throw new WorldweaverError(
				'VALIDATION_FAILED',
				`Argument at index ${i} contains a NUL byte`
			);
		}
	}
}

/**
 * Run a process to completion and capture stdout/stderr.
 *
 * - Executable must be in the allowlist
 * - Arguments are passed as an array — no shell interpolation
 * - Optional timeout kills the process
 * - Optional AbortSignal cancels the process
 * - Max output bytes prevents memory exhaustion
 */
export function runProcess(options: RunProcessOptions): Promise<ProcessResult> {
	const {
		executable,
		args,
		timeoutMs,
		signal,
		maxOutputBytes = 1_048_576, // 1 MB default
		redact,
		env
	} = options;

	return new Promise<ProcessResult>((resolve, reject) => {
		try {
			assertAllowed(executable);
			assertNoShellChars(args);
		} catch (err) {
			reject(err);
			return;
		}

		const child = spawn(executable, args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			// Never use shell
			shell: false,
			env: { ...process.env, ...env }
		});

		let stdoutBuf = Buffer.alloc(0);
		let stderrBuf = Buffer.alloc(0);
		let stdoutTruncated = false;
		let stderrTruncated = false;
		let killed = false;

		const killTimeout: ReturnType<typeof setTimeout> | undefined = timeoutMs !== undefined
			? setTimeout(() => {
					killed = true;
					child.kill('SIGTERM');
				}, timeoutMs)
			: undefined;

		function onAbort(): void {
			killed = true;
			child.kill('SIGTERM');
		}

		if (signal) {
			if (signal.aborted) {
				killed = true;
				child.kill('SIGTERM');
			} else {
				signal.addEventListener('abort', onAbort, { once: true });
			}
		}

		child.stdout?.on('data', (chunk: Buffer) => {
			if (stdoutTruncated) return;
			const remaining = maxOutputBytes - stdoutBuf.length;
			if (chunk.length > remaining) {
				stdoutBuf = Buffer.concat([stdoutBuf, chunk.subarray(0, remaining)]);
				stdoutTruncated = true;
			} else {
				stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
			}
		});

		child.stderr?.on('data', (chunk: Buffer) => {
			if (stderrTruncated) return;
			const remaining = maxOutputBytes - stderrBuf.length;
			if (chunk.length > remaining) {
				stderrBuf = Buffer.concat([stderrBuf, chunk.subarray(0, remaining)]);
				stderrTruncated = true;
			} else {
				stderrBuf = Buffer.concat([stderrBuf, chunk]);
			}
		});

		child.on('error', (err: NodeJS.ErrnoException) => {
			if (killTimeout) clearTimeout(killTimeout);
			if (signal) signal.removeEventListener('abort', onAbort);

			if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
				reject(
					new WorldweaverError(
						'DOCKER_COMMAND_FAILED',
						`Executable not found: ${executable}`,
						{ executable }
					)
				);
			} else {
				reject(
					new WorldweaverError(
						'DOCKER_COMMAND_FAILED',
						`Process error: ${err.message}`,
						{ executable }
					)
				);
			}
		});

		child.on('close', (exitCode: number | null) => {
			if (killTimeout) clearTimeout(killTimeout);
			if (signal) signal.removeEventListener('abort', onAbort);

			const stdout = applyRedact(stdoutBuf.toString('utf-8'), redact);
			const stderr = applyRedact(stderrBuf.toString('utf-8'), redact);

			if (killed) {
				reject(
					new WorldweaverError(
						'DOCKER_COMMAND_FAILED',
						`Process was terminated (exit code: ${exitCode ?? 'none'})`,
						{
							executable,
							exitCode,
							stdoutTruncated,
							stderrTruncated
						}
					)
				);
				return;
			}

			resolve({
				exitCode: exitCode ?? -1,
				stdout,
				stderr,
				stdoutTruncated,
				stderrTruncated
			});
		});
	});
}

/**
 * Spawn a process and return its stdout as a ReadableStream for streaming (e.g. logs).
 *
 * - Executable must be in the allowlist
 * - Arguments are passed as an array — no shell interpolation
 * - AbortSignal or stream cancel() sends SIGTERM, then SIGKILL after a grace period
 * - The returned stream emits Uint8Array chunks
 */
export function spawnProcess(options: SpawnProcessOptions): ReadableStream<Uint8Array> {
	const { executable, args, signal, redact } = options;

	assertAllowed(executable);
	assertNoShellChars(args);

	let stop = (): void => {};

	return new ReadableStream<Uint8Array>({
		start(controller) {
			const child = spawn(executable, args, {
				stdio: ['ignore', 'pipe', 'pipe'],
				shell: false
			});
			// After cancel/close the controller is dead; late output or exit events must not touch it.
			let closed = false;
			let killTimer: ReturnType<typeof setTimeout> | undefined;

			function terminate(): void {
				if (killTimer || child.exitCode !== null || child.signalCode !== null) return;
				child.kill('SIGTERM');
				killTimer = setTimeout(() => child.kill('SIGKILL'), SPAWN_KILL_GRACE_MS);
			}

			function finish(end: () => void): void {
				if (closed) return;
				closed = true;
				signal?.removeEventListener('abort', terminate);
				end();
			}

			const onClose = () => finish(() => controller.close());

			stop = () => {
				finish(() => {});
				// Detach from the dead controller but keep draining, so a chatty child can't block on a full pipe before SIGKILL.
				child.stdout?.off('data', push).resume();
				child.stderr?.off('data', push).resume();
				child.off('close', onClose);
				terminate();
			};

			function push(chunk: Buffer): void {
				if (closed) return;
				controller.enqueue(redact ? Buffer.from(redact(chunk.toString('utf-8')), 'utf-8') : new Uint8Array(chunk));
			}

			child.stdout?.on('data', push);
			child.stderr?.on('data', push);
			child.on('exit', () => clearTimeout(killTimer));
			child.on('error', (err: NodeJS.ErrnoException) => {
				finish(() => controller.error(
					new WorldweaverError(
						'DOCKER_COMMAND_FAILED',
						`Process stream error: ${err.message}`,
						{ executable }
					)
				));
			});
			child.on('close', onClose);

			if (signal?.aborted) terminate();
			else signal?.addEventListener('abort', terminate, { once: true });
		},
		cancel() {
			stop();
		}
	});
}

function applyRedact(output: string, redact?: (line: string) => string): string {
	if (!redact) return output;
	return output
		.split('\n')
		.map(line => redact(line))
		.join('\n');
}
