import { describe, it, expect } from 'bun:test';
import { finishStartup, startupProgressMap, streamStartupProgress, type StartupProgress } from '../../../src/lib/server/startup-state';

const makeProgress = (): StartupProgress => ({ lines: [], done: false, error: null, controller: new AbortController() });

describe('finishStartup', () => {
	it('keeps a finished startup readable for the TTL, then removes it', async () => {
		const progress = makeProgress();
		startupProgressMap.set('shard-a', progress);
		progress.error = 'boom';
		finishStartup('shard-a', progress, 50);
		expect(progress.done).toBe(true);
		expect(startupProgressMap.get('shard-a')).toBe(progress); // /pull can still show the error
		await Bun.sleep(100);
		expect(startupProgressMap.has('shard-a')).toBe(false);
	});

	it('does not remove a newer startup for the same shard', async () => {
		const old = makeProgress();
		startupProgressMap.set('shard-b', old);
		finishStartup('shard-b', old, 50);
		const newer = makeProgress();
		startupProgressMap.set('shard-b', newer);
		await Bun.sleep(100);
		expect(startupProgressMap.get('shard-b')).toBe(newer);
		startupProgressMap.delete('shard-b');
	});
});

describe('streamStartupProgress', () => {
	it('streams lines then the final error of a finished startup', async () => {
		const progress = makeProgress();
		progress.lines.push('pulling', '[error] boom');
		progress.error = 'boom';
		progress.done = true;
		const events: string[] = [];
		await streamStartupProgress(progress, (e) => events.push(e), new AbortController().signal);
		expect(events).toEqual(['data: pulling\n\n', 'data: [error] boom\n\n', 'event: error\ndata: boom\n\n']);
	});

	it('ends with an error after the max wait when the startup never finishes', async () => {
		const progress = makeProgress();
		progress.lines.push('pulling');
		const events: string[] = [];
		const started = Date.now();
		await streamStartupProgress(progress, (e) => events.push(e), new AbortController().signal, 300);
		expect(Date.now() - started).toBeLessThan(2000);
		expect(events).toEqual(['data: pulling\n\n', 'event: error\ndata: Timed out waiting for startup progress\n\n']);
	});
});
