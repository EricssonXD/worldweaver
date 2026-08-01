import type { Catalog, CatalogSearchResult, CatalogVersion } from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';

const BASE_URL = 'https://api.modrinth.com/v2';
const USER_AGENT = 'worldweaver/0.1 (private single-host appliance)';
const DEFAULT_TIMEOUT_MS = 15_000;
/** Cap on fetched response bodies — Modrinth search/version payloads are small. */
const MAX_RESPONSE_BYTES = 512 * 1024;

interface ModrinthSearchHit {
	project_id: string;
	slug: string;
	title: string;
	description: string;
	project_type: string;
	versions: string[];
}

interface ModrinthSearchResponse {
	hits: ModrinthSearchHit[];
}

interface ModrinthFile {
	url: string;
	filename: string;
	hashes: { sha1?: string; sha512?: string };
	size: number;
}

interface ModrinthVersion {
	id: string;
	version_number: string;
	game_versions: string[];
	loaders: string[];
	date_published: string;
	files: ModrinthFile[];
}

interface FetchJsonOptions {
	url: string;
	signal?: AbortSignal;
	timeoutMs?: number;
	maxBytes?: number;
}

async function fetchJson<T>(options: FetchJsonOptions): Promise<T> {
	const { url, signal, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = MAX_RESPONSE_BYTES } = options;

	// Combine caller signal with our own timeout
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	signal?.addEventListener('abort', onAbort, { once: true });
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	let response: Response;
	try {
		response = await fetch(url, {
			headers: {
				'User-Agent': USER_AGENT,
				Accept: 'application/json'
			},
			signal: controller.signal
		});
	} catch (err) {
		throw new WorldweaverError(
			'CATALOG_UNAVAILABLE',
			`Modrinth request failed: ${err instanceof Error ? err.message : String(err)}`
		);
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
	}

	if (response.status === 429) {
		throw new WorldweaverError(
			'CATALOG_UNAVAILABLE',
			'Modrinth rate limit reached — try again later',
			{ rateLimited: true }
		);
	}
	if (!response.ok) {
		throw new WorldweaverError(
			'CATALOG_UNAVAILABLE',
			`Modrinth returned HTTP ${response.status}`,
			{ status: response.status }
		);
	}

	// Response-size cap: read bounded bytes, fail if the body is larger.
	const reader = response.body?.getReader();
	if (!reader) {
		throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth returned an empty body');
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				throw new WorldweaverError(
					'CATALOG_RESPONSE_INVALID',
					`Modrinth response exceeded ${maxBytes} bytes`
				);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	const text = new TextDecoder().decode(Buffer.concat(chunks));
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth returned invalid JSON');
	}
}

function toSearchResult(hit: ModrinthSearchHit): CatalogSearchResult {
	return {
		projectId: hit.project_id,
		projectSlug: hit.slug,
		title: hit.title,
		description: hit.description ?? '',
		versions: hit.versions ?? []
	};
}

function toCatalogVersion(v: ModrinthVersion): CatalogVersion {
	const file = v.files?.[0];
	return {
		versionId: v.id,
		versionNumber: v.version_number,
		gameVersions: v.game_versions ?? [],
		loaders: v.loaders ?? [],
		releaseDate: v.date_published,
		downloadUrl: file?.url ?? '',
		// ponytail: Modrinth exposes sha1/sha512, not sha256 — hash field left
		// unset; wire the driver's verification to sha1 when WW-083 lands.
		sha256Hash: undefined
	};
}

function isModrinthVersion(value: unknown): value is ModrinthVersion {
	const v = value as ModrinthVersion;
	return (
		typeof v === 'object' &&
		v !== null &&
		typeof v.id === 'string' &&
		typeof v.version_number === 'string' &&
		Array.isArray(v.game_versions) &&
		Array.isArray(v.loaders)
	);
}

/** Search and select exact server-compatible Modrinth versions. */
export class ModrinthCatalog implements Catalog {
	readonly name = 'modrinth';

	async search(query: string, limit = 10): Promise<CatalogSearchResult[]> {
		if (!query || query.length > 200) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Search query must be 1-200 characters');
		}

		const facets = JSON.stringify([['project_type:modpack']]);
		const params = new URLSearchParams({
			query,
			facets,
			limit: String(Math.min(Math.max(limit, 1), 100))
		});

		const data = await fetchJson<ModrinthSearchResponse>({
			url: `${BASE_URL}/search?${params}`
		});

		if (!data || !Array.isArray(data.hits)) {
			throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth search response is malformed');
		}

		return data.hits.map(toSearchResult);
	}

	async getVersions(projectId: string): Promise<CatalogVersion[]> {
		if (!projectId) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Project ID is required');
		}

		const data = await fetchJson<unknown>({
			url: `${BASE_URL}/project/${encodeURIComponent(projectId)}/version`
		});

		if (!Array.isArray(data)) {
			throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth versions response is malformed');
		}

		return data.filter(isModrinthVersion).map(toCatalogVersion);
	}

	async getVersion(versionId: string): Promise<CatalogVersion> {
		if (!versionId) {
			throw new WorldweaverError('VALIDATION_FAILED', 'Version ID is required');
		}

		const data = await fetchJson<unknown>({
			url: `${BASE_URL}/version/${encodeURIComponent(versionId)}`
		});

		if (!isModrinthVersion(data)) {
			throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth version response is malformed');
		}

		return toCatalogVersion(data);
	}

	async getGameVersions(): Promise<string[]> {
		const data = await fetchJson<unknown>({
			url: `${BASE_URL}/tag/game_version`
		});

		if (!Array.isArray(data)) {
			throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modrinth game version response is malformed');
		}

		// Each entry is an object like { version: "1.21.1", version_type: "release", ... }.
		return data
			.filter((entry): entry is { version?: unknown } =>
				typeof entry === 'object' && entry !== null && !Array.isArray(entry)
			)
			.map((entry) => entry.version)
			.filter((v): v is string => typeof v === 'string');
	}
}
