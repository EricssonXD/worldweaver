import { error } from '@sveltejs/kit';
import { join } from 'node:path';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getLatestOperation } from '$lib/server/adapters/persistence/operation-store';
import { listBackups } from '$lib/server/adapters/backup/archive';

export function load({ params }: { params: { id: string } }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((candidate) => candidate.manifest.id === params.id);
	if (!entry) error(404, 'Shard not found');

	const latestOperation = getLatestOperation(getDatabaseSync(root), entry.manifest.id);
	const backupOp =
		latestOperation &&
		(latestOperation.kind === 'BACKUP' || latestOperation.kind === 'RESTORE') &&
		(latestOperation.status === 'queued' || latestOperation.status === 'running')
			? { kind: latestOperation.kind, status: latestOperation.status, message: latestOperation.message }
			: null;

	return {
		shard: {
			id: entry.manifest.id,
			slug: entry.manifest.slug,
			displayName: entry.manifest.displayName,
			driver: entry.manifest.driver,
			port: entry.manifest.runtime.ports[0]?.hostPort ?? 0
		},
		backups: listBackups(join(entry.shardRoot, 'backups')),
		backupOp
	};
}
