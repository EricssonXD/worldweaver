import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probePublishedPort, readinessHost } from '../../../src/lib/server/adapters/runtime/readiness';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

describe('published host readiness probe', () => {
	it('probes the readiness host and succeeds with an injectable connector', async () => {
		let actual: [string, number, number] | undefined;
		await probePublishedPort({
			hostPort: 25565,
			timeoutMs: 100,
			connect: async (host, port, timeout) => { actual = [host, port, timeout]; }
		});
		expect(actual).toEqual([readinessHost(), 25565, 100]);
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

describe('readinessHost', () => {
	const dir = mkdtempSync(join(tmpdir(), 'worldweaver-test-readiness-'));
	const marker = join(dir, '.dockerenv');
	const routes = join(dir, 'route');
	writeFileSync(marker, '');
	writeFileSync(routes, [
		'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
		'eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
		'eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0'
	].join('\n'));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('uses host loopback when running natively', () => {
		expect(readinessHost([join(dir, 'missing')], routes)).toBe('127.0.0.1');
	});

	it('uses the container default gateway, which reaches host-published ports, inside a container', () => {
		expect(readinessHost([marker], routes)).toBe('172.18.0.1');
	});

	it('falls back to loopback when the route table is unreadable', () => {
		expect(readinessHost([marker], join(dir, 'missing-route'))).toBe('127.0.0.1');
	});
});
