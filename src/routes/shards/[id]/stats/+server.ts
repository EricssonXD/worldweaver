import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { allocatedStats } from '$lib/server/core/runtime-state';

// itzg/minecraft-server ships mc-monitor; it prints "... online=2 max=20 ...".
async function onlinePlayers(runtime: DockerCliRuntime, name: string) {
	try {
		const match = (await runtime.execute(name, ['mc-monitor', 'status'])).stdout.match(/online=(\d+)\s+max=(\d+)/);
		return match ? { online: Number(match[1]), max: Number(match[2]) } : null;
	} catch {
		return null;
	}
}

export async function GET({ params }) {
	const entry = scanManifests(resolveRoot()).valid.find((candidate) => candidate.manifest.id === params.id);
	if (!entry) return Response.json({ message: 'Shard not found' }, { status: 404 });

	try {
		const runtime = new DockerCliRuntime();
		const name = entry.manifest.runtime.containerName;
		const [current, players] = await Promise.all([runtime.currentStats(name), onlinePlayers(runtime, name)]);
		const stats = allocatedStats(current, entry.manifest.runtime.resources.cpuLimit);
		return Response.json({ stats: stats && { ...stats, players } }, { headers: { 'Cache-Control': 'no-store' } });
	} catch {
		return Response.json({ stats: null }, { headers: { 'Cache-Control': 'no-store' } });
	}
}
