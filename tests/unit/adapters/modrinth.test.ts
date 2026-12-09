import { describe, it, expect, afterEach } from 'bun:test';
import { ModrinthCatalog } from '../../../src/lib/server/adapters/catalogs/modrinth';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const originalFetch = globalThis.fetch;

const catalog = new ModrinthCatalog();

const SEARCH_FIXTURE = {
	hits: [
		{
			project_id: 'abc123',
			slug: 'better-mc',
			title: 'Better MC',
			description: 'A modpack',
			project_type: 'modpack',
			icon_url: 'https://cdn.modrinth.com/icon.png',
			author: 'Author',
			versions: ['1.21.1', '1.20.1']
		}
	]
};

const VERSION_FIXTURE = {
	id: 'ver-1',
	project_id: 'abc123',
	version_number: '1.0.0',
	game_versions: ['1.21.1'],
	loaders: ['serverpack'],
	date_published: '2025-01-01T00:00:00Z',
	files: [
		{
			url: 'https://cdn.modrinth.com/abc/ver-1.zip',
			filename: 'better-mc-1.0.0-serverpack.zip',
			hashes: { sha1: 'aaa', sha512: 'bbb' },
			size: 12345
		}
	]
};

function mockFetch(response: Response | (() => Promise<Response>)): void {
	globalThis.fetch = typeof response === 'function' ? response : (async () => response) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe('ModrinthCatalog.search', () => {
	it('parses search results', async () => {
		mockFetch(jsonResponse(SEARCH_FIXTURE));
		const results = await catalog.search('better');
		expect(results).toHaveLength(1);
		expect(results[0].installSources).toEqual([{ platform: 'modrinth', projectId: 'abc123', projectSlug: 'better-mc' }]);
		expect(results[0].title).toBe('Better MC');
		expect(results[0].versions).toContain('1.21.1');
		expect(results[0].iconUrl).toBe('https://cdn.modrinth.com/icon.png');
		expect(results[0].installSources[0].platform).toBe('modrinth');
		expect(results[0].author).toBe('Author');
	});

	it('rejects empty query', async () => {
		mockFetch(jsonResponse(SEARCH_FIXTURE));
		await expect(catalog.search('')).rejects.toThrow(WorldweaverError);
	});

	it('fails on malformed response (no hits array)', async () => {
		mockFetch(jsonResponse({ nope: true }));
		await expect(catalog.search('better')).rejects.toMatchObject({
			code: 'CATALOG_RESPONSE_INVALID'
		});
	});

	it('maps HTTP 429 to a rate-limited error', async () => {
		mockFetch(jsonResponse({ error: 'rate limited' }, 429));
		await expect(catalog.search('better')).rejects.toMatchObject({
			code: 'CATALOG_UNAVAILABLE',
			safeDetails: { rateLimited: true }
		});
	});

	it('maps network failure to CATALOG_UNAVAILABLE', async () => {
		mockFetch(async () => {
			throw new Error('ECONNREFUSED');
		});
		await expect(catalog.search('better')).rejects.toMatchObject({
			code: 'CATALOG_UNAVAILABLE'
		});
	});

	it('rejects invalid JSON', async () => {
		mockFetch(new Response('not json', { status: 200 }));
		await expect(catalog.search('better')).rejects.toMatchObject({
			code: 'CATALOG_RESPONSE_INVALID'
		});
	});

	it('rejects oversized responses', async () => {
		mockFetch(new Response('{"hits":[' + 'x'.repeat(9 * 1024 * 1024) + ']}', { status: 200 }));
		await expect(catalog.search('better')).rejects.toMatchObject({
			code: 'CATALOG_RESPONSE_INVALID'
		});
	});
});

describe('ModrinthCatalog.getVersions', () => {
	it('parses versions list', async () => {
		mockFetch(jsonResponse([VERSION_FIXTURE]));
		const versions = await catalog.getVersions('abc123');
		expect(versions).toHaveLength(1);
		expect(versions[0].versionId).toBe('ver-1');
		expect(versions[0].versionNumber).toBe('1.0.0');
		expect(versions[0].loaders).toContain('serverpack');
		expect(versions[0].downloadUrl).toBe('https://cdn.modrinth.com/abc/ver-1.zip');
	});

	it('drops malformed entries from the list', async () => {
		mockFetch(jsonResponse([{ id: 'ok' }, 'garbage', null, { ...VERSION_FIXTURE, project_id: undefined }, VERSION_FIXTURE]));
		const versions = await catalog.getVersions('abc123');
		expect(versions).toHaveLength(1);
		expect(versions[0].versionId).toBe('ver-1');
	});

	it('fails when the response is not an array', async () => {
		mockFetch(jsonResponse({ id: 'ver-1' }));
		await expect(catalog.getVersions('abc123')).rejects.toMatchObject({
			code: 'CATALOG_RESPONSE_INVALID'
		});
	});
});

describe('ModrinthCatalog.getVersion', () => {
	it('parses a single version', async () => {
		mockFetch(jsonResponse(VERSION_FIXTURE));
		const version = await catalog.getVersion('ver-1');
		expect(version.versionId).toBe('ver-1');
		expect(version.releaseDate).toBe('2025-01-01T00:00:00Z');
		expect(version.gameVersions).toContain('1.21.1');
	});

	it('reports the project the payload belongs to, not the one the caller asked about', async () => {
		mockFetch(jsonResponse({ ...VERSION_FIXTURE, project_id: 'someone-else' }));
		expect((await catalog.getVersion('ver-1')).projectId).toBe('someone-else');
		mockFetch(jsonResponse([VERSION_FIXTURE]));
		expect((await catalog.getVersions('requested-slug'))[0].projectId).toBe('abc123');
	});

	it('accepts version lists larger than the old 512 KiB cap', async () => {
		const many = Array.from({ length: 4000 }, (_, i) => ({ ...VERSION_FIXTURE, id: `ver-${i}` }));
		expect(JSON.stringify(many).length).toBeGreaterThan(512 * 1024);
		mockFetch(jsonResponse(many));
		expect(await catalog.getVersions('abc123')).toHaveLength(4000);
	});

	it('fails on malformed version', async () => {
		mockFetch(jsonResponse({ not: 'a version' }));
		await expect(catalog.getVersion('ver-1')).rejects.toMatchObject({
			code: 'CATALOG_RESPONSE_INVALID'
		});
	});
});

describe('ModrinthCatalog.getGameVersions', () => {
	it('extracts version strings from tag entries', async () => {
		mockFetch(
			jsonResponse([
				{ version: '1.21.1', version_type: 'release' },
				{ version: '1.20.4', version_type: 'release' },
				{ version: '1.21.1-pre1', version_type: 'snapshot' }
			])
		);
		const versions = await catalog.getGameVersions();
		expect(versions).toEqual(['1.21.1', '1.20.4', '1.21.1-pre1']);
	});

	it('drops malformed entries', async () => {
		mockFetch(jsonResponse([{ version: '1.21.1' }, 'garbage', null, { noVersion: true }]));
		const versions = await catalog.getGameVersions();
		expect(versions).toEqual(['1.21.1']);
	});

	it('fails when the response is not an array', async () => {
		mockFetch(jsonResponse({ version: '1.21.1' }));
		await expect(catalog.getGameVersions()).rejects.toMatchObject({
			code: 'CATALOG_RESPONSE_INVALID'
		});
	});
});
