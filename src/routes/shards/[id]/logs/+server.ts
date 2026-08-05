import { error } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';

export async function GET({ params, request, url }) {
	const root = resolveRoot();
	const scan = scanManifests(root);
	const entry = scan.valid.find(e => e.manifest.id === params.id);

	if (!entry) {
		error(404, 'Shard not found');
	}

	const tail = url.searchParams.get('tail') ?? '200';
	const until = url.searchParams.get('until') ?? undefined;

	const runtime = new DockerCliRuntime();

	// Check container exists before streaming logs
	const observation = await runtime.inspect(entry.manifest.runtime.containerName);
	if (!observation) {
		const stream = new ReadableStream({
			start(controller) {
				const encoder = new TextEncoder();
				controller.enqueue(encoder.encode('event: error\ndata: Container not running\n\n'));
				controller.close();
			}
		});
		return new Response(stream, {
			status: 200,
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache',
				'Connection': 'keep-alive'
			}
		});
	}

	const follow = observation.state === 'running';
	const abortController = new AbortController();

	// Clean up on client disconnect
	request.signal.addEventListener('abort', () => {
		abortController.abort();
	});

	const logStream = runtime.streamLogs(
		entry.manifest.runtime.containerName,
		abortController.signal,
		{ tail, until, follow }
	);

	const stream = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();
			const reader = logStream.getReader();

			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;

					// Format as SSE data events
					const text = new TextDecoder().decode(value);
					for (const line of text.split('\n')) {
						if (line.trim()) {
							controller.enqueue(encoder.encode(`data: ${line}\n\n`));
						}
					}
				}
			} catch {
				// Stream ended or aborted
			} finally {
				reader.releaseLock();
				if (!follow) controller.enqueue(encoder.encode('event: done\ndata: \n\n'));
				controller.close();
			}
		},
		cancel() {
			abortController.abort();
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
