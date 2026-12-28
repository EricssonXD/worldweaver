import type {
	Catalog,
	CatalogSearchOptions,
	CatalogSearchPage,
	CatalogSearchResult,
	CatalogVersion
} from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';
import { readCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { fetchCatalogJson } from './http';
import type { ModArtifact, ModCatalog } from '$lib/server/contracts/mod-catalog';
import type { PackCompatibility } from '$lib/server/core/extra-mods';
import { isDownloadableMod } from './mod-artifact';

const BASE_URL = process.env.WORLDWEAVER_TEST_MODE === '1'
	? process.env.WORLDWEAVER_CURSEFORGE_BASE_URL ?? 'https://api.curseforge.com/v1'
	: 'https://api.curseforge.com/v1';
const MINECRAFT_GAME_ID = 432;
const MODPACK_CLASS_ID = 4471;
const MOD_CLASS_ID = 6;
const LOADERS = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };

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
	modId?: number;
	fileLength?: number;
	isAvailable?: boolean;
	isServerPack?: boolean;
	hashes?: { algo: number; value: string }[];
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
	const key = readCurseforgeApiKey();
	if (!key) {
		throw new WorldweaverError('CATALOG_UNAVAILABLE', 'CurseForge API key is not configured', {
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
	// CurseForge mixes Minecraft versions, loader names and "Client"/"Server" in one unordered list.
	const tags = file.gameVersions ?? [];
	const names = tags.map((tag) => tag.toLowerCase());
	return {
		platform: 'curseforge',
		projectId,
		versionId: String(file.id),
		versionNumber: file.displayName || file.fileName || String(file.id),
		gameVersions: tags.filter((tag) => /^\d/.test(tag)),
		loaders: Object.entries(LOADERS).filter(([name, id]) => names.includes(name) || file.modLoaderType === id).map(([name]) => name),
		releaseDate: file.fileDate ?? '',
		downloadUrl: file.downloadUrl ?? '',
		stable: file.releaseType ? file.releaseType === 1 : undefined
	};
}

function modArtifact(file: CurseForgeFile | undefined, project: string, pack: PackCompatibility): ModArtifact | null {
	if (!file || file.isAvailable === false || String(file.modId) !== project || !Array.isArray(file.gameVersions) || !file.gameVersions.includes(pack.minecraft) ||
		(file.modLoaderType !== LOADERS[pack.loader] && !file.gameVersions.some((name) => typeof name === 'string' && name.toLowerCase() === pack.loader))) return null;
	const artifact: ModArtifact = {
		id: String(file.id), label: file.displayName || file.fileName || String(file.id), filename: file.fileName ?? '', size: file.fileLength ?? 0,
		url: file.downloadUrl ?? '', algorithm: 'sha1', hash: (Array.isArray(file.hashes) ? file.hashes.find((hash) => hash?.algo === 1)?.value : null) ?? '',
		stable: file.releaseType === 1, date: file.fileDate
	};
	return Number.isSafeInteger(file.id) && isDownloadableMod(artifact, 'curseforge') ? artifact : null;
}

export class CurseForgeCatalog implements Catalog, ModCatalog {
	readonly name = 'curseforge';

	async search(query: string, limit = 10): Promise<CatalogSearchResult[]> {
		return (await this.searchPage(query, { limit })).results;
	}

	async searchPage(query: string, options: CatalogSearchOptions = {}): Promise<CatalogSearchPage> {
		return this.searchProjects(query, options);
	}

	async searchMods(query: string, pack: PackCompatibility): Promise<CatalogSearchResult[]> {
		return (await this.searchProjects(query, { limit: 12 }, pack)).results;
	}

	private async searchProjects(query: string, options: CatalogSearchOptions, pack?: PackCompatibility): Promise<CatalogSearchPage> {
		if (!query || query.length > 200) throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		const offset = Math.max(options.offset ?? 0, 0);
		const limit = Math.min(Math.max(options.limit ?? 12, 1), 50);
		const params = new URLSearchParams({
			gameId: String(MINECRAFT_GAME_ID),
			classId: String(pack ? MOD_CLASS_ID : MODPACK_CLASS_ID),
			...(pack ? { gameVersion: pack.minecraft, modLoaderType: String(LOADERS[pack.loader]) } : {}),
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
			results: (pack ? data.data.slice(0, limit) : data.data).map(toSearchResult),
			totalHits,
			offset: pageOffset,
			limit: pageLimit,
			hasNextPage: pageOffset + data.data.length < totalHits
		};
	}

	private async modRequest<T>(path: string): Promise<T> {
		return fetchCatalogJson<T>({ url: `${BASE_URL}/mods/${path}`, headers: { 'x-api-key': apiKey() }, provider: 'CurseForge' });
	}

	private async assertModProject(project: string): Promise<void> {
		const result = await this.modRequest<{ data?: { id: number; classId: number; gameId: number } }>(encodeURIComponent(project));
		if (String(result?.data?.id) !== project || result?.data?.classId !== MOD_CLASS_ID || result.data.gameId !== MINECRAFT_GAME_ID) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Select a CurseForge Minecraft mod');
		}
	}

	async modReleases(project: string, pack: PackCompatibility): Promise<ModArtifact[]> {
		await this.assertModProject(project);
		const params = new URLSearchParams({ gameVersion: pack.minecraft, modLoaderType: String(LOADERS[pack.loader]), pageSize: '25', index: '0' });
		const data = await this.modRequest<CurseForgeFilesResponse>(`${encodeURIComponent(project)}/files?${params}`);
		if (!Array.isArray(data?.data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge versions response is malformed');
		return data.data.map((file) => modArtifact(file, project, pack)).filter((value) => value !== null).slice(0, 25);
	}

	async modRelease(project: string, release: string, pack: PackCompatibility): Promise<ModArtifact> {
		await this.assertModProject(project);
		const result = await this.modRequest<CurseForgeFileResponse>(`${encodeURIComponent(project)}/files/${encodeURIComponent(release)}`);
		const artifact = modArtifact(result?.data, project, pack);
		if (!artifact || artifact.id !== release) throw new WorldweaverError('VALIDATION_FAILED', 'Release is not an installable match for this pack');
		return artifact;
	}

	async getVersions(projectId: string): Promise<CatalogVersion[]> {
		if (!projectId) throw new WorldweaverError('VALIDATION_FAILED', 'CurseForge project ID is required');
		const data = await fetchCatalogJson<CurseForgeFilesResponse>({
			url: `${BASE_URL}/mods/${encodeURIComponent(projectId)}/files?pageSize=50&index=0`,
			headers: { 'x-api-key': apiKey() },
			provider: 'CurseForge'
		});
		if (!data || !Array.isArray(data.data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge versions response is malformed');
		return data.data.filter((file) => file.isAvailable !== false && !file.isServerPack).map((file) => toVersion(file, projectId));
	}

	async resolveProjectId(slug: string): Promise<string> {
		const params = new URLSearchParams({ gameId: String(MINECRAFT_GAME_ID), classId: String(MODPACK_CLASS_ID), slug });
		const data = await this.modRequest<CurseForgeSearchResponse>(`search?${params}`);
		if (!Array.isArray(data?.data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge search response is malformed');
		const hit = data.data.find((item) => item.slug === slug);
		if (!hit) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'CurseForge modpack was not found');
		return String(hit.id);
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
