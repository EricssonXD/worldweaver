import type {
	Catalog,
	CatalogSearchOptions,
	CatalogSearchPage,
	CatalogSearchResult,
	CatalogVersion
} from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';
import { fetchCatalogJson } from './http';
import type { ModArtifact, ModCatalog } from '$lib/server/contracts/mod-catalog';
import type { PackCompatibility } from '$lib/server/core/extra-mods';
import { isDownloadableMod } from './mod-artifact';

export const MODRINTH_BASE_URL = process.env.WORLDWEAVER_TEST_MODE === '1'
	? process.env.WORLDWEAVER_MODRINTH_BASE_URL ?? 'https://api.modrinth.com/v2'
	: 'https://api.modrinth.com/v2';
const BASE_URL = MODRINTH_BASE_URL;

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
	primary?: boolean;
}

interface ModrinthVersion {
	id: string;
	project_id?: string;
	status?: string;
	version_type?: string;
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
		sha256Hash: undefined,
		stable: v.version_type ? v.version_type === 'release' : undefined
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

function modArtifact(value: unknown, project: string, pack: PackCompatibility): ModArtifact | null {
	if (!isModrinthVersion(value) || value.project_id !== project || !value.game_versions.includes(pack.minecraft) ||
		!value.loaders.includes(pack.loader) || value.status === 'draft' || !Array.isArray(value.files)) return null;
	const files = value.files.filter((file) => typeof file?.filename === 'string' && file.filename.endsWith('.jar'));
	const file = files.find((item) => item.primary) ?? (files.length === 1 ? files[0] : undefined);
	if (!file) return null;
	const artifact: ModArtifact = {
		id: value.id, label: value.version_number, filename: file.filename, size: file.size, url: file.url,
		algorithm: file.hashes?.sha512 ? 'sha512' : 'sha1', hash: file.hashes?.sha512 ?? file.hashes?.sha1 ?? '',
		stable: value.version_type === 'release', date: value.date_published
	};
	return isDownloadableMod(artifact, 'modrinth') ? artifact : null;
}

export class ModrinthCatalog implements Catalog, ModCatalog {
	readonly name = 'modrinth';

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
		if (!query || query.length > 200) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		}

		const offset = Math.max(options.offset ?? 0, 0);
		const limit = Math.min(Math.max(options.limit ?? 12, 1), 100);
		const facets = JSON.stringify(pack
			? [['project_type:mod'], [`versions:${pack.minecraft}`], [`categories:${pack.loader}`], ['server_side:required', 'server_side:optional']]
			: [['project_type:modpack']]);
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
			results: (pack ? data.hits.filter((hit) => hit?.project_type === 'mod').slice(0, limit) : data.hits).map(toSearchResult),
			totalHits,
			offset: pageOffset,
			limit: data.limit ?? limit,
			hasNextPage: pageOffset + data.hits.length < totalHits
		};
	}

	private async assertModProject(project: string): Promise<void> {
		const data = await fetchCatalogJson<{ id: string; project_type: string; server_side: string }>({
			url: `${BASE_URL}/project/${encodeURIComponent(project)}`, provider: 'Modrinth'
		});
		if (data?.id !== project || data.project_type !== 'mod' || !['required', 'optional'].includes(data.server_side)) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Select a Modrinth mod that supports servers');
		}
	}

	async modReleases(project: string, pack: PackCompatibility): Promise<ModArtifact[]> {
		await this.assertModProject(project);
		const params = new URLSearchParams({ game_versions: JSON.stringify([pack.minecraft]), loaders: JSON.stringify([pack.loader]), limit: '25', include_changelog: 'false' });
		const data = await fetchCatalogJson<unknown>({ url: `${BASE_URL}/project/${encodeURIComponent(project)}/version?${params}`, provider: 'Modrinth' });
		if (!Array.isArray(data)) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth versions response is malformed');
		return data.map((version) => modArtifact(version, project, pack)).filter((value) => value !== null).slice(0, 25);
	}

	async modRelease(project: string, release: string, pack: PackCompatibility): Promise<ModArtifact> {
		await this.assertModProject(project);
		const version = await fetchCatalogJson<unknown>({ url: `${BASE_URL}/version/${encodeURIComponent(release)}?include_changelog=false`, provider: 'Modrinth' });
		const artifact = modArtifact(version, project, pack);
		if (!artifact || artifact.id !== release) throw new WorldweaverError('VALIDATION_FAILED', 'Release is not an installable match for this pack');
		return artifact;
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
