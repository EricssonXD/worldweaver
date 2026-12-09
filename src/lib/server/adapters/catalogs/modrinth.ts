import type {
	Catalog,
	CatalogSearchOptions,
	CatalogSearchPage,
	CatalogSearchResult,
	CatalogVersion
} from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';
import { fetchCatalogJson } from './http';

const BASE_URL = process.env.WORLDWEAVER_TEST_MODE === '1'
	? process.env.WORLDWEAVER_MODRINTH_BASE_URL ?? 'https://api.modrinth.com/v2'
	: 'https://api.modrinth.com/v2';

interface ModrinthSearchHit {
	project_id: string;
	slug: string;
	title: string;
	description: string;
	project_type: string;
	versions: string[];
	icon_url?: string | null;
	author?: string;
}

interface ModrinthSearchResponse {
	hits: ModrinthSearchHit[];
	total_hits?: number;
	offset?: number;
	limit?: number;
}

interface ModrinthFile {
	url: string;
	filename: string;
	hashes: { sha1?: string; sha512?: string };
	size: number;
}

interface ModrinthVersion {
	id: string;
	project_id: string;
	version_number: string;
	game_versions: string[];
	loaders: string[];
	date_published: string;
	files: ModrinthFile[];
}

function toSearchResult(hit: ModrinthSearchHit): CatalogSearchResult {
	return {
		installSources: [{ platform: 'modrinth', projectId: hit.project_id, projectSlug: hit.slug }],
		title: hit.title,
		description: hit.description ?? '',
		versions: hit.versions ?? [],
		iconUrl: hit.icon_url ?? undefined,
		author: hit.author
	};
}

function toCatalogVersion(v: ModrinthVersion): CatalogVersion {
	const file = v.files?.[0];
	return {
		platform: 'modrinth',
		// From the payload, not the caller, so callers can verify the version belongs to their project.
		projectId: v.project_id,
		versionId: v.id,
		versionNumber: v.version_number,
		gameVersions: v.game_versions ?? [],
		loaders: v.loaders ?? [],
		releaseDate: v.date_published,
		downloadUrl: file?.url ?? '',
		// ponytail: Modrinth exposes sha1/sha512, not sha256 — keep checksum verification deferred.
		sha256Hash: undefined
	};
}

function isModrinthVersion(value: unknown): value is ModrinthVersion {
	const v = value as ModrinthVersion;
	return (
		typeof v === 'object' &&
		v !== null &&
		typeof v.id === 'string' &&
		typeof v.project_id === 'string' &&
		typeof v.version_number === 'string' &&
		Array.isArray(v.game_versions) &&
		Array.isArray(v.loaders)
	);
}

export class ModrinthCatalog implements Catalog {
	readonly name = 'modrinth';

	async search(query: string, limit = 10): Promise<CatalogSearchResult[]> {
		return (await this.searchPage(query, { limit })).results;
	}

	async searchPage(query: string, options: CatalogSearchOptions = {}): Promise<CatalogSearchPage> {
		if (!query || query.length > 200) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		}

		const offset = Math.max(options.offset ?? 0, 0);
		const limit = Math.min(Math.max(options.limit ?? 12, 1), 100);
		const facets = JSON.stringify([['project_type:modpack']]);
		const params = new URLSearchParams({ query, facets, offset: String(offset), limit: String(limit) });
		const data = await fetchCatalogJson<ModrinthSearchResponse>({
			url: `${BASE_URL}/search?${params}`,
			provider: 'Modrinth'
		});

		if (!data || !Array.isArray(data.hits)) {
			throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth search response is malformed');
		}

		const totalHits = data.total_hits ?? data.hits.length;
		const pageOffset = data.offset ?? offset;
		return {
			results: data.hits.map(toSearchResult),
			totalHits,
			offset: pageOffset,
			limit: data.limit ?? limit,
			hasNextPage: pageOffset + data.hits.length < totalHits
		};
	}

	async getVersions(projectId: string): Promise<CatalogVersion[]> {
		if (!projectId) throw new WorldweaverError('VALIDATION_FAILED', 'Project ID is required');
		const data = await fetchCatalogJson<unknown>({
			url: `${BASE_URL}/project/${encodeURIComponent(projectId)}/version`,
			provider: 'Modrinth'
		});
		if (!Array.isArray(data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth versions response is malformed');
		return data.filter(isModrinthVersion).map(toCatalogVersion);
	}

	async getVersion(versionId: string): Promise<CatalogVersion> {
		if (!versionId) throw new WorldweaverError('VALIDATION_FAILED', 'Version ID is required');
		const data = await fetchCatalogJson<unknown>({
			url: `${BASE_URL}/version/${encodeURIComponent(versionId)}`,
			provider: 'Modrinth'
		});
		if (!isModrinthVersion(data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth version response is malformed');
		return toCatalogVersion(data);
	}

	async getGameVersions(): Promise<string[]> {
		const data = await fetchCatalogJson<unknown>({
			url: `${BASE_URL}/tag/game_version`,
			provider: 'Modrinth'
		});
		if (!Array.isArray(data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth game version response is malformed');
		return data
			.filter((entry): entry is { version?: unknown } => typeof entry === 'object' && entry !== null && !Array.isArray(entry))
			.map((entry) => entry.version)
			.filter((version): version is string => typeof version === 'string');
	}
}
