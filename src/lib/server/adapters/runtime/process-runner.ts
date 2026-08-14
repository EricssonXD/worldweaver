import { spawn } from 'node:child_process';
import { createWriteStream, rmSync } from 'node:fs';
import { WorldweaverError } from '$lib/server/core/errors';

/**
 * Result of a completed process execution.
 */
export interface ProcessResult {
	exitCode: number;
	stdout: string;
	stderr: string;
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

export interface ProcessFileOptions {
	executable: string;
	args: string[];
	outputPath: string;
	maxOutputBytes: number;
	timeoutMs?: number;
	signal?: AbortSignal;
	env?: NodeJS.ProcessEnv;
}

export interface ProcessFileResult {
	exitCode: number;
	bytes: number;
	stderr: string;
}

/**
 * Allowlist of executables that may be spawned through the guarded runner.
 * Only executables in this list can be run.
 */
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
		redact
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
			shell: false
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
				stderr
			});
		});
	});
}

/**
 * Stream stdout directly to a file with a hard byte cap. This is used for archive
 * extraction so declared ZIP sizes cannot be trusted to bound decompressed output.
 */
export function runProcessToFile(options: ProcessFileOptions): Promise<ProcessFileResult> {
	return new Promise((resolve, reject) => {
		try { assertAllowed(options.executable); assertNoShellChars(options.args); }
		catch (error) { reject(error); return; }
		const child = spawn(options.executable, options.args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			shell: false,
			env: { ...process.env, ...options.env }
		});
		const output = createWriteStream(options.outputPath, { flags: 'wx', mode: 0o600 });
		let bytes = 0;
		let stderr = Buffer.alloc(0);
		let killed = false;
		let settled = false;
		const timeout = options.timeoutMs === undefined ? undefined : setTimeout(() => { killed = true; child.kill('SIGTERM'); }, options.timeoutMs);
		const abort = (): void => { killed = true; child.kill('SIGTERM'); };
		if (options.signal) {
			if (options.signal.aborted) abort();
			else options.signal.addEventListener('abort', abort, { once: true });
		}
		const fail = (error: unknown): void => {
			if (settled) return;
			settled = true;
			if (timeout) clearTimeout(timeout);
			if (options.signal) options.signal.removeEventListener('abort', abort);
			try { output.destroy(); rmSync(options.outputPath, { force: true }); } catch {}
			reject(error);
		};
		output.on('error', fail);
		child.on('error', (error) => fail(new WorldweaverError('DOCKER_COMMAND_FAILED', `Process error: ${error.message}`, { executable: options.executable })));
		child.stdout?.on('data', (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > options.maxOutputBytes) {
				killed = true;
				child.kill('SIGTERM');
				fail(new WorldweaverError('IMPORT_ARCHIVE_INVALID', 'Archive entry exceeds its verified size'));
				return;
			}
			if (!output.write(chunk)) child.stdout?.pause();
		});
		output.on('drain', () => child.stdout?.resume());
		child.stderr?.on('data', (chunk: Buffer) => {
			const remaining = 8192 - stderr.length;
			if (remaining > 0) stderr = Buffer.concat([stderr, chunk.subarray(0, remaining)]);
		});
		child.on('close', (exitCode) => {
			if (settled) return;
			output.end(() => {
				if (settled) return;
				settled = true;
				if (timeout) clearTimeout(timeout);
				if (options.signal) options.signal.removeEventListener('abort', abort);
				if (killed || exitCode !== 0) {
					try { rmSync(options.outputPath, { force: true }); } catch {}
					resolve({ exitCode: exitCode ?? -1, bytes, stderr: stderr.toString('utf-8') });
				} else resolve({ exitCode: exitCode ?? -1, bytes, stderr: '' });
			});
		});
	});
}

/**
 * Spawn a process and return its stdout as a ReadableStream for streaming (e.g. logs).
 *
 * - Executable must be in the allowlist
 * - Arguments are passed as an array — no shell interpolation
 * - AbortSignal kills the process on cancellation
 * - The returned stream emits Uint8Array chunks
 */
export function spawnProcess(options: SpawnProcessOptions): ReadableStream<Uint8Array> {
	const { executable, args, signal, redact } = options;

	assertAllowed(executable);
	assertNoShellChars(args);

	let child: ReturnType<typeof spawn> | null = null;

	return new ReadableStream<Uint8Array>({
		start(controller) {
			child = spawn(executable, args, {
				stdio: ['ignore', 'pipe', 'pipe'],
				shell: false
			});

			function onAbort(): void {
				child?.kill('SIGTERM');
			}

			if (signal) {
				if (signal.aborted) {
					child.kill('SIGTERM');
				} else {
					signal.addEventListener('abort', onAbort, { once: true });
				}
			}

			child.stdout?.on('data', (chunk: Buffer) => {
				if (redact) {
					const str = redact(chunk.toString('utf-8'));
					controller.enqueue(Buffer.from(str, 'utf-8'));
				} else {
					controller.enqueue(new Uint8Array(chunk));
				}
			});

			child.stderr?.on('data', (chunk: Buffer) => {
				if (redact) {
					const str = redact(chunk.toString('utf-8'));
					controller.enqueue(Buffer.from(str, 'utf-8'));
				} else {
					controller.enqueue(new Uint8Array(chunk));
				}
			});

			child.on('error', (err: NodeJS.ErrnoException) => {
				if (signal) signal.removeEventListener('abort', onAbort);
				controller.error(
					new WorldweaverError(
						'DOCKER_COMMAND_FAILED',
						`Process stream error: ${err.message}`,
						{ executable }
					)
				);
			});

			child.on('close', () => {
				if (signal) signal.removeEventListener('abort', onAbort);
				controller.close();
			});
		},
		cancel() {
			child?.kill('SIGTERM');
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
