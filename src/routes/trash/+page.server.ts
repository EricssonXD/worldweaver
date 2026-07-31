import { fail } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { listTrash, purgeTrashEntry } from '$lib/server/use-cases/shards/trash';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';

export function load() {
	return { entries: listTrash(resolveRoot()) };
}

export const actions = {
	purge: async ({ request }) => {
		const data = await request.formData();
		const name = String(data.get('name') ?? '');
		const slug = String(data.get('slug') ?? '').trim();
		if (!name) return fail(400, { message: 'Missing trash entry' });
		if (!slug) return fail(400, { message: 'Type the exact shard slug to purge' });
		if (data.get('confirm') !== 'on') {
			return fail(400, { message: 'Confirm the irreversible purge' });
		}

		const root = resolveRoot();
		try {
			const result = await purgeTrashEntry(root, name, slug, new DockerCliRuntime());
			writeAuditEvent(getDatabaseSync(root), 'trash.purged', slug, {
				entryName: result.name
			});
			return { success: true };
		} catch (err) {
			return fail(409, { message: err instanceof Error ? err.message : 'Purge failed' });
		}
	}
};
