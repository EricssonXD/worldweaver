import { describe, expect, it } from 'bun:test';
import { probePublishedPort } from '../../../src/lib/server/adapters/runtime/readiness';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

describe('published host readiness probe', () => {
	it('uses loopback and succeeds with an injectable connector', async () => {
		let actual: [string, number, number] | undefined;
		await probePublishedPort({
			hostPort: 25565,
			timeoutMs: 100,
			connect: async (host, port, timeout) => { actual = [host, port, timeout]; }
		});
		expect(actual).toEqual(['127.0.0.1', 25565, 100]);
	});

	it('retries connection refusal while the server starts', async () => {
		let attempts = 0;
		await probePublishedPort({
			hostPort: 25565,
			timeoutMs: 1000,
			connect: async () => {
				attempts++;
				if (attempts < 3) {
					const error = new Error('connection refused') as NodeJS.ErrnoException;
					error.code = 'ECONNREFUSED';
					throw error;
				}
			}
		});
		expect(attempts).toBe(3);
	});

	it('returns stable timeout and failure errors', async () => {
		await expect(probePublishedPort({ hostPort: 25565, timeoutMs: 5, connect: async () => new Promise(() => {}) }))
			.rejects.toMatchObject({ code: 'READINESS_TIMEOUT' });
		await expect(probePublishedPort({ hostPort: 25565, connect: async () => { throw new Error('socket'); } }))
			.rejects.toMatchObject({ code: 'READINESS_FAILED' });
		await expect(probePublishedPort({ hostPort: 0 })).rejects.toMatchObject({ code: 'READINESS_FAILED' });
		expect(new WorldweaverError('READINESS_TIMEOUT', 'x').code).toBe('READINESS_TIMEOUT');
	});
});
