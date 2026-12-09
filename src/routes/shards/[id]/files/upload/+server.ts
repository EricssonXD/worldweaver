import { json } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { dataDirPath } from '$lib/server/core/shard';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { activeShardWorkerOperation, shardBusyMessage } from '$lib/server/adapters/persistence/operation-store';
import { saveShardDataStream } from '$lib/server/use-cases/shards/files';
import { WorldweaverError } from '$lib/server/core/errors';
import { getAppServices } from '$lib/server/composition';

/** BODY_SIZE_LIMIT (16M in the shipped compose) normally rejects larger requests first. */
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

export async function POST({ params, request }) {
	const root = resolveRoot();
	const entry = scanManifests(root).valid.find((item) => item.manifest.id === params.id);
	if (!entry) return json({ message: 'Shard not found' }, { status: 404 });
	try {
		getAppServices().mutationLocks.assertAvailable(entry.manifest.id);
	} catch (err) {
		if (err instanceof WorldweaverError && err.code === 'SHARD_BUSY') return json({ code: 'SHARD_BUSY', message: 'Shard is busy while an import is being applied' }, { status: 409 });
		throw err;
	}
	const busy = activeShardWorkerOperation(getDatabaseSync(root), entry.manifest.id);
	if (busy) return json({ code: 'SHARD_BUSY', message: shardBusyMessage(busy) }, { status: 409 });

	const form = await request.formData();
	const path = String(form.get('path') ?? '');
	const file = form.get('file');
	if (!(file instanceof File)) return json({ message: 'File is required' }, { status: 400 });

	try {
		// Temp file (O_EXCL|O_NOFOLLOW) + hard link: a partial upload never appears at `path`.
		await saveShardDataStream(dataDirPath(entry.shardRoot), path, file.stream(), MAX_UPLOAD_BYTES);
		writeAuditEvent(getDatabaseSync(root), 'shard.file.upload', entry.manifest.slug, { shardId: entry.manifest.id, path });
		return json({ success: true, path });
	} catch (err) {
		if (err instanceof WorldweaverError) return json({ message: err.message }, { status: 400 });
		throw err;
	}
}
