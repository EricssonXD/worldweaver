import type { Database } from 'bun:sqlite';
import { readdirSync, existsSync, lstatSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import type { ContainerObservation } from '$lib/server/core/runtime-state';
import { scanManifests, type InvalidManifestEntry } from '$lib/server/adapters/filesystem/manifest-repo';
import { getOperation, hasRunningOperation } from '$lib/server/adapters/persistence/operation-store';
import { correlate, type ShardReconciliation } from '$lib/server/core/reconcile';
import { assertInside } from '$lib/server/adapters/filesystem/path-guard';

export interface ReconciliationReport {
	shards: ShardReconciliation;
	/** Managed containers captured during reconciliation for overview status/metrics. */
	containers: ContainerObservation[];
	invalidManifests: InvalidManifestEntry[];
	/** `<root>/tmp/<operation-id>` workspaces whose operation is no longer active. */
	abandonedTmpDirs: string[];
}

/** True if an import session still owns this workspace for staging or recovery. */
function isOwnedByImport(db: Database, workspace: string): boolean {
	try {
		return !!db.query(`SELECT 1 FROM import_sessions s
			LEFT JOIN import_recovery r ON r.session_id = s.id
			WHERE s.staging_path = ? OR s.staging_path LIKE ?
			OR r.previous_tree_path = ? OR r.previous_tree_path LIKE ?
			OR r.staged_tree_path = ? OR r.staged_tree_path LIKE ? LIMIT 1`).get(
			workspace, workspace + '/%', workspace, workspace + '/%', workspace, workspace + '/%'
		);
	} catch {
		// Older/test schemas may not have U2 tables yet.
		return false;
	}
}

/** Tmp workspaces under <root>/tmp/<operation-id> whose operation is no longer active. */
function findAbandonedTmpDirs(root: string, db: Database): string[] {
	const tmpRoot = join(root, 'tmp');
	if (!existsSync(tmpRoot)) return [];

	const abandoned: string[] = [];
	for (const entry of readdirSync(tmpRoot, { withFileTypes: true })) {
		// Only operation workspaces are safe for generic cleanup. Named roots such
		// as `imports` have their own lifecycle and must not be deleted here.
		if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/i.test(entry.name)) continue;
		const workspace = join(tmpRoot, entry.name);
		// Import sessions own their staging/recovery paths across restarts.
		if (isOwnedByImport(db, workspace)) continue;
		const op = getOperation(db, entry.name);
		if (!op || (op.status !== 'queued' && op.status !== 'running')) {
			abandoned.push(workspace);
		}
	}
	return abandoned;
}

/** Remove a container only if a fresh scan still classifies it as orphaned. */
export async function removeOrphanedContainer(
	root: string,
	db: Database,
	runtime: ContainerRuntime,
	containerName: string
): Promise<void> {
	if (hasRunningOperation(db)) throw new Error('Cannot clean up while an operation is running');
	const report = await reconcileShards(root, db, runtime);
	if (!report.shards.orphaned.some((entry) => entry.containerName === containerName)) {
		throw new Error('Container is no longer an orphaned Worldweaver container');
	}
	await runtime.removeContainer(containerName);
}

/** Delete one abandoned operation workspace after rechecking operation state. */
export function removeAbandonedTmpDir(root: string, db: Database, directoryName: string): void {
	if (hasRunningOperation(db)) throw new Error('Cannot clean up while an operation is running');
	if (basename(directoryName) !== directoryName || !/^[0-9a-f-]{36}$/i.test(directoryName)) {
		throw new Error('Invalid temporary directory');
	}

	const tmpRoot = join(root, 'tmp');
	const path = assertInside(tmpRoot, join(tmpRoot, directoryName));
	const operation = getOperation(db, directoryName);
	if (!existsSync(path) || !lstatSync(path).isDirectory() || operation?.status === 'running' || operation?.status === 'queued' || isOwnedByImport(db, path)) {
		throw new Error('Temporary directory is not abandoned');
	}
	rmSync(path, { recursive: true, force: true });
}

/**
 * Clean only stale resources that are unambiguously owned by this root.
 * Unmatched containers are report-only: the managed label is daemon-wide, so a
 * second root, test root, or unreadable manifest would make live shards look
 * orphaned. Operators remove them explicitly via removeOrphanedContainer.
 */
export async function autoCleanupReconciliation(
	root: string,
	db: Database,
	runtime: ContainerRuntime
): Promise<void> {
	// A queued/running operation may be between writing its manifest and creating
	// its container. Do not race it; the next startup/page will retry cleanup.
	if (hasRunningOperation(db)) return;

	const report = await reconcileShards(root, db, runtime);
	for (const orphan of report.shards.orphaned) {
		console.warn(`[reconcile] unmatched managed container left in place: ${orphan.containerName}`);
	}
	for (const directory of report.abandonedTmpDirs) {
		removeAbandonedTmpDir(root, db, basename(directory));
	}
}

/**
 * Produce the reconciliation report: manifests correlated with labeled
 * containers, plus invalid manifests and abandoned tmp workspaces.
 *
 * Read-only — callers that want mutation must explicitly use autoCleanupReconciliation.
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
		containers,
		invalidManifests: scan.invalid,
		abandonedTmpDirs: findAbandonedTmpDirs(root, db)
	};
}
