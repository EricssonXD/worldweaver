import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { scanManifests, type ManifestScanEntry } from '$lib/server/adapters/filesystem/manifest-repo';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { reconcileShards } from '$lib/server/use-cases/shards/reconcile';

export interface ShardListItem {
	id: string;
	slug: string;
	displayName: string;
	driver: string;
	createdAt: string;
	port: number;
}

export async function load() {
	const root = resolveRoot();
	const db = getDatabaseSync(root);
	const scan = scanManifests(root);

	const shards: ShardListItem[] = scan.valid.map((entry: ManifestScanEntry) => ({
		id: entry.manifest.id,
		slug: entry.manifest.slug,
		displayName: entry.manifest.displayName,
		driver: entry.manifest.driver,
		createdAt: entry.manifest.createdAt,
		port: entry.manifest.runtime.ports[0]?.hostPort ?? 0
	}));

	// Deterministic view after restart or external Docker changes (WW-044).
	// Read-only report; Docker unavailability yields an empty report, not an error.
	const reconcile = await reconcileShards(root, db, new DockerCliRuntime());

	return {
		shards,
		reconcile
	};
}
