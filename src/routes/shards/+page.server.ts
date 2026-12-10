import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { scanManifests, type ManifestScanEntry } from '$lib/server/adapters/filesystem/manifest-repo';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { reconcileShards, removeAbandonedTmpDir, removeOrphanedContainer } from '$lib/server/use-cases/shards/reconcile';
import { MANAGED_LABELS } from '$lib/server/core/reconcile';
import { allocatedStats } from '$lib/server/core/runtime-state';
import { fail } from '@sveltejs/kit';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';

export interface ShardListItem {
	id: string;
	slug: string;
	displayName: string;
	driver: string;
	createdAt: string;
	port: number;
	memoryMb: number;
	runtimeState: 'running' | 'stopped' | 'inconsistent';
	stats: ReturnType<typeof allocatedStats>;
}

export const actions = {
	removeContainer: async ({ request }) => {
		const data = await request.formData();
		const containerName = String(data.get('containerName') ?? '');
		const root = resolveRoot();
		try {
			const db = getDatabaseSync(root);
			await removeOrphanedContainer(root, db, new DockerCliRuntime(), containerName);
			writeAuditEvent(db, 'reconcile.container_removed', containerName, {});
			return { success: true };
		} catch (err) {
			return fail(409, { message: err instanceof Error ? err.message : 'Container removal failed' });
		}
	},
	removeTmpDir: async ({ request }) => {
		const data = await request.formData();
		const directoryName = String(data.get('directoryName') ?? '');
		const root = resolveRoot();
		try {
			const db = getDatabaseSync(root);
			removeAbandonedTmpDir(root, db, directoryName);
			writeAuditEvent(db, 'reconcile.tmp_removed', directoryName, {});
			return { success: true };
		} catch (err) {
			return fail(409, { message: err instanceof Error ? err.message : 'Temporary directory removal failed' });
		}
	}
};

export async function load({ isDataRequest }) {
	const root = resolveRoot();
	const db = getDatabaseSync(root);
	const scan = scanManifests(root);

	const manifests = scan.valid.map((entry: ManifestScanEntry) => ({
		id: entry.manifest.id,
		slug: entry.manifest.slug,
		displayName: entry.manifest.displayName,
		driver: entry.manifest.driver,
		createdAt: entry.manifest.createdAt,
		port: entry.manifest.runtime.ports[0]?.hostPort ?? 0,
		memoryMb: entry.manifest.runtime.resources.memoryMb,
		cpuLimit: entry.manifest.runtime.resources.cpuLimit
	}));

	// Deterministic view after restart or external Docker changes (WW-044).
	// Read-only report; Docker unavailability yields an empty report, not an error.
	const dashboard = (async () => {
	const runtime = new DockerCliRuntime();
	const reconcile = await reconcileShards(root, db, runtime);
	const inconsistentIds = new Set(reconcile.shards.inconsistent.map((shard) => shard.shardId));
	const containersByShardId = new Map(
		reconcile.containers
			.map((container) => [container.labels[MANAGED_LABELS.shardId], container] as const)
			.filter(([shardId]) => shardId)
	);
	const statsByShardId = new Map<string, ReturnType<typeof allocatedStats>>();

	await Promise.all(
		manifests.map(async (shard) => {
			const container = containersByShardId.get(shard.id);
			if (inconsistentIds.has(shard.id) || container?.state !== 'running') return;
			statsByShardId.set(shard.id, allocatedStats(await runtime.currentStats(container.containerName).catch(() => null), shard.cpuLimit));
		})
	);

	const shards: ShardListItem[] = manifests.map((shard) => ({
		...shard,
		runtimeState: inconsistentIds.has(shard.id)
			? 'inconsistent'
			: containersByShardId.get(shard.id)?.state === 'running'
				? 'running'
				: 'stopped',
		stats: statsByShardId.get(shard.id) ?? null
	}));

	return { shards, reconcile };
	})();
	return { manifests, dashboard: isDataRequest ? dashboard : await dashboard };
}
