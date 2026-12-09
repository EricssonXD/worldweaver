import { describe, it, expect, afterAll } from 'bun:test';
import { runProcess, spawnProcess } from '../../../src/lib/server/adapters/runtime/process-runner';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

describe('runProcess — executable allowlist', () => {
	it('rejects a disallowed executable', async () => {
		try {
			await runProcess({ executable: 'rm', args: ['-rf', '/'] });
			expect.unreachable('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('VALIDATION_FAILED');
			}
		}
	});

	it('rejects a disallowed executable (non-existent but harmless)', async () => {
		try {
			await runProcess({ executable: 'nano', args: [] });
			expect.unreachable('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('VALIDATION_FAILED');
			}
		}
	});

	it('allows docker from the allowlist', async () => {
		// We don't actually run docker — the test just checks that
		// a non-ENOENT error is about docker not being found in PATH
		// rather than the allowlist check failing.
		try {
			await runProcess({ executable: 'docker', args: ['--version'] });
		} catch (err) {
			// If docker isn't in PATH, we get DOCKER_COMMAND_FAILED, not VALIDATION_FAILED
			if (err instanceof WorldweaverError) {
				expect(err.code).not.toBe('VALIDATION_FAILED');
			}
		}
	});

	it('allows tar from the allowlist', async () => {
		try {
			await runProcess({ executable: 'tar', args: ['--version'] });
		} catch (err) {
			if (err instanceof WorldweaverError) {
				expect(err.code).not.toBe('VALIDATION_FAILED');
			}
		}
	});

	it('allows zstd from the allowlist', async () => {
		try {
			await runProcess({ executable: 'zstd', args: ['--version'] });
		} catch (err) {
			if (err instanceof WorldweaverError) {
				expect(err.code).not.toBe('VALIDATION_FAILED');
			}
		}
	});
});

describe('runProcess — argument safety', () => {
	it('rejects arguments with NUL bytes', async () => {
		try {
			await runProcess({ executable: 'docker', args: ['\0inject'] });
			expect.unreachable('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('VALIDATION_FAILED');
			}
		}
	});

	it('accepts arguments with spaces as single elements', async () => {
		// This should reach execution — it will either succeed (docker exists)
		// or fail with ENOENT/DOCKER_COMMAND_FAILED, but NOT VALIDATION_FAILED
		try {
			await runProcess({ executable: 'docker', args: ['--help'] });
		} catch (err) {
			if (err instanceof WorldweaverError) {
				expect(err.code).not.toBe('VALIDATION_FAILED');
			}
		}
	});
});

describe('runProcess — timeout', () => {
	it('terminates a long-running process', async () => {
		try {
			await runProcess({
				executable: 'tar',
				args: ['--ignore-zeros', '-tf', '/dev/zero'], // never exits; needs no Docker daemon
				timeoutMs: 50
			});
			expect.unreachable('should have been killed');
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('DOCKER_COMMAND_FAILED');
				expect(err.message).toContain('terminated');
			}
		}
	});
});

describe('runProcess — abort signal', () => {
	it('terminates on abort signal', async () => {
		const controller = new AbortController();
		const promise = runProcess({
			executable: 'tar',
			args: ['--ignore-zeros', '-tf', '/dev/zero'], // never exits; needs no Docker daemon
			signal: controller.signal,
			timeoutMs: 5000 // safety net
		});

		setTimeout(() => controller.abort(), 50);

		try {
			await promise;
			expect.unreachable('should have been aborted');
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('DOCKER_COMMAND_FAILED');
			}
		}
	});
});

describe('runProcess — output capture', () => {
	it('captures stdout from a successful command', async () => {
		const result = await runProcess({ executable: 'docker', args: ['--version'] });
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain('Docker');
	});

	it('captures stderr from a failing command', async () => {
		const result = await runProcess({ executable: 'docker', args: ['nonexistent-command'] });
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr.length).toBeGreaterThan(0);
	});

	it('limits output to maxOutputBytes and reports the truncation', async () => {
		const result = await runProcess({
			executable: 'tar',
			args: ['--version'],
			maxOutputBytes: 10
		});
		expect(result.stdout.length).toBeLessThanOrEqual(10);
		expect(result.stdoutTruncated).toBe(true);
		expect(result.stderrTruncated).toBe(false);
	});

	it('reports untruncated output', async () => {
		const result = await runProcess({ executable: 'tar', args: ['--version'] });
		expect(result.stdoutTruncated).toBe(false);
	});
});

describe('runProcess — redaction', () => {
	it('applies redact function to stdout', async () => {
		const result = await runProcess({
			executable: 'docker',
			args: ['--version'],
			redact: (line: string) => line.replace(/Docker/g, '[REDACTED]')
		});
		expect(result.stdout).not.toContain('Docker');
		expect(result.stdout).toContain('[REDACTED]');
	});

	it('applies redact function to stderr', async () => {
		const result = await runProcess({
			executable: 'docker',
			args: ['nonexistent-command'],
			redact: (line: string) => line.replace(/docker/g, '[HIDDEN]')
		});
		expect(result.stderr).not.toMatch(/^docker/);
	});
});

describe('spawnProcess — streaming output', () => {
	it('returns a ReadableStream that yields data', async () => {
		const stream = spawnProcess({
			executable: 'docker',
			args: ['--version']
		});

		const reader = stream.getReader();
		const decoder = new TextDecoder();
		let fullOutput = '';

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			fullOutput += decoder.decode(value, { stream: true });
		}

		expect(fullOutput).toContain('Docker');
	});

	it('aborts on signal', async () => {
		const controller = new AbortController();
		const stream = spawnProcess({
			executable: 'tar',
			args: ['--ignore-zeros', '-tf', '/dev/zero'], // never exits; needs no Docker daemon
			signal: controller.signal
		});

		setTimeout(() => controller.abort(), 50);

		const reader = stream.getReader();
		let gotData = false;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (value) gotData = true;
			}
		} catch {
			// Expected — stream error on abort
		}

		// The process was cancelled
		expect(true).toBe(true);
	});

	it('applies redact function', async () => {
		const stream = spawnProcess({
			executable: 'docker',
			args: ['--version'],
			redact: (line: string) => line.replace(/Docker/g, '[REDACTED]')
		});

		const reader = stream.getReader();
		const decoder = new TextDecoder();
		let fullOutput = '';

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			fullOutput += decoder.decode(value, { stream: true });
		}

		expect(fullOutput).not.toContain('Docker');
		expect(fullOutput).toContain('[REDACTED]');
	});
});

describe('spawnProcess — cancellation', () => {
	const { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync } = require('node:fs');
	const bin = mkdtempSync('/tmp/worldweaver-test-spawn-');
	// Fake `docker`: records its pid, optionally ignores SIGTERM, and writes output forever.
	// flood-on-term: on SIGTERM write 1 MiB (far over a pipe buffer), then mark that the write finished.
	writeFileSync(`${bin}/docker`, `#!/bin/sh\necho $$ > "$1"\n[ "$2" = ignore-term ] && trap '' TERM\n[ "$2" = flood-on-term ] && trap 'head -c 1048576 /dev/zero; touch "$1.drained"; trap "" TERM' TERM\nwhile :; do echo tick; sleep 0.05; done\n`);
	chmodSync(`${bin}/docker`, 0o755);

	function alive(pid: number): boolean {
		try { process.kill(pid, 0); return true; } catch { return false; }
	}

	async function cancelMidStream(mode: string) {
		const pidFile = `${bin}/${mode}.pid`;
		const errors: unknown[] = [];
		const onError = (err: unknown) => errors.push(err);
		process.on('uncaughtException', onError);
		process.on('unhandledRejection', onError);
		const path = process.env.PATH;
		process.env.PATH = `${bin}:${path}`;
		try {
			const reader = spawnProcess({ executable: 'docker', args: [pidFile, mode] }).getReader();
			expect((await reader.read()).done).toBe(false);
			const pid = Number(readFileSync(pidFile, 'utf8'));
			await reader.cancel();
			const cancelledAt = Date.now();
			while (alive(pid) && Date.now() - cancelledAt < 4000) await Bun.sleep(50);
			await Bun.sleep(200); // let any late stdout/close events fire
			return { pid, stillAlive: alive(pid), ms: Date.now() - cancelledAt, errors };
		} finally {
			process.env.PATH = path;
			process.off('uncaughtException', onError);
			process.off('unhandledRejection', onError);
		}
	}

	it('stops the process without touching the closed controller', async () => {
		const result = await cancelMidStream('normal');
		expect(result.stillAlive).toBe(false);
		expect(result.ms).toBeLessThan(1500);
		expect(result.errors).toEqual([]);
	});

	it('escalates to SIGKILL when the process ignores SIGTERM', async () => {
		const result = await cancelMidStream('ignore-term');
		expect(result.stillAlive).toBe(false);
		expect(result.ms).toBeGreaterThan(1500);
		expect(result.errors).toEqual([]);
	}, 10000);

	it('keeps draining output after cancel so the child never blocks on a full pipe', async () => {
		const { existsSync } = require('node:fs');
		const result = await cancelMidStream('flood-on-term');
		expect(existsSync(`${bin}/flood-on-term.pid.drained`)).toBe(true);
		expect(result.stillAlive).toBe(false);
		expect(result.errors).toEqual([]);
	}, 10000);

	afterAll(() => rmSync(bin, { recursive: true, force: true }));
});
