import { json } from '@sveltejs/kit';
import { getAppServices } from '$lib/server/composition';
import type { ModpackSearchPlatform } from '$lib/server/contracts/modpack-search';
import { WorldweaverError } from '$lib/server/core/errors';

export async function GET({ url }) {
	const q = url.searchParams.get('q')?.trim() ?? '';
	const platform = (url.searchParams.get('platform') ?? 'all') as ModpackSearchPlatform;
	const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
	const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 12) || 12, 1), 50);

	try {
		const result = await getAppServices().modpackSearch.search(q, { platform, offset, limit });
		return json(result);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: err.code === 'VALIDATION_FAILED' ? 400 : 502 });
		}
		throw err;
	}
}
