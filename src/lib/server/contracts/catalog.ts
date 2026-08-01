export interface CatalogSearchResult {
	projectId: string;
	projectSlug: string;
	title: string;
	description: string;
	versions: string[];
}

export interface CatalogVersion {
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
	getVersions(projectId: string): Promise<CatalogVersion[]>;
	getVersion(versionId: string): Promise<CatalogVersion>;
	getGameVersions(): Promise<string[]>;
}
