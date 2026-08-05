import type { Catalog, CatalogInstallSource, CatalogPlatform } from '$lib/server/contracts/catalog';
import { WorldweaverError } from '$lib/server/core/errors';

const platforms: CatalogPlatform[] = ['modrinth', 'curseforge', 'ftb'];

export interface ParsedModpackUrl {
	platform: CatalogPlatform;
	projectRef: string;
	projectSlug: string;
}

export interface ResolvedModpackUrl {
	title: string;
	installSource: CatalogInstallSource;
}

export function parseModpackUrl(raw: string): ParsedModpackUrl {
	if (!raw.trim()) throw new WorldweaverError('VALIDATION_FAILED', 'Modpack URL is required');
	if (raw.length > 2048) throw new WorldweaverError('VALIDATION_FAILED', 'Modpack URL is too long');

	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new WorldweaverError('VALIDATION_FAILED', 'Enter a valid supported modpack project URL');
	}
	if (url.protocol !== 'https:') {
		throw new WorldweaverError('VALIDATION_FAILED', 'Modpack URLs must use HTTPS');
	}

	const host = url.hostname.toLowerCase().replace(/^www\./, '');
	const parts = url.pathname.split('/').filter(Boolean);
	if (host === 'modrinth.com' && parts.length === 2 && parts[0].toLowerCase() === 'modpack') {
		return { platform: 'modrinth', projectRef: parts[1], projectSlug: parts[1] };
	}
	if (host === 'curseforge.com' && parts.length === 3 && parts[0].toLowerCase() === 'minecraft' && parts[1].toLowerCase() === 'modpacks') {
		return { platform: 'curseforge', projectRef: parts[2], projectSlug: parts[2] };
	}
	if (host === 'feed-the-beast.com' && parts.length === 2 && parts[0].toLowerCase() === 'modpacks') {
		const match = parts[1].match(/^(\d+)(?:[_-](.+))?$/);
		if (match) return { platform: 'ftb', projectRef: match[1], projectSlug: match[2] ?? match[1] };
	}

	throw new WorldweaverError('VALIDATION_FAILED', 'Unsupported modpack URL. Use a Modrinth, CurseForge, or FTB project page.');
}

function exactSource(projectSlug: string): never {
	throw new WorldweaverError('VALIDATION_FAILED', `Could not find an exact modpack match for "${projectSlug}"`);
}

function titleFromSlug(slug: string, projectId: string): string {
	const title = slug.replace(/[-_]+/g, ' ').trim();
	return title || `FTB Modpack ${projectId}`;
}

export async function resolveModpackUrl(
	raw: string,
	catalogs: Record<CatalogPlatform, Catalog>
): Promise<ResolvedModpackUrl> {
	const parsed = parseModpackUrl(raw);
	if (!platforms.includes(parsed.platform)) throw new WorldweaverError('VALIDATION_FAILED', 'Unsupported modpack platform');

	if (parsed.platform === 'ftb') {
		const versions = await catalogs.ftb.getVersions(parsed.projectRef);
		if (!versions.length) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'FTB returned no installable releases for this modpack');
		return {
			title: titleFromSlug(parsed.projectSlug, parsed.projectRef),
			installSource: { platform: 'ftb', projectId: parsed.projectRef, projectSlug: parsed.projectSlug }
		};
	}

	const page = await catalogs[parsed.platform].searchPage(parsed.projectRef, { platform: parsed.platform, limit: 50 });
	const matches = page.results
		.flatMap((result) => result.installSources.map((source) => ({ result, source })))
		.filter(({ source }) => source.platform === parsed.platform && source.projectSlug.toLowerCase() === parsed.projectSlug.toLowerCase());
	if (matches.length !== 1) return exactSource(parsed.projectSlug);

	return { title: matches[0].result.title, installSource: matches[0].source };
}
