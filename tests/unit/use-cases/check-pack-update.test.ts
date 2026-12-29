import { describe, expect, it } from 'bun:test';
import type { CatalogVersion } from '../../../src/lib/server/contracts/catalog';
import { pinnedPack } from '../../../src/lib/server/core/pinned-pack';
import { checkPackUpdate, listPackVersions, selectPackUpdate } from '../../../src/lib/server/use-cases/shards/check-pack-update';

const version = (versionId: string, day: number, extra: Partial<CatalogVersion> = {}): CatalogVersion => ({
	platform: 'curseforge', projectId: '1', versionId, versionNumber: versionId, gameVersions: ['1.20.1'], loaders: ['forge'],
	releaseDate: `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`, downloadUrl: '', stable: true, ...extra
});
const installed = version('old', 10);
const pick = (candidates: CatalogVersion[], from = installed, minecraft?: string) => selectPackUpdate([from, ...candidates], from, minecraft)?.versionId ?? null;

describe('selectPackUpdate', () => {
	it('picks the newest release by date, whatever the list order', () => {
		expect(pick([version('a', 11), version('c', 13), version('b', 12)])).toBe('c');
	});

	it('ignores older, equally dated and undated versions', () => {
		expect(pick([version('older', 9), version('same', 10), version('undated', 11, { releaseDate: '' })])).toBeNull();
		expect(pick([version('new', 11)], version('old', 10, { releaseDate: '' }))).toBeNull();
	});

	it('offers prereleases only to a pack already on one', () => {
		const beta = version('beta', 12, { stable: false });
		expect(pick([version('stable', 11), beta])).toBe('stable');
		expect(pick([beta], version('old', 10, { stable: undefined }))).toBeNull();
		expect(pick([beta], version('old', 10, { stable: false }))).toBe('beta');
		expect(pick([version('unknown', 11, { stable: undefined })])).toBe('unknown');
	});

	it('never lowers the Minecraft version, comparing numerically', () => {
		const on = (from: string, to: string) => pick([version('new', 11, { gameVersions: [to] })], version('old', 10, { gameVersions: [from] }));
		expect(on('1.20.1', '1.19.2')).toBeNull();
		expect(on('1.9.4', '1.10')).toBe('new');
		expect(on('1.21.11', '26.1')).toBe('new');
		expect(on('26.1', '1.21.11')).toBeNull();
		expect(on('1.20.1', '1.20')).toBeNull();
		expect(on('1.20.1', '26w05a')).toBeNull();
	});

	it('falls back to the manifest Minecraft version', () => {
		const bare = version('old', 10, { gameVersions: [] });
		expect(pick([version('new', 11)], bare, '1.21.1')).toBeNull();
		expect(pick([version('new', 11)], bare, 'LATEST')).toBe('new');
	});

	it('skips a different loader but not a missing or partly shared list', () => {
		expect(pick([version('new', 11, { loaders: ['mrpack', 'fabric'] })], version('old', 10, { loaders: ['mrpack', 'forge'] }))).toBeNull();
		expect(pick([version('new', 11, { loaders: ['Forge', 'neoforge'] })])).toBe('new');
		expect(pick([version('new', 11, { loaders: [] })])).toBe('new');
	});

	it('skips archived versions and Modrinth files that are not packs', () => {
		expect(pick([version('new', 11, { archived: true })])).toBeNull();
		expect(pick([version('new', 11)], version('old', 10, { archived: true }))).toBe('new');
		expect(pick([version('new', 11, { platform: 'modrinth', downloadUrl: 'https://cdn/x.jar' })])).toBeNull();
	});
});

describe('checkPackUpdate', () => {
	const manifest = (game: object, driver = 'minecraft.curseforge') => ({ driver, game }) as any;
	const catalogs = (over: object) => ({ curseforge: { resolveProjectId: async (slug: string) => (slug === 'pack' ? '1' : 'wrong'), getVersions: async (id: string) => (id === '1' ? [version('new', 11)] : []), ...over } }) as any;

	it('fetches the installed version when the list no longer has it', async () => {
		const asked: unknown[] = [];
		const found = catalogs({ getVersion: async (...args: unknown[]) => { asked.push(args); return installed; } });
		expect(await checkPackUpdate(found, manifest({ curseforgeSlug: 'pack', curseforgeFileId: 'old' }))).toEqual({ versionId: 'new', versionNumber: 'new', minecraftVersion: '1.20.1' });
		expect(asked).toEqual([['old', '1']]);
	});

	it('offers nothing when the installed version cannot be dated', async () => {
		const missing = catalogs({ getVersion: async () => { throw new Error('gone'); } });
		expect(await checkPackUpdate(missing, manifest({ curseforgeSlug: 'pack', curseforgeFileId: 'old' }))).toBeNull();
	});

	it('lists the installed and older versions newest first, marking what is newer', async () => {
		const versions = [version('older', 9), version('new', 11), version('gone', 13, { archived: true }), version('lower', 12, { gameVersions: ['1.19.2'] }), version('undated', 12, { releaseDate: '' })];
		const found = catalogs({ getVersions: async () => versions, getVersion: async () => version('old', 10, { archived: true }) });
		const list = await listPackVersions(found, manifest({ curseforgeSlug: 'pack', curseforgeFileId: 'old' }));
		expect(list.map((entry) => entry.versionId)).toEqual(['lower', 'new', 'old', 'older', 'undated']);
		expect(list.filter((entry) => entry.newer).map((entry) => entry.versionId)).toEqual(['new']);
		expect(list.filter((entry) => entry.recommended).map((entry) => entry.versionId)).toEqual(['new']);
		expect(list.filter((entry) => entry.installed).map((entry) => entry.versionId)).toEqual(['old']);
		expect(await listPackVersions({} as any, manifest({ curseforgeSlug: 'pack' }))).toEqual([]);
	});

	it('treats unpinned packs and other servers as having nothing to update', async () => {
		expect(await checkPackUpdate({} as any, manifest({ curseforgeSlug: 'pack' }))).toBeNull();
		expect(pinnedPack(manifest({ ftbModpackId: '126' }, 'minecraft.ftb'))).toBeNull();
		expect(pinnedPack(manifest({ version: '1.21.1' }, 'minecraft.vanilla'))).toBeNull();
		expect(pinnedPack(manifest({ ftbModpackId: '126', ftbVersionId: '7' }, 'minecraft.ftb'))).toEqual({ platform: 'ftb', project: '126', versionId: '7', versionField: 'ftbVersionId' });
	});
});
