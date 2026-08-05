import type {
	Catalog,
	CatalogSearchOptions,
	CatalogSearchPage,
	CatalogSearchResult,
	CatalogVersion
} from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getSettings } from '$lib/server/adapters/persistence/settings-store';
import { fetchCatalogJson } from './http';

const BASE_URL = process.env.WORLDWEAVER_TEST_MODE === '1'
	? process.env.WORLDWEAVER_CURSEFORGE_BASE_URL ?? 'https://api.curseforge.com/v1'
	: 'https://api.curseforge.com/v1';
const MINECRAFT_GAME_ID = 432;
const MODPACK_CLASS_ID = 4471;

interface CurseForgeHit {
	id: number;
	slug: string;
	name: string;
	summary?: string;
	logo?: { url?: string };
	authors?: { name?: string }[];
	latestFilesIndexes?: { gameVersion?: string }[];
}

interface CurseForgeSearchResponse {
	data: CurseForgeHit[];
	pagination?: { index?: number; pageSize?: number; totalCount?: number };
}

interface CurseForgeFile {
	id: number;
	displayName?: string;
	fileName?: string;
	releaseType?: number;
	gameVersions?: string[];
	modLoaderType?: number;
	fileDate?: string;
	downloadUrl?: string | null;
}

interface CurseForgeFilesResponse {
	data: CurseForgeFile[];
}

interface CurseForgeFileResponse {
	data: CurseForgeFile;
}

function apiKey(): string {
	const key = getSettings(getDatabaseSync()).curseforge_api_key?.trim() || process.env.CF_API_KEY;
	if (!key) {
		throw new WorldweaverError('CATALOG_UNAVAILABLE', 'CurseForge search requires CF_API_KEY', {
			configured: false,
			platform: 'curseforge'
		});
	}
	return key;
}

function toSearchResult(hit: CurseForgeHit): CatalogSearchResult {
	return {
		installSources: [{ platform: 'curseforge', projectId: String(hit.id), projectSlug: hit.slug }],
		title: hit.name,
		description: hit.summary ?? '',
		versions: [...new Set((hit.latestFilesIndexes ?? []).map((file) => file.gameVersion).filter(Boolean) as string[])],
		iconUrl: hit.logo?.url,
		author: hit.authors?.[0]?.name
	};
}

function toVersion(file: CurseForgeFile, projectId: string): CatalogVersion {
	return {
		platform: 'curseforge',
		projectId,
		versionId: String(file.id),
		versionNumber: file.displayName || file.fileName || String(file.id),
		gameVersions: file.gameVersions ?? [],
		loaders: file.modLoaderType ? [String(file.modLoaderType)] : [],
		releaseDate: file.fileDate ?? '',
		downloadUrl: file.downloadUrl ?? ''
	};
}

export class CurseForgeCatalog implements Catalog {
	readonly name = 'curseforge';

	async search(query: string, limit = 10): Promise<CatalogSearchResult[]> {
		return (await this.searchPage(query, { limit })).results;
	}

	async searchPage(query: string, options: CatalogSearchOptions = {}): Promise<CatalogSearchPage> {
		if (!query || query.length > 200) throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		const offset = Math.max(options.offset ?? 0, 0);
		const limit = Math.min(Math.max(options.limit ?? 12, 1), 50);
		const params = new URLSearchParams({
			gameId: String(MINECRAFT_GAME_ID),
			classId: String(MODPACK_CLASS_ID),
			searchFilter: query,
			index: String(offset),
			pageSize: String(limit)
		});
		const data = await fetchCatalogJson<CurseForgeSearchResponse>({
			url: `${BASE_URL}/mods/search?${params}`,
			headers: { 'x-api-key': apiKey() },
			provider: 'CurseForge'
		});
		if (!data || !Array.isArray(data.data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge search response is malformed');
		const pageOffset = data.pagination?.index ?? offset;
		const pageLimit = data.pagination?.pageSize ?? limit;
		const totalHits = data.pagination?.totalCount ?? data.data.length;
		return {
			results: data.data.map(toSearchResult),
			totalHits,
			offset: pageOffset,
			limit: pageLimit,
			hasNextPage: pageOffset + data.data.length < totalHits
		};
	}

	async getVersions(projectId: string): Promise<CatalogVersion[]> {
		if (!projectId) throw new WorldweaverError('VALIDATION_FAILED', 'CurseForge project ID is required');
		const data = await fetchCatalogJson<CurseForgeFilesResponse>({
			url: `${BASE_URL}/mods/${encodeURIComponent(projectId)}/files?pageSize=50&index=0`,
			headers: { 'x-api-key': apiKey() },
			provider: 'CurseForge'
		});
		if (!data || !Array.isArray(data.data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge versions response is malformed');
		return data.data.map((file) => toVersion(file, projectId));
	}

	async getVersion(versionId: string, projectId?: string): Promise<CatalogVersion> {
		if (!versionId || !projectId) throw new WorldweaverError('VALIDATION_FAILED', 'CurseForge project and version IDs are required');
		const response = await fetchCatalogJson<CurseForgeFileResponse>({
			url: `${BASE_URL}/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(versionId)}`,
			headers: { 'x-api-key': apiKey() },
			provider: 'CurseForge'
		});
		if (!response?.data || typeof response.data.id !== 'number') throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge version response is malformed');
		return toVersion(response.data, projectId);
	}

	async getGameVersions(): Promise<string[]> {
		return [];
	}
}
