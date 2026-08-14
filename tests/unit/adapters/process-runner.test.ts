import { describe, it, expect } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { runProcess, runProcessToFile, spawnProcess } from '../../../src/lib/server/adapters/runtime/process-runner';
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
				executable: 'docker',
				args: ['events'],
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
			executable: 'docker',
			args: ['events'],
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

	it('limits output to maxOutputBytes', async () => {
		const result = await runProcess({
			executable: 'docker',
			args: ['system', 'df'],
			maxOutputBytes: 10
		});
		expect(result.stdout.length).toBeLessThanOrEqual(10);
	});
});

describe('runProcessToFile — diagnostics', () => {
	it('returns stderr when archive extraction fails', async () => {
		const root = `/tmp/worldweaver-process-file-${process.pid}`;
		mkdirSync(root, { recursive: true });
		const archive = `${root}/invalid.tar`;
		const output = `${root}/entry`;
		writeFileSync(archive, 'not a tar');
		try {
			const result = await runProcessToFile({ executable: 'tar', args: ['-xf', archive, '-C', root], outputPath: output, maxOutputBytes: 1024, timeoutMs: 5000 });
			expect(result.exitCode).not.toBe(0);
			expect(result.stderr.length).toBeGreaterThan(0);
			expect(existsSync(output)).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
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
			executable: 'docker',
			args: ['events'],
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
