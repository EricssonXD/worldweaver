import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';

const POLL_MS = 2000;

export async function GET({ params, request }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((e) => e.manifest.id === params.id);
	if (!entry) return new Response(null, { status: 404 });

	const runtime = new DockerCliRuntime();
	const containerName = entry.manifest.runtime.containerName;

	let lastState: string | null = null;

	const stream = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();

			while (!request.signal.aborted) {
				try {
					const obs = await runtime.inspect(containerName);
					const state = obs?.state === 'running' ? 'running' : 'stopped';
					if (state !== lastState) {
						lastState = state;
						controller.enqueue(encoder.encode(`event: state\ndata: ${state}\n\n`));
					}
				} catch {
					// Docker unavailable — keep polling
				}
				await new Promise((r) => setTimeout(r, POLL_MS));
			}
		},
		cancel() {}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			'Connection': 'keep-alive'
		}
	});
}
