import { readdirSync, lstatSync, rmSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { ContainerRuntime } from '$lib/server/contracts/container-runtime';
import { MANAGED_LABELS } from '$lib/server/core/reconcile';
import { WorldweaverError } from '$lib/server/core/errors';

export interface TrashEntry {
	name: string;
	path: string;
	shardId: string | null;
	slug: string | null;
	deletedAt: string | null;
}

/** Trash dir names are `<timestamp>-<shard-id>-<slug>` (see delete-shard handler). */
const TRASH_NAME_PATTERN = /^(\d+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(.+)$/;

export function parseTrashName(name: string): { shardId: string | null; slug: string | null } {
	const match = TRASH_NAME_PATTERN.exec(name);
	return { shardId: match?.[2] ?? null, slug: match?.[3] ?? null };
}

export function listTrash(root: string): TrashEntry[] {
	const trashDir = join(root, 'trash');
	if (!existsSync(trashDir)) return [];

	return readdirSync(trashDir, { withFileTypes: true })
		.filter((e) => e.isDirectory())
		.map((e) => {
			const { shardId, slug } = parseTrashName(e.name);
			const match = TRASH_NAME_PATTERN.exec(e.name);
			return {
				name: e.name,
				path: join(trashDir, e.name),
				shardId,
				slug,
				deletedAt: match ? new Date(Number(match[1])).toISOString() : null
			};
		})
		.sort((a, b) => (a.deletedAt ?? '').localeCompare(b.deletedAt ?? ''));
}

/**
 * Permanently remove one trash entry. Owner-controlled only: requires the
 * exact slug and an explicit confirmation, and refuses entries that escape
 * the trash dir, are symlinks, or still have a live container by shard id.
 */
export async function purgeTrashEntry(
	root: string,
	entryName: string,
	expectedSlug: string,
	runtime: ContainerRuntime
): Promise<{ removed: boolean; name: string }> {
	const trashDir = join(root, 'trash');
	const entryPath = join(trashDir, entryName);

	const resolved = resolve(entryPath);
	if (resolved !== entryPath || !resolved.startsWith(trashDir + sep)) {
		throw new WorldweaverError('PATH_OUTSIDE_ROOT', `Refusing to purge a path outside trash: ${entryPath}`);
	}
	if (!existsSync(entryPath)) {
		throw new WorldweaverError('TRASH_ENTRY_NOT_FOUND', 'Trash entry not found');
	}
	if (lstatSync(entryPath).isSymbolicLink()) {
		throw new WorldweaverError('TRASH_ENTRY_SYMLINK', 'Refusing to purge a symlinked trash entry');
	}

	const { shardId, slug } = parseTrashName(entryName);
	if (slug !== expectedSlug) {
		throw new WorldweaverError('TRASH_SLUG_MISMATCH', 'Type the exact shard slug to purge');
	}

	if (shardId) {
		const containers = await runtime.listManaged();
		if (containers.some((c) => c.labels[MANAGED_LABELS.shardId] === shardId)) {
			throw new WorldweaverError(
				'TRASH_ENTRY_ACTIVE',
				`A container for shard ${shardId} still exists; remove it before purging`
			);
		}
	}

	rmSync(entryPath, { recursive: true, force: true });
	return { removed: true, name: entryName };
}
