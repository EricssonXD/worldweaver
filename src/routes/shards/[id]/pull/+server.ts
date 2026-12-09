import { setTimeout as sleep } from 'node:timers/promises';
import { startupProgressMap } from '$lib/server/startup-state';
import { getAppServices } from '$lib/server/composition';
import { WorldweaverError } from '$lib/server/core/errors';
import { sseResponse } from '$lib/server/sse';

/**
 * Stream pull-and-startup progress via SSE.
 * Reads from the shared in-memory progress buffer that `runStart` writes to.
 */
export async function GET({ params, request }) {
	try {
		getAppServices().mutationLocks.assertAvailable(params.id);
	} catch (err) {
		if (err instanceof WorldweaverError && err.code === 'SHARD_BUSY') return new Response(JSON.stringify({ code: 'SHARD_BUSY', message: 'Shard is busy while an import is being applied' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
		throw err;
	}
	const progress = startupProgressMap.get(params.id);
	if (!progress) return sseResponse(request, (send) => send('event: error\ndata: no_active_startup\n\n'));

	return sseResponse(request, async (send, signal) => {
		let lastIndex = 0;
		const flush = () => {
			for (; lastIndex < progress.lines.length; lastIndex++) send(`data: ${progress.lines[lastIndex]}\n\n`);
		};
		// runStart always sets done; a disconnect rejects the sleep and ends the loop.
		while (!progress.done) {
			flush();
			await sleep(200, undefined, { signal });
		}
		flush();
		send(progress.error ? `event: error\ndata: ${progress.error}\n\n` : 'event: done\ndata: complete\n\n');
	});
}
