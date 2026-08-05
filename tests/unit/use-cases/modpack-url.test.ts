import { describe, expect, it } from 'bun:test';
import type { Catalog, CatalogSearchPage } from '../../../src/lib/server/contracts/catalog';
import { parseModpackUrl, resolveModpackUrl } from '../../../src/lib/server/use-cases/modpacks/resolve-url';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const emptyPage: CatalogSearchPage = { results: [], totalHits: 0, offset: 0, limit: 50, hasNextPage: false };

function catalog(page: CatalogSearchPage = emptyPage, versions = [{ versionId: 'ftb-1', versionNumber: '1.0.0', gameVersions: ['1.20.1'], loaders: [], releaseDate: '', downloadUrl: '' }]): Catalog {
	return {
		name: 'test',
		search: async () => page.results,
		searchPage: async () => page,
		getVersions: async () => versions,
		getVersion: async () => versions[0],
		getGameVersions: async () => []
	};
}

describe('parseModpackUrl', () => {
	it('parses supported project pages', () => {
		expect(parseModpackUrl('https://modrinth.com/modpack/better-mc/')).toEqual({ platform: 'modrinth', projectRef: 'better-mc', projectSlug: 'better-mc' });
		expect(parseModpackUrl('https://www.curseforge.com/minecraft/modpacks/all-the-mods-8')).toEqual({ platform: 'curseforge', projectRef: 'all-the-mods-8', projectSlug: 'all-the-mods-8' });
		expect(parseModpackUrl('https://feed-the-beast.com/modpacks/127_ftb-pack')).toEqual({ platform: 'ftb', projectRef: '127', projectSlug: 'ftb-pack' });
	});

	it('rejects unsupported and non-HTTPS URLs', () => {
		for (const value of ['', 'not a url', 'http://modrinth.com/modpack/pack', 'https://example.com/modpacks/pack', 'https://modrinth.com/modpack/pack/version/1']) {
			expect(() => parseModpackUrl(value)).toThrow(WorldweaverError);
		}
	});
});

describe('resolveModpackUrl', () => {
	it('requires an exact Modrinth slug match', async () => {
		const source = { platform: 'modrinth' as const, projectId: 'abc', projectSlug: 'better-mc' };
		const result = await resolveModpackUrl('https://modrinth.com/modpack/better-mc', {
			modrinth: catalog({ ...emptyPage, results: [{ title: 'Better MC', description: '', versions: [], installSources: [source] }] }),
			curseforge: catalog(),
			ftb: catalog()
		});
		expect(result).toEqual({ title: 'Better MC', installSource: source });
	});

	it('validates an FTB project through its versions catalog', async () => {
		const result = await resolveModpackUrl('https://www.feed-the-beast.com/modpacks/127_ftb-pack', {
			modrinth: catalog(),
			curseforge: catalog(),
			ftb: catalog()
		});
		expect(result.installSource).toMatchObject({ platform: 'ftb', projectId: '127', projectSlug: 'ftb-pack' });
	});

	it('rejects ambiguous or missing exact matches', async () => {
		const noMatch = catalog({ ...emptyPage, results: [{ title: 'Other', description: '', versions: [], installSources: [{ platform: 'curseforge', projectId: '1', projectSlug: 'other' }] }] });
		const ambiguous = catalog({ ...emptyPage, results: [
			{ title: 'Pack one', description: '', versions: [], installSources: [{ platform: 'curseforge', projectId: '1', projectSlug: 'pack' }] },
			{ title: 'Pack two', description: '', versions: [], installSources: [{ platform: 'curseforge', projectId: '2', projectSlug: 'pack' }] }
		] });
		await expect(resolveModpackUrl('https://curseforge.com/minecraft/modpacks/pack', { modrinth: catalog(), curseforge: noMatch, ftb: catalog() })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
		await expect(resolveModpackUrl('https://curseforge.com/minecraft/modpacks/pack', { modrinth: catalog(), curseforge: ambiguous, ftb: catalog() })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
	});
});
