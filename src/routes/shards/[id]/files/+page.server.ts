import { error, fail } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { activeShardWorkerOperation, shardBusyMessage } from '$lib/server/adapters/persistence/operation-store';
import { dataDirPath } from '$lib/server/core/shard';
import {
	copyShardDataEntries,
	copyShardDataEntry,
	createShardDataEntry,
	deleteShardDataEntries,
	deleteShardDataEntry,
	listShardDataDir,
	moveShardDataEntries,
	moveShardDataEntry,
	searchShardDataDir,
	renameShardDataEntry,
	writeShardDataFile
} from '$lib/server/use-cases/shards/files';
import { WorldweaverError } from '$lib/server/core/errors';
import { getAppServices } from '$lib/server/composition';

function findShard(id: string) {
	const root = resolveRoot();
	return { root, entry: scanManifests(root).valid.find(e => e.manifest.id === id) };
}

function formValue(data: FormData, name: string): string {
	return String(data.get(name) ?? '');
}

function audit(root: string, slug: string, operation: string, details: Record<string, unknown>) {
	writeAuditEvent(getDatabaseSync(root), operation, slug, details);
}

function mutationBlocked(shardId: string): ReturnType<typeof fail> | null {
	try {
		getAppServices().mutationLocks.assertAvailable(shardId);
		const busy = activeShardWorkerOperation(getDatabaseSync(resolveRoot()), shardId);
		return busy ? fail(409, { message: shardBusyMessage(busy) }) : null;
	} catch (err) {
		if (err instanceof WorldweaverError && err.code === 'SHARD_BUSY') {
			return fail(409, { message: 'Shard is busy while an import is being applied' });
		}
		throw err;
	}
}

export async function load({ params, url }) {
	const { root, entry } = findShard(params.id);
	if (!entry) error(404, 'Shard not found');

	try {
		const dataDir = dataDirPath(entry.shardRoot);
		const query = (url.searchParams.get('q') ?? '').trim();
		const path = url.searchParams.get('path') ?? '';
		return {
			shard: {
				id: entry.manifest.id,
				slug: entry.manifest.slug,
				displayName: entry.manifest.displayName
			},
			listing: query ? null : listShardDataDir(dataDir, path),
			search: query ? { query, path, results: searchShardDataDir(dataDir, query, { path }) } : null
		};
	} catch (err) {
		if (err instanceof WorldweaverError) error(400, err.message);
		throw err;
	}
}

export const actions = {
	createFile: async ({ params, request }) => mutateFile({ params, request, operation: 'createFile' }),
	createDirectory: async ({ params, request }) => mutateFile({ params, request, operation: 'createDirectory' }),
	delete: async ({ params, request }) => mutateFile({ params, request, operation: 'delete' }),
	copy: async ({ params, request }) => mutateFile({ params, request, operation: 'copy' }),
	move: async ({ params, request }) => mutateFile({ params, request, operation: 'move' }),
	edit: async ({ params, request }) => mutateFile({ params, request, operation: 'edit' }),
	rename: async ({ params, request }) => {
		const { root, entry } = findShard(params.id);
		if (!entry) return fail(404, { message: 'Shard not found' });
		const blocked = mutationBlocked(entry.manifest.id);
		if (blocked) return blocked;

		const data = await request.formData();
		const dirPath = String(data.get('path') ?? '');
		const name = String(data.get('name') ?? '');
		const newName = String(data.get('newName') ?? '');

		try {
			renameShardDataEntry(dataDirPath(entry.shardRoot), dirPath, name, newName);
		} catch (err) {
			if (err instanceof WorldweaverError) return fail(400, { message: err.message });
			throw err;
		}

		const from = dirPath ? `${dirPath}/${name}` : name;
		const to = dirPath ? `${dirPath}/${newName}` : newName;
		audit(root, entry.manifest.slug, 'shard.file.rename', {
			shardId: entry.manifest.id,
			from,
			to
		});
		return { success: true, from, to };
	}
};

async function mutateFile({
	params,
	request,
	operation
}: {
	params: { id: string };
	request: Request;
	operation: 'createFile' | 'createDirectory' | 'delete' | 'copy' | 'move' | 'edit';
}) {
	const { root, entry } = findShard(params.id);
	if (!entry) return fail(404, { message: 'Shard not found' });
	const blocked = mutationBlocked(entry.manifest.id);
	if (blocked) return blocked;
	const data = await request.formData();
	const submittedPaths = data.getAll('path').map(String).filter(Boolean);
	const directory = formValue(data, 'directory');
	const name = formValue(data, 'name');
	const path = operation === 'createFile' || operation === 'createDirectory'
		? (name ? (directory ? `${directory}/${name}` : name) : formValue(data, 'path'))
		: formValue(data, 'path');
	const paths = submittedPaths.length ? submittedPaths : path ? [path] : [];
	const dataDir = dataDirPath(entry.shardRoot);
	try {
		if (operation === 'createFile') createShardDataEntry(dataDir, path);
		if (operation === 'createDirectory') createShardDataEntry(dataDir, path, true);
		if (operation === 'delete') {
			if (paths.length > 1) deleteShardDataEntries(dataDir, paths);
			else deleteShardDataEntry(dataDir, path);
		}
		if (operation === 'copy') {
			if (data.has('destinationDir')) copyShardDataEntries(dataDir, paths, formValue(data, 'destinationDir'));
			else copyShardDataEntry(dataDir, path, formValue(data, 'destination'));
		}
		if (operation === 'move') {
			if (data.has('destinationDir')) moveShardDataEntries(dataDir, paths, formValue(data, 'destinationDir'));
			else moveShardDataEntry(dataDir, path, formValue(data, 'destination'));
		}
		if (operation === 'edit') writeShardDataFile(dataDir, path, formValue(data, 'content'));
	} catch (err) {
		if (err instanceof WorldweaverError) return fail(400, { message: err.message });
		throw err;
	}
	audit(root, entry.manifest.slug, `shard.file.${operation}`, {
		shardId: entry.manifest.id,
		...(paths.length > 1 ? { paths } : { path }),
		...(data.has('destinationDir') ? { destinationDir: formValue(data, 'destinationDir') } : {}),
		...(data.has('destination') ? { destination: formValue(data, 'destination') } : {})
	});
	return { success: true };
}
