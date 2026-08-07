import { error } from '@sveltejs/kit';
import { startupProgressMap } from '$lib/server/startup-state';
import { getAppServices } from '$lib/server/composition';
import { WorldweaverError } from '$lib/server/core/errors';

/**
 * Stream pull-and-startup progress via SSE.
 * Reads from the shared in-memory progress buffer that `runStart` writes to.
 */
export async function GET({ params }) {
	try {
		getAppServices().mutationLocks.assertAvailable(params.id);
	} catch (err) {
		if (err instanceof WorldweaverError && err.code === 'SHARD_BUSY') return new Response(JSON.stringify({ code: 'SHARD_BUSY', message: 'Shard is busy while an import is being applied' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
		throw err;
	}
	const progress = startupProgressMap.get(params.id);
	if (!progress) {
		return new Response('event: error\ndata: no_active_startup\n\n', {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				'Connection': 'keep-alive'
			}
		});
	}

	const stream = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();
			let lastIndex = 0;

			// Poll until done, sending new lines as they arrive
			while (!progress.done) {
				for (let i = lastIndex; i < progress.lines.length; i++) {
					controller.enqueue(encoder.encode(`data: ${progress.lines[i]}\n\n`));
				}
				lastIndex = progress.lines.length;
				await new Promise(r => setTimeout(r, 200));
			}

			// Flush any remaining lines
			for (let i = lastIndex; i < progress.lines.length; i++) {
				controller.enqueue(encoder.encode(`data: ${progress.lines[i]}\n\n`));
			}

			if (progress.error) {
				controller.enqueue(encoder.encode(`event: error\ndata: ${progress.error}\n\n`));
			} else {
				controller.enqueue(encoder.encode('event: done\ndata: complete\n\n'));
			}

			controller.close();
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			'Connection': 'keep-alive'
		}
	});
}
