import { describe, expect, it } from 'bun:test';
import { validateImportCompatibility } from '../../../src/lib/server/use-cases/imports/compatibility';
import { WorldweaverError } from '../../../src/lib/server/core/errors';
import type { Catalog, CatalogVersion } from '../../../src/lib/server/contracts/catalog';

const version: CatalogVersion = {
	platform: 'modrinth',
	projectId: 'pack-project',
	versionId: 'pack-version',
	versionNumber: '1.0.0',
	gameVersions: ['1.21.1'],
	loaders: ['fabric'],
	releaseDate: '2026-01-01T00:00:00Z',
	downloadUrl: 'https://example.invalid/pack.mrpack'
};

function catalogFor(result: CatalogVersion | Error = version): Catalog {
	return {
		name: 'test',
		search: async () => [],
		searchPage: async () => ({ results: [], totalHits: 0, offset: 0, limit: 1, hasNextPage: false }),
		getVersions: async () => [version],
		getVersion: async () => {
			if (result instanceof Error) throw result;
			return result;
		},
		getGameVersions: async () => ['1.21.1']
	};
}

function target(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		driver: 'minecraft.modrinth',
		game: {
			version: '1.21.1',
			modpackProjectId: 'pack-project',
			modpackVersionId: 'pack-version'
		},
		...overrides
	};
}

describe('import compatibility', () => {
	it('accepts an exact Modrinth Fabric target from authoritative metadata', async () => {
		await expect(validateImportCompatibility({ target: target(), catalog: catalogFor() })).resolves.toMatchObject({
			compatible: true,
			loader: 'fabric',
			modpackVersionId: 'pack-version'
		});
	});

	it('rejects known non-Modrinth and unknown target drivers', async () => {
		await expect(validateImportCompatibility({ target: target({ driver: 'minecraft.paper' }), catalog: catalogFor() })).rejects.toMatchObject({
			code: 'IMPORT_TARGET_UNSUPPORTED'
		});
		await expect(validateImportCompatibility({ target: target({ driver: 'fabric.arbitrary' }), catalog: catalogFor() })).rejects.toMatchObject({
			code: 'IMPORT_TARGET_UNSUPPORTED'
		});
	});

	it('requires exact selected version metadata', async () => {
		await expect(validateImportCompatibility({ target: target({ game: { version: '1.20.1', modpackProjectId: 'pack-project', modpackVersionId: 'pack-version' } }), catalog: catalogFor() })).rejects.toMatchObject({
			code: 'IMPORT_TARGET_INCOMPATIBLE'
		});
	});

	it('fails closed when loader metadata cannot be verified', async () => {
		await expect(validateImportCompatibility({ target: target() })).rejects.toMatchObject({ code: 'IMPORT_LOADER_UNVERIFIED' });
		await expect(validateImportCompatibility({ target: target(), catalog: catalogFor(new Error('offline')) })).rejects.toMatchObject({
			code: 'IMPORT_LOADER_UNVERIFIED'
		});
	});

	it('rejects authoritative non-Fabric versions', async () => {
		await expect(validateImportCompatibility({
			target: target(),
			catalog: catalogFor({ ...version, loaders: ['forge'] })
		})).rejects.toMatchObject({ code: 'IMPORT_TARGET_INCOMPATIBLE' });
	});

	it('rejects missing exact target runtime fields', async () => {
		await expect(validateImportCompatibility({
			target: target({ game: { version: '1.21.1' } }),
			catalog: catalogFor()
		})).rejects.toMatchObject({ code: 'IMPORT_TARGET_INCOMPATIBLE' });
	});
});
