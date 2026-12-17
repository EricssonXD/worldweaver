// Mods a pack cannot redistribute (listed by its Missing Mods Checker config) are fetched by the container.
const MAX_URLS = 64;
const CURSEFORGE_CDN = ['edge.forgecdn.net', 'mediafilez.forgecdn.net', 'media.forgecdn.net'];
// Whitelist (no comma/space/quote/$): the value goes into a comma-separated MODS env and compose YAML.
const SAFE_PATH = /^\/[A-Za-z0-9._~%()[\]+\-/]+\.jar$/;

export function validMissingModUrl(value: unknown): value is string {
	if (typeof value !== 'string' || value.length > 500) return false;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.search && !url.hash &&
			CURSEFORGE_CDN.includes(url.hostname) && SAFE_PATH.test(url.pathname) && url.href === value;
	} catch { return false; }
}

/** Validated, deduped, capped list from untrusted values. */
export function sanitizeMissingModUrls(values: unknown): string[] {
	return Array.isArray(values) ? [...new Set(values.filter(validMissingModUrl))].slice(0, MAX_URLS) : [];
}

export function parseMissingModUrls(json: string): string[] {
	try {
		const data: unknown = JSON.parse(json);
		return Array.isArray(data) ? sanitizeMissingModUrls(data.map((entry) => (entry as { url?: unknown } | null)?.url)) : [];
	} catch { return []; }
}
