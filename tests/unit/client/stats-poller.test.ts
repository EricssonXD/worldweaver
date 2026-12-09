import { afterEach, describe, expect, it, jest } from 'bun:test';
import { createStatsPoller } from '../../../src/lib/client/stats-poller';

afterEach(() => jest.useRealTimers());

describe('createStatsPoller', () => {
	it('never requests /stats while stopped or hidden and refreshes immediately when active again', () => {
		jest.useFakeTimers();
		let requests = 0;
		const poller = createStatsPoller(() => requests++, 2000);

		poller.setActive(false); // stopped shard
		jest.advanceTimersByTime(10_000);
		expect(requests).toBe(0);

		poller.setActive(true); // started (or tab visible again): immediate refresh
		expect(requests).toBe(1);
		jest.advanceTimersByTime(4_000);
		expect(requests).toBe(3);
		poller.setActive(true); // repeated sync while active does not double-poll
		jest.advanceTimersByTime(2_000);
		expect(requests).toBe(4);

		poller.setActive(false); // tab hidden
		jest.advanceTimersByTime(10_000);
		expect(requests).toBe(4);

		poller.setActive(true); // visible again
		expect(requests).toBe(5);
		poller.stop();
		jest.advanceTimersByTime(10_000);
		expect(requests).toBe(5);
	});
});
