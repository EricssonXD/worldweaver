import { describe, expect, it } from 'bun:test';
import type { Catalog, CatalogSearchPage } from '../../../src/lib/server/contracts/catalog';
import { createModpackSearchService } from '../../../src/lib/server/use-cases/modpacks/search';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const page = (title: string, platform: 'modrinth' | 'curseforge' | 'ftb'): CatalogSearchPage => ({
	results: [{ title, description: '', versions: [], installSources: [{ platform, projectId: title, projectSlug: title }] }],
	totalHits: 1,
	offset: 0,
	limit: 12,
	hasNextPage: false
});

function catalog(result: CatalogSearchPage | Error): Catalog {
	return {
		name: 'fake',
		search: async () => result instanceof Error ? Promise.reject(result) : result.results,
		searchPage: async () => result instanceof Error ? Promise.reject(result) : result,
		getVersions: async () => [],
		getVersion: async () => { throw new Error('unused'); },
		getGameVersions: async () => []
	};
}

describe('createModpackSearchService', () => {
	it('uses primary results without invoking fallbacks', async () => {
		let fallbackCalls = 0;
		const fallbacks = {
			modrinth: catalog(page('fallback', 'modrinth')),
			curseforge: catalog(page('fallback', 'curseforge')),
			ftb: catalog(page('fallback', 'ftb'))
		};
		for (const item of Object.values(fallbacks)) item.searchPage = async () => { fallbackCalls++; return page('fallback', 'modrinth'); };
		const result = await createModpackSearchService({ primary: { searchPage: async () => page('primary', 'modrinth') }, fallbacks }).search('pack', { platform: 'all' });
		expect(result.discoverySource).toBe('modpack-index');
		expect(result.results[0].title).toBe('primary');
		expect(fallbackCalls).toBe(0);
	});

	it('does not fallback for a valid empty primary page', async () => {
		let fallbackCalls = 0;
		const fallback = catalog(page('fallback', 'modrinth'));
		fallback.searchPage = async () => { fallbackCalls++; return page('fallback', 'modrinth'); };
		const result = await createModpackSearchService({ primary: { searchPage: async () => ({ results: [], totalHits: 0, offset: 0, limit: 12, hasNextPage: false }) }, fallbacks: { modrinth: fallback, curseforge: fallback, ftb: fallback } }).search('missing', { platform: 'modrinth' });
		expect(result.results).toEqual([]);
		expect(fallbackCalls).toBe(0);
	});

	it('falls back only after a recoverable primary failure', async () => {
		const result = await createModpackSearchService({
			primary: { searchPage: async () => { throw new WorldweaverError('CATALOG_UNAVAILABLE', 'down'); } },
			fallbacks: { modrinth: catalog(page('fallback', 'modrinth')), curseforge: catalog(page('unused', 'curseforge')), ftb: catalog(page('unused', 'ftb')) }
		}).search('pack', { platform: 'modrinth' });
		expect(result.discoverySource).toBe('provider-fallback');
		expect(result.results[0].title).toBe('fallback');
	});

	it('fails validation before calling any source', async () => {
		let calls = 0;
		const primary = { searchPage: async () => { calls++; return page('unused', 'modrinth'); } };
		await expect(createModpackSearchService({ primary, fallbacks: { modrinth: catalog(page('unused', 'modrinth')), curseforge: catalog(page('unused', 'curseforge')), ftb: catalog(page('unused', 'ftb')) } }).search('   ', { platform: 'all' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
		expect(calls).toBe(0);
	});

	it('throws unavailable when every fallback fails', async () => {
		const down = catalog(new Error('down'));
		await expect(createModpackSearchService({
			primary: { searchPage: async () => { throw new WorldweaverError('CATALOG_UNAVAILABLE', 'primary down'); } },
			fallbacks: { modrinth: down, curseforge: down, ftb: down }
		}).search('pack', { platform: 'all' })).rejects.toMatchObject({ code: 'CATALOG_UNAVAILABLE' });
	});

	it('returns successful fallback results and keyed errors', async () => {
		const result = await createModpackSearchService({
			primary: { searchPage: async () => { throw new WorldweaverError('CATALOG_RESPONSE_INVALID', 'bad'); } },
			fallbacks: { modrinth: catalog(page('mr', 'modrinth')), curseforge: catalog(new Error('cf down')), ftb: catalog(page('ftb', 'ftb')) }
		}).search('pack', { platform: 'all' });
		expect(result.results.map((item) => item.title)).toEqual(['mr', 'ftb']);
		expect(result.errors).toEqual({ curseforge: 'cf down' });
	});
});
