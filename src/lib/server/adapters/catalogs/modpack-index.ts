import type { CatalogInstallSource, CatalogPlatform, CatalogSearchOptions, CatalogSearchPage, CatalogSearchResult } from '$lib/server/contracts/catalog';
import type { ModpackSearchProvider } from '$lib/server/contracts/modpack-search';
import { WorldweaverError } from '$lib/server/core/errors';
import { fetchCatalogJson } from './http';

const BASE_URL = 'https://www.modpackindex.com/api/v1';
const API_PAGE_LIMIT = 100;
const MAX_SEARCH_PAGES = 3;

type ModpackIndexLinks = Record<string, unknown> & {
	next?: unknown;
};

interface ModpackIndexRecord {
	id?: unknown;
	name?: unknown;
	slug?: unknown;
	summary?: unknown;
	thumbnail_url?: unknown;
	page_url?: unknown;
	url?: unknown;
	links?: ModpackIndexLinks;
	minecraft_versions?: unknown;
	modrinth_info?: unknown;
	curse_info?: unknown;
}

interface ModpackIndexResponse {
	data?: unknown;
	links?: ModpackIndexLinks;
	meta?: {
		current_page?: unknown;
		last_page?: unknown;
		per_page?: unknown;
		total?: unknown;
	};
}

function stringValue(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function safeUrl(value: unknown): string | undefined {
	const raw = stringValue(value);
	if (!raw) return undefined;
	try {
		const url = new URL(raw);
		return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

function slugFromUrl(value: string | undefined): string | undefined {
	if (!value) return undefined;
	try {
		const segment = new URL(value).pathname.split('/').filter(Boolean).at(-1);
		return segment ? decodeURIComponent(segment).trim() || undefined : undefined;
	} catch {
		return undefined;
	}
}

function positiveNumber(value: unknown): number | undefined {
	const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isInteger(number) && number > 0 ? number : undefined;
}

function minecraftVersions(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [...new Set(value
		.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry))
		.map((entry) => stringValue(entry.name))
		.filter((name): name is string => Boolean(name)))];
}

function source(
	platform: CatalogPlatform,
	projectId: unknown,
	projectSlug: unknown,
	url: unknown,
	fallbackSlug: string
): CatalogInstallSource | undefined {
	const id = stringValue(projectId) ?? positiveNumber(projectId)?.toString();
	if (!id) return undefined;
	const sourceUrl = safeUrl(url);
	return {
		platform,
		projectId: id,
		projectSlug: stringValue(projectSlug) ?? slugFromUrl(sourceUrl) ?? (fallbackSlug || id),
		...(sourceUrl ? { url: sourceUrl } : {})
	};
}

function ftbSource(record: ModpackIndexRecord, fallbackSlug: string): CatalogInstallSource | undefined {
	const url = safeUrl(record.links?.['feed-the-beast']);
	if (!url) return undefined;
	let path: string;
	try {
		path = new URL(url).pathname;
	} catch {
		return undefined;
	}
	const match = path.match(/\/modpacks\/(\d+)(?:[_/-]|$)/i);
	if (!match) return undefined;
	return source('ftb', match[1], path.split('/').filter(Boolean).at(-1) ?? fallbackSlug, url, fallbackSlug);
}

function toResult(record: ModpackIndexRecord): CatalogSearchResult | undefined {
	const id = positiveNumber(record.id);
	const title = stringValue(record.name);
	if (!id || !title) return undefined;
	const fallbackSlug = stringValue(record.slug) ?? String(id);
	const modrinthInfo = typeof record.modrinth_info === 'object' && record.modrinth_info !== null ? record.modrinth_info as Record<string, unknown> : undefined;
	const curseInfo = typeof record.curse_info === 'object' && record.curse_info !== null ? record.curse_info as Record<string, unknown> : undefined;
	const modrinthUrl = safeUrl(modrinthInfo?.url ?? record.links?.modrinth);
	const curseforgeUrl = safeUrl(record.links?.curseforge);
	const installSources = [
		source('modrinth', modrinthInfo?.project_id, modrinthInfo?.slug, modrinthUrl, fallbackSlug),
		source('curseforge', curseInfo?.curse_id, undefined, curseforgeUrl, fallbackSlug),
		ftbSource(record, fallbackSlug)
	].filter((item): item is CatalogInstallSource => Boolean(item));
	if (!installSources.length) return undefined;

	return {
		modpackIndexId: String(id),
		modpackIndexUrl: safeUrl(record.page_url),
		installSources,
		title,
		description: stringValue(record.summary) ?? '',
		versions: minecraftVersions(record.minecraft_versions),
		iconUrl: safeUrl(record.thumbnail_url)
	};
}

function pageNumber(value: unknown, fallback: number): number {
	return positiveNumber(value) ?? fallback;
}

function hasNextPage(response: ModpackIndexResponse, page: number): boolean {
	const current = pageNumber(response.meta?.current_page, page);
	const last = pageNumber(response.meta?.last_page, current);
	return current < last || Boolean(safeUrl(response.links?.next));
}

export class ModpackIndexCatalog implements ModpackSearchProvider {
	readonly name = 'modpack-index';
	private readonly baseUrl: string;

	constructor(baseUrl = process.env.WORLDWEAVER_TEST_MODE === '1' ? process.env.WORLDWEAVER_MODPACK_INDEX_BASE_URL ?? BASE_URL : BASE_URL) {
		this.baseUrl = baseUrl.replace(/\/$/, '');
	}

	async search(query: string, limit = 10): Promise<CatalogSearchResult[]> {
		return (await this.searchPage(query, { limit })).results;
	}

	async searchPage(query: string, options: CatalogSearchOptions = {}): Promise<CatalogSearchPage> {
		if (!query || query.length > 200) throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		const offset = Math.max(options.offset ?? 0, 0);
		const limit = Math.min(Math.max(options.limit ?? 12, 1), 50);
		const platform = options.platform ?? 'all';
		const records: CatalogSearchResult[] = [];
		let page = 1;
		let next = true;

		while (next && page <= MAX_SEARCH_PAGES) {
			const params = new URLSearchParams({ name: query, limit: String(API_PAGE_LIMIT), page: String(page) });
			const response = await fetchCatalogJson<ModpackIndexResponse>({
				url: `${this.baseUrl}/modpacks?${params}`,
				provider: 'Modpack Index'
			});
			if (!response || !Array.isArray(response.data)) {
				throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modpack Index search response is malformed');
			}

			for (const item of response.data) {
				if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
				const result = toResult(item as ModpackIndexRecord);
				if (result && (platform === 'all' || result.installSources.some((item) => item.platform === platform))) records.push(result);
			}
			next = hasNextPage(response, page);
			page++;
		}

		const totalHits = records.length;
		return {
			results: records.slice(offset, offset + limit),
			totalHits,
			offset,
			limit,
			hasNextPage: offset + limit < totalHits
		};
	}
}
