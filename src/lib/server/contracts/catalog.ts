export type CatalogPlatform = 'modrinth' | 'curseforge' | 'ftb';

export interface CatalogSearchOptions {
	offset?: number;
	limit?: number;
	platform?: CatalogPlatform | 'all';
}

export interface CatalogInstallSource {
	platform: CatalogPlatform;
	projectId: string;
	projectSlug: string;
	url?: string;
}

export interface CatalogSearchResult {
	modpackIndexId?: string;
	modpackIndexUrl?: string;
	installSources: CatalogInstallSource[];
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
	hasNextPage: boolean;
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
	/** Absent when the platform does not say. */
	stable?: boolean;
	/** Withdrawn by the publisher: still describes an installed pack, never an update target. */
	archived?: boolean;
}

export interface Catalog {
	readonly name: string;

	search(query: string, limit?: number): Promise<CatalogSearchResult[]>;
	searchPage(query: string, options?: CatalogSearchOptions): Promise<CatalogSearchPage>;
	getVersions(projectId: string): Promise<CatalogVersion[]>;
	getVersion(versionId: string, projectId?: string): Promise<CatalogVersion>;
	getGameVersions(): Promise<string[]>;
	/** Only for platforms whose manifests store a slug instead of the project ID. */
	resolveProjectId?(slug: string): Promise<string>;
}
