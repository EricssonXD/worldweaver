import { describe, expect, test } from 'bun:test';
import { sortByRecentlyRunning } from '../../../src/lib/shard-sort';

const now = Date.parse('2026-12-18T12:00:00Z');
const ago = (h: number) => new Date(now - h * 3600_000).toISOString();
const s = (displayName: string, runtimeState: string, lastRunAt: string | null) => ({ displayName, runtimeState, lastRunAt });

describe('sortByRecentlyRunning', () => {
	test('recent (running or <1 day) by name, then older newest-first, never-run last', () => {
		const out = sortByRecentlyRunning(
			[s('Zed', 'running', null), s('Old2', 'stopped', ago(100)), s('Never', 'stopped', null), s('Beta', 'stopped', ago(5)), s('Old1', 'stopped', ago(50)), s('Alpha', 'stopped', ago(23))],
			now
		).map((x) => x.displayName);
		expect(out).toEqual(['Alpha', 'Beta', 'Zed', 'Old1', 'Old2', 'Never']);
	});
});
