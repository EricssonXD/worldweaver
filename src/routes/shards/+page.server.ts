import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { scanManifests, type ManifestScanEntry } from '$lib/server/adapters/filesystem/manifest-repo';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { reconcileShards, removeAbandonedTmpDir, removeOrphanedContainer } from '$lib/server/use-cases/shards/reconcile';
import { fail } from '@sveltejs/kit';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';

export interface ShardListItem {
	id: string;
	slug: string;
	displayName: string;
	driver: string;
	createdAt: string;
	port: number;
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
