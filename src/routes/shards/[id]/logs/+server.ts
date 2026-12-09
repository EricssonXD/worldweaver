import { error } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { sseResponse } from '$lib/server/sse';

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
	if (!observation) return sseResponse(request, (send) => send('event: error\ndata: Container not running\n\n'));

	const follow = observation.state === 'running';
	return sseResponse(request, async (send, signal) => {
		// The signal also stops `docker logs` (SIGTERM, then SIGKILL) on disconnect.
		const reader = runtime.streamLogs(entry.manifest.runtime.containerName, signal, { tail, until, follow }).getReader();
		const decoder = new TextDecoder();
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			for (const line of decoder.decode(value).split('\n')) {
				if (line.trim()) send(`data: ${line}\n\n`);
			}
		}
		if (!follow) send('event: done\ndata: \n\n');
	});
}
