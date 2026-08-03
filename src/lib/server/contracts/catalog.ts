export type CatalogPlatform = 'modrinth' | 'curseforge' | 'ftb';

export interface CatalogSearchOptions {
	offset?: number;
	limit?: number;
}

export interface CatalogSearchResult {
	platform?: CatalogPlatform;
	projectId: string;
	projectSlug: string;
	title: string;
	description: string;
	versions: string[];
	iconUrl?: string;
	author?: string;
}

export interface CatalogSearchPage {
	results: CatalogSearchResult[];
	totalHits: number;
	offset: number;
	limit: number;
}

export interface CatalogVersion {
	platform?: CatalogPlatform;
	projectId?: string;
	versionId: string;
	versionNumber: string;
	gameVersions: string[];
	loaders: string[];
	releaseDate: string;
	downloadUrl: string;
	sha256Hash?: string;
}

export interface Catalog {
	readonly name: string;

	search(query: string, limit?: number): Promise<CatalogSearchResult[]>;
	searchPage(query: string, options?: CatalogSearchOptions): Promise<CatalogSearchPage>;
	getVersions(projectId: string): Promise<CatalogVersion[]>;
	getVersion(versionId: string, projectId?: string): Promise<CatalogVersion>;
	getGameVersions(): Promise<string[]>;
}
