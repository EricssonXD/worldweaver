import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';

export async function GET({ params }) {
	const entry = scanManifests(resolveRoot()).valid.find((candidate) => candidate.manifest.id === params.id);
	if (!entry) return Response.json({ message: 'Shard not found' }, { status: 404 });

	try {
		const stats = await new DockerCliRuntime().currentStats(entry.manifest.runtime.containerName);
		return Response.json({ stats }, { headers: { 'Cache-Control': 'no-store' } });
	} catch {
		return Response.json({ stats: null }, { headers: { 'Cache-Control': 'no-store' } });
	}
}
