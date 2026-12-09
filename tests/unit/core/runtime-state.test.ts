import { describe, expect, test } from 'bun:test';
import { allocatedStats } from '../../../src/lib/server/core/runtime-state';

describe('allocatedStats', () => {
	const stats = { cpuPercent: 100, memoryMb: 512, memoryPercent: 25 };

	test('normalizes CPU without changing memory or raw stats', () => {
		expect(allocatedStats(stats, 2)).toEqual({ ...stats, cpuPercent: 50 });
		expect(allocatedStats(stats, 0.5)?.cpuPercent).toBe(200);
		expect(stats.cpuPercent).toBe(100);
	});

	test('keeps memory available when CPU allocation is invalid', () => {
		for (const limit of [undefined, null, 0, -1, Infinity, NaN, '2', Number.MIN_VALUE]) {
			expect(allocatedStats(stats, limit)).toEqual({ ...stats, cpuPercent: null });
		}
		expect(allocatedStats(null, 2)).toBeNull();
	});
});
