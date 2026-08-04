import type { Catalog, CatalogPlatform, CatalogSearchOptions } from '$lib/server/contracts/catalog';
import type { ModpackDiscoverySource, ModpackSearchPlatform, ModpackSearchProvider, ModpackSearchResponse } from '$lib/server/contracts/modpack-search';
import { WorldweaverError } from '$lib/server/core/errors';

const platforms: CatalogPlatform[] = ['modrinth', 'curseforge', 'ftb'];

type SearchDependencies = {
	primary: ModpackSearchProvider;
	fallbacks: Record<CatalogPlatform, Catalog>;
};

export interface ModpackSearchService {
	search(query: string, options: CatalogSearchOptions & { platform?: ModpackSearchPlatform }): Promise<ModpackSearchResponse>;
}

function requestedPlatforms(platform: ModpackSearchPlatform): CatalogPlatform[] {
	if (platform === 'all') return platforms;
	if (!platforms.includes(platform)) throw new WorldweaverError('VALIDATION_FAILED', 'Unknown catalog platform');
	return [platform];
}

function recoverable(error: unknown): boolean {
	return error instanceof WorldweaverError && (error.code === 'CATALOG_UNAVAILABLE' || error.code === 'CATALOG_RESPONSE_INVALID');
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : 'Catalog unavailable';
}

export function createModpackSearchService(dependencies: SearchDependencies): ModpackSearchService {
	return {
		async search(query, options = {}): Promise<ModpackSearchResponse> {
			const normalizedQuery = query.trim();
			if (!normalizedQuery || normalizedQuery.length > 200) {
				throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
			}
			const platform = options.platform ?? 'all';
			const selected = requestedPlatforms(platform);
			const searchOptions = { ...options, platform };

			try {
				const page = await dependencies.primary.searchPage(normalizedQuery, searchOptions);
				return { ...page, discoverySource: 'modpack-index', errors: {} } satisfies ModpackSearchResponse;
			} catch (error) {
				if (!recoverable(error)) throw error;
			}

			const settled = await Promise.allSettled(selected.map((item) => dependencies.fallbacks[item].searchPage(normalizedQuery, searchOptions)));
			const pages = settled.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<Catalog['searchPage']>>> => result.status === 'fulfilled');
		const errors: Partial<Record<CatalogPlatform, string>> = {};
		settled.forEach((result, index) => {
			if (result.status === 'rejected') errors[selected[index]] = errorMessage(result.reason);
		});
		if (!pages.length) {
			throw new WorldweaverError('CATALOG_UNAVAILABLE', 'Modpack search is currently unavailable', { providers: Object.keys(errors) });
		}

		const results = pages.flatMap((result) => result.value.results);
		const totalHits = pages.reduce((total, result) => total + result.value.totalHits, 0);
		return {
			results,
			totalHits,
			offset: options.offset ?? 0,
			limit: options.limit ?? 12,
			hasNextPage: pages.some((result) => result.value.hasNextPage),
			discoverySource: 'provider-fallback' satisfies ModpackDiscoverySource,
			errors
		};
	}
	};
}
