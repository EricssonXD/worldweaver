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
	? process.env.WORLDWEAVER_FTB_BASE_URL ?? 'https://api.modpacks.ch/public'
	: 'https://api.modpacks.ch/public';

interface FtbArt { type?: string; url?: string }
interface FtbAuthor { name?: string }
interface FtbTarget { name?: string; version?: string; type?: string }
interface FtbVersion {
	id: number;
	name: string;
	type?: string;
	released?: number;
	targets?: FtbTarget[];
}
interface FtbPack {
	id: number;
	name: string;
	synopsis?: string;
	art?: FtbArt[];
	authors?: FtbAuthor[];
	tags?: { name?: string }[];
	versions?: FtbVersion[];
}
interface FtbSearchResponse {
	packs?: (number | FtbPack)[];
	total?: number;
	limit?: number;
	status?: string;
	message?: string;
}

function artUrl(art: FtbArt[] | undefined): string | undefined {
	return art?.find((item) => item.type === 'square')?.url ?? art?.[0]?.url;
}

function toSearchResult(pack: FtbPack): CatalogSearchResult {
	return {
		installSources: [{ platform: 'ftb', projectId: String(pack.id), projectSlug: String(pack.id) }],
		title: pack.name,
		description: pack.synopsis ?? '',
		versions: pack.tags?.map((tag) => tag.name).filter(Boolean) as string[] ?? [],
		iconUrl: artUrl(pack.art),
		author: pack.authors?.[0]?.name
	};
}

function toVersion(version: FtbVersion, projectId: string): CatalogVersion {
	const type = version.type?.toLowerCase();
	return {
		platform: 'ftb',
		projectId,
		versionId: String(version.id),
		versionNumber: version.name,
		gameVersions: version.targets?.filter((target) => target.name === 'minecraft').map((target) => target.version).filter(Boolean) as string[] ?? [],
		loaders: version.targets?.filter((target) => target.type === 'modloader').map((target) => target.name).filter(Boolean) as string[] ?? [],
		releaseDate: version.released ? new Date(version.released * 1000).toISOString() : '',
		downloadUrl: '',
		// An archived version no longer says which channel it came from.
		stable: type && type !== 'archived' ? type === 'release' : undefined,
		archived: type === 'archived' || undefined
	};
}

export class FtbCatalog implements Catalog {
	readonly name = 'ftb';

	async search(query: string, limit = 10): Promise<CatalogSearchResult[]> {
		return (await this.searchPage(query, { limit })).results;
	}

	async searchPage(query: string, options: CatalogSearchOptions = {}): Promise<CatalogSearchPage> {
		if (!query || query.length > 200) throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		const limit = Math.min(Math.max(options.limit ?? 12, 1), 50);
		const params = new URLSearchParams({ term: query });
		const data = await fetchCatalogJson< FtbSearchResponse >({
			url: `${BASE_URL}/modpack/search/${limit}/detailed?${params}`,
			provider: 'FTB'
		});
		if (data?.status === 'error' && data.message === 'No matching packs.') {
			return { results: [], totalHits: 0, offset: 0, limit, hasNextPage: false };
		}
		if (!data || !Array.isArray(data.packs)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'FTB search response is malformed');

		const packs = data.packs.filter((pack): pack is FtbPack => typeof pack === 'object' && pack !== null);
		return {
			results: packs.map(toSearchResult),
			// ponytail: the public FTB search API has no offset; don't expose a fake next page.
			totalHits: packs.length,
			offset: 0,
			limit: data.limit ?? limit,
			hasNextPage: false
		};
	}

	async getVersions(projectId: string): Promise<CatalogVersion[]> {
		if (!projectId) throw new WorldweaverError('VALIDATION_FAILED', 'FTB modpack ID is required');
		const data = await fetchCatalogJson<FtbPack>({
			url: `${BASE_URL}/ftb/${encodeURIComponent(projectId)}`,
			provider: 'FTB'
		});
		if (!data || !Array.isArray(data.versions)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'FTB versions response is malformed');
		return data.versions.map((version) => toVersion(version, projectId));
	}

	async getVersion(versionId: string, projectId?: string): Promise<CatalogVersion> {
		if (!versionId || !projectId) throw new WorldweaverError('VALIDATION_FAILED', 'FTB modpack and version IDs are required');
		const version = (await this.getVersions(projectId)).find((item) => item.versionId === versionId);
		if (!version) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'FTB version does not belong to the selected modpack');
		return version;
	}

	async getGameVersions(): Promise<string[]> {
		return [];
	}
}
