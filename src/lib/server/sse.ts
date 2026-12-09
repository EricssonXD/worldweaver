const SSE_HEADERS = {
	'Content-Type': 'text/event-stream',
	'Cache-Control': 'no-cache',
	Connection: 'keep-alive',
	// Stop nginx (https profile) from buffering the stream.
	'X-Accel-Buffering': 'no'
};

/**
 * Server-Sent Events response. `produce` writes events with `send`; once the
 * client disconnects `signal` aborts, `send` becomes a no-op, and the stream is
 * closed exactly once, so producers never touch a dead controller.
 */
export function sseResponse(
	request: Request,
	produce: (send: (event: string) => void, signal: AbortSignal) => Promise<void> | void
): Response {
	const abort = new AbortController();
	const onDisconnect = () => abort.abort();
	request.signal.addEventListener('abort', onDisconnect, { once: true });
	const encoder = new TextEncoder();

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: string) => {
				if (!abort.signal.aborted) controller.enqueue(encoder.encode(event));
			};
			try {
				await produce(send, abort.signal);
			} catch (err) {
				if (!abort.signal.aborted) console.error('[sse] stream failed', err);
			} finally {
				request.signal.removeEventListener('abort', onDisconnect);
				if (!abort.signal.aborted) controller.close();
			}
		},
		cancel() {
			abort.abort();
		}
	});

	return new Response(stream, { headers: SSE_HEADERS });
}
