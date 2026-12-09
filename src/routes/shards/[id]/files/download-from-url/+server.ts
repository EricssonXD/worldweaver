import { json } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { scanManifests } from '$lib/server/adapters/filesystem/manifest-repo';
import { dataDirPath } from '$lib/server/core/shard';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { writeAuditEvent } from '$lib/server/adapters/persistence/audit-store';
import { activeShardWorkerOperation, shardBusyMessage } from '$lib/server/adapters/persistence/operation-store';
import { saveShardDataStream } from '$lib/server/use-cases/shards/files';
import { fetchPublicUrl } from '$lib/server/adapters/network/public-http';
import { WorldweaverError } from '$lib/server/core/errors';
import { getAppServices } from '$lib/server/composition';

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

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

	const body = request.headers.get('content-type')?.includes('application/json')
		? await request.json() as { url?: string; path?: string }
		: Object.fromEntries((await request.formData()).entries()) as { url?: string; path?: string };
	if (!body.url || !body.path) return json({ message: 'url and path are required' }, { status: 400 });
	let url: URL;
	try {
		url = new URL(body.url);
		if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP(S) URLs are allowed');
	} catch {
		return json({ message: 'A valid HTTP(S) URL is required' }, { status: 400 });
	}

	try {
		// One deadline covers the response headers and the whole body stream.
		const response = await fetchPublicUrl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
		if (!response.ok || !response.body) {
			await response.body?.cancel();
			return json({ message: `Download failed: ${response.status}` }, { status: 400 });
		}
		await saveShardDataStream(dataDirPath(entry.shardRoot), body.path, response.body, MAX_DOWNLOAD_BYTES);
		writeAuditEvent(getDatabaseSync(root), 'shard.file.download_from_url', entry.manifest.slug, { shardId: entry.manifest.id, path: body.path, url: url.toString() });
		return json({ success: true, path: body.path });
	} catch (err) {
		if (err instanceof WorldweaverError) return json({ message: err.message }, { status: 400 });
		if (err instanceof Error && err.name === 'TimeoutError') return json({ message: 'Download timed out' }, { status: 400 });
		if (err instanceof TypeError) return json({ message: `Download failed: ${err.message}` }, { status: 400 });
		throw err;
	}
}
