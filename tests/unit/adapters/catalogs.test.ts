import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import { closeDatabase, getDatabaseSync } from '../../../src/lib/server/adapters/persistence/database';
import { CurseForgeCatalog } from '../../../src/lib/server/adapters/catalogs/curseforge';
import { writeCurseforgeApiKey } from '../../../src/lib/server/adapters/filesystem/curseforge-secret';
import { FtbCatalog } from '../../../src/lib/server/adapters/catalogs/ftb';
import { applyTestMigrations } from '../../helpers/migrate';

const originalFetch = globalThis.fetch;

const testRoot = `/tmp/worldweaver-test-catalogs-${process.pid}`;
const oldRoot = process.env.WORLDWEAVER_ROOT;

beforeAll(() => {
	process.env.WORLDWEAVER_ROOT = testRoot;
	rmSync(testRoot, { recursive: true, force: true });
	applyTestMigrations(getDatabaseSync());
});

afterAll(() => {
	closeDatabase();
	rmSync(testRoot, { recursive: true, force: true });
	if (oldRoot === undefined) delete process.env.WORLDWEAVER_ROOT;
	else process.env.WORLDWEAVER_ROOT = oldRoot;
});

const oldKey = process.env.CF_API_KEY;

function mockJson(body: unknown, status = 200): void {
	globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
}

afterEach(() => {
	writeCurseforgeApiKey(testRoot, null);
	if (oldKey === undefined) delete process.env.CF_API_KEY;
	else process.env.CF_API_KEY = oldKey;
	globalThis.fetch = originalFetch;
});

describe('CurseForgeCatalog', () => {
	it('maps search cards and paginates', async () => {
		writeCurseforgeApiKey(testRoot, 'test-key');
		mockJson({
			data: [{ id: 123, slug: 'pack', name: 'Pack', summary: 'Summary', logo: { url: 'https://cdn/icon.png' }, authors: [{ name: 'Author' }], latestFilesIndexes: [{ gameVersion: '1.20.1' }] }],
			pagination: { index: 0, pageSize: 12, totalCount: 1 }
		});
		const page = await new CurseForgeCatalog().searchPage('pack');
		expect(page.totalHits).toBe(1);
		expect(page.results[0]).toMatchObject({ installSources: [{ platform: 'curseforge', projectId: '123', projectSlug: 'pack' }], iconUrl: 'https://cdn/icon.png', author: 'Author' });
	});

	it('lists only installable client files and separates loaders from Minecraft versions', async () => {
		writeCurseforgeApiKey(testRoot, 'test-key');
		mockJson({ data: [
			{ id: 1, gameVersions: ['Forge', 'Client', '1.20.1'], releaseType: 1, fileDate: '2026-01-01T00:00:00Z' },
			{ id: 2, gameVersions: ['1.20.1'], modLoaderType: 6, releaseType: 2 },
			{ id: 3, gameVersions: ['1.20.1'], isServerPack: true },
			{ id: 4, gameVersions: ['1.20.1'], isAvailable: false }
		] });
		const versions = await new CurseForgeCatalog().getVersions('123');
		expect(versions.map((v) => [v.versionId, v.gameVersions, v.loaders, v.stable])).toEqual([
			['1', ['1.20.1'], ['forge'], true],
			['2', ['1.20.1'], ['neoforge'], false]
		]);
	});

	it('resolves a slug only on an exact match', async () => {
		writeCurseforgeApiKey(testRoot, 'test-key');
		mockJson({ data: [{ id: 9, slug: 'pack-two', name: 'Two' }, { id: 123, slug: 'pack', name: 'Pack' }] });
		expect(await new CurseForgeCatalog().resolveProjectId('pack')).toBe('123');
		await expect(new CurseForgeCatalog().resolveProjectId('pac')).rejects.toMatchObject({ code: 'CATALOG_RESPONSE_INVALID' });
	});

	it('requires an API key', async () => {
		writeCurseforgeApiKey(testRoot, null);
		delete process.env.CF_API_KEY;
		await expect(new CurseForgeCatalog().search('pack')).rejects.toMatchObject({ code: 'CATALOG_UNAVAILABLE' });
	});
});

describe('FtbCatalog', () => {
	it('treats the API no-match response as an empty page', async () => {
		mockJson({ status: 'error', message: 'No matching packs.', target: '' });
		await expect(new FtbCatalog().searchPage('Exodus')).resolves.toMatchObject({ results: [], totalHits: 0, offset: 0 });
	});

	it('maps detailed search cards and versions', async () => {
		mockJson({
			packs: [{ id: 127, name: "FTB Presents Architect's Exodus", synopsis: 'Summary', art: [{ type: 'square', url: 'https://cdn/ftb.png' }], authors: [{ name: 'FTB Team' }], tags: [{ name: '1.20.1' }] }],
			total: 1,
			limit: 12
		});
		const result = await new FtbCatalog().searchPage('Exodus');
		expect(result.results[0]).toMatchObject({ installSources: [{ platform: 'ftb', projectId: '127', projectSlug: '127' }], title: "FTB Presents Architect's Exodus", iconUrl: 'https://cdn/ftb.png', author: 'FTB Team' });

		mockJson({ versions: [{ id: 42, name: '1.0.0', released: 1700000000, targets: [{ name: 'minecraft', version: '1.20.1', type: 'game' }, { name: 'forge', type: 'modloader' }] }] });
		const versions = await new FtbCatalog().getVersions('127');
		expect(versions[0]).toMatchObject({ versionId: '42', projectId: '127', gameVersions: ['1.20.1'], loaders: ['forge'] });

		mockJson({ versions: [{ id: 1, name: 'a', type: 'release' }, { id: 2, name: 'b', type: 'beta' }, { id: 3, name: 'c', type: 'archived' }] });
		expect((await new FtbCatalog().getVersions('127')).map((v) => [v.stable, v.archived])).toEqual([[true, undefined], [false, undefined], [undefined, true]]);
	});
});
