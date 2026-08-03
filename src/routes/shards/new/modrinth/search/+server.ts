import { json } from '@sveltejs/kit';
import { getAppServices } from '$lib/server/composition';
import type { CatalogPlatform, CatalogSearchPage } from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';

const platforms: CatalogPlatform[] = ['modrinth', 'curseforge', 'ftb'];

function requestedPlatforms(value: string | null): CatalogPlatform[] {
	if (!value || value === 'all') return platforms;
	if (!platforms.includes(value as CatalogPlatform)) throw new WorldweaverError('VALIDATION_FAILED', 'Unknown catalog platform');
	return [value as CatalogPlatform];
}

export async function GET({ url }) {
	const q = url.searchParams.get('q')?.trim() ?? '';
	const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
	const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 12) || 12, 1), 50);

	try {
		if (!q) throw new WorldweaverError('VALIDATION_FAILED', 'Search query is required');
		const selected = requestedPlatforms(url.searchParams.get('platform'));
		const catalogs = getAppServices().catalogs;
		const settled = await Promise.allSettled(
			selected.map((platform) => catalogs[platform].searchPage(q, { offset, limit }))
		);
		const pages: CatalogSearchPage[] = [];
		const errors: Record<string, string> = {};
		settled.forEach((result, index) => {
			const platform = selected[index];
			if (result.status === 'fulfilled') pages.push(result.value);
			else errors[platform] = result.reason instanceof Error ? result.reason.message : 'Catalog unavailable';
		});

		return json({
			results: pages.flatMap((page) => page.results),
			totalHits: pages.reduce((sum, page) => sum + page.totalHits, 0),
			offset,
			limit,
			errors
		});
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: err.code === 'VALIDATION_FAILED' ? 400 : 502 });
		}
		throw err;
	}
}
