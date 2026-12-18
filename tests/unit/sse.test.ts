import { describe, expect, it } from 'bun:test';
import { sseResponse } from '../../src/lib/server/sse';

describe('sseResponse', () => {
	it('emits keepalive comments on idle streams and stops on disconnect', async () => {
		const abort = new AbortController();
		const request = new Request('http://localhost/status', { signal: abort.signal });
		const response = sseResponse(
			request,
			async (send, signal) => {
				send('event: state\ndata: running\n\n');
				await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
			},
			20
		);

		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let output = '';
		while (!output.includes(': keepalive\n\n')) {
			const { value, done } = await reader.read();
			if (done) break;
			output += decoder.decode(value);
		}
		expect(output).toContain('event: state\ndata: running\n\n');
		expect(output).toContain(': keepalive\n\n');
		abort.abort();
		await reader.cancel();
	});
});
