import { describe, expect, it } from 'bun:test';
import { createVisibleQueue } from '../../../src/lib/client/visible-queue';
import { createVisibleConnection } from '../../../src/lib/client/visible-connection';

describe('visible workload', () => {
	it('limits requests, removes offscreen work, isolates failures and stops queued work', async () => {
		const started: string[] = [];
		const finish: Record<string, (value?: never) => void> = {};
		let signal: AbortSignal | undefined;
		const queue = createVisibleQueue(async (id, currentSignal) => {
			started.push(id);
			signal = currentSignal;
			await new Promise<void>((resolve, reject) => { finish[id] = id === 'a' ? () => reject(new Error('failed')) : resolve; });
		}, 2);
		queue.setVisible('a', true);
		queue.setVisible('b', true);
		queue.setVisible('c', true);
		queue.setVisible('d', true);
		queue.setVisible('c', false);
		await Promise.resolve();
		expect(started).toEqual(['a', 'b']);
		finish.a();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(started).toEqual(['a', 'b', 'd']);
		queue.setVisible('e', true);
		queue.stop();
		expect(signal?.aborted).toBe(true);
		finish.b();
		finish.d();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(started).toEqual(['a', 'b', 'd']);
	});

	it('opens once while visible, closes while hidden and reconnects on return', () => {
		let opened = 0;
		let closed = 0;
		const connection = createVisibleConnection(() => {
			opened++;
			return { close: () => closed++ };
		});
		connection.setVisible(false);
		connection.setVisible(true);
		connection.setVisible(true);
		expect(opened).toBe(1);
		connection.setVisible(false);
		connection.setVisible(false);
		expect(closed).toBe(1);
		connection.setVisible(true);
		expect(opened).toBe(2);
		connection.stop();
		expect(closed).toBe(2);
	});
});
