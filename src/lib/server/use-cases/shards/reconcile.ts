import type { Database } from 'bun:sqlite';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import { scanManifests, type InvalidManifestEntry } from '$lib/server/adapters/filesystem/manifest-repo';
import { getOperation } from '$lib/server/adapters/persistence/operation-store';
import { correlate, type ShardReconciliation } from '$lib/server/core/reconcile';

export interface ReconciliationReport {
	shards: ShardReconciliation;
	invalidManifests: InvalidManifestEntry[];
	/** `<root>/tmp/<operation-id>` workspaces whose operation is no longer active. */
	abandonedTmpDirs: string[];
}

/** Tmp workspaces under <root>/tmp/<operation-id> whose operation is no longer active. */
function findAbandonedTmpDirs(root: string, db: Database): string[] {
	const tmpRoot = join(root, 'tmp');
	if (!existsSync(tmpRoot)) return [];

	const abandoned: string[] = [];
	for (const entry of readdirSync(tmpRoot, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const op = getOperation(db, entry.name);
		if (!op || (op.status !== 'queued' && op.status !== 'running')) {
			abandoned.push(join(tmpRoot, entry.name));
		}
	}
	return abandoned;
}

/**
 * Produce the reconciliation report: manifests correlated with labeled
 * containers, plus invalid manifests and abandoned tmp workspaces.
 *
 * Read-only — never deletes or recreates anything automatically.
 */
export async function reconcileShards(
	root: string,
	db: Database,
	runtime: ContainerRuntime
): Promise<ReconciliationReport> {
	const scan = scanManifests(root);
	const containers = await runtime.listManaged();

	return {
		shards: correlate(
			scan.valid.map((e) => e.manifest),
			containers
		),
		invalidManifests: scan.invalid,
		abandonedTmpDirs: findAbandonedTmpDirs(root, db)
	};
}
