import { setTimeout as sleep } from 'node:timers/promises';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { sseResponse } from '$lib/server/sse';

const POLL_MS = 2000;

export async function GET({ params, request }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((e) => e.manifest.id === params.id);
	if (!entry) return new Response(null, { status: 404 });

	const runtime = new DockerCliRuntime();
	const containerName = entry.manifest.runtime.containerName;

	return sseResponse(request, async (send, signal) => {
		let lastState: string | null = null;
		while (!signal.aborted) {
			try {
				const obs = await runtime.inspect(containerName);
				const state = obs?.state === 'running' ? 'running' : 'stopped';
				if (state !== lastState) {
					lastState = state;
					send(`event: state\ndata: ${state}\n\n`);
				}
			} catch {
				// Docker unavailable — keep polling
			}
			// Rejects on disconnect, ending the loop immediately.
			await sleep(POLL_MS, undefined, { signal });
		}
	});
}
