import { afterEach, expect, test } from 'bun:test';
import { cacheStats, clearCachedStats, getCachedStats } from '../../../src/lib/client/stats-cache';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
afterEach(() => {
	if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
	else Reflect.deleteProperty(globalThis, 'window');
});

test('usage survives a reload, is isolated by owner and shard, and clears when offline', () => {
	const values = new Map<string, string>();
	const storage = {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
		removeItem: (key: string) => values.delete(key)
	};
	Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage: storage } });
	const stats = { cpuPercent: 10, memoryMb: 512, memoryPercent: 25 };
	cacheStats(1, 'shard-a', stats);
	expect(getCachedStats(1, 'shard-a')).toEqual(stats);
	expect(getCachedStats(2, 'shard-a')).toBeUndefined();
	expect(getCachedStats(1, 'shard-b')).toBeUndefined();
	// Simulate storage left by a previous page load, with no in-memory entry.
	values.set('worldweaver:stats:[3,"shard-a"]', JSON.stringify(stats));
	expect(getCachedStats(3, 'shard-a')).toEqual(stats);
	clearCachedStats(3, 'shard-a');
	clearCachedStats(1, 'shard-a');
	expect(getCachedStats(1, 'shard-a')).toBeUndefined();
	expect(values.size).toBe(0);
});

test('ignores malformed storage and avoids server-side cache access', () => {
	Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage: { getItem: () => '{' } } });
	expect(getCachedStats(99, 'bad')).toBeUndefined();
	Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage: { getItem: () => '{"memoryMb":"bad"}' } } });
	expect(getCachedStats(99, 'bad')).toBeUndefined();
	Reflect.deleteProperty(globalThis, 'window');
	cacheStats(99, 'bad', { cpuPercent: null, memoryMb: 1, memoryPercent: 1 });
	expect(getCachedStats(99, 'bad')).toBeUndefined();
});

test('falls back to memory when session storage is unavailable', () => {
	Object.defineProperty(globalThis, 'window', { configurable: true, value: { get sessionStorage() { throw new Error('blocked'); } } });
	const stats = { cpuPercent: null, memoryMb: 1, memoryPercent: 1 };
	cacheStats(100, 'blocked', stats);
	expect(getCachedStats(100, 'blocked')).toEqual(stats);
	clearCachedStats(100, 'blocked');
	expect(getCachedStats(100, 'blocked')).toBeUndefined();
});
