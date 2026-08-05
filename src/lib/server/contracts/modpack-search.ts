import type { CatalogInstallSource, CatalogPlatform, CatalogSearchOptions, CatalogSearchPage } from './catalog';

export type ModpackSearchPlatform = CatalogPlatform | 'all';
export type ModpackDiscoverySource = 'modpack-index' | 'provider-fallback';

export interface ModpackSearchRequest extends CatalogSearchOptions {
	platform: ModpackSearchPlatform;
}

export interface ModpackSearchResponse extends CatalogSearchPage {
	discoverySource: ModpackDiscoverySource;
	errors: Partial<Record<CatalogPlatform, string>>;
}

export interface ModpackSearchProvider {
	searchPage(query: string, options?: CatalogSearchOptions): Promise<CatalogSearchPage>;
}

export type { CatalogInstallSource };
