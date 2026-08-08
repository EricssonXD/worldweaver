import { describe, expect, it } from 'bun:test';
import {
	inspectImportInventory,
	validateImportArchive,
	IMPORT_ARCHIVE_SCHEMA_VERSION
} from '../../../src/lib/server/use-cases/imports/contract';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const validEntries = [
	{ path: 'data', kind: 'directory' as const },
	{ path: 'data/world', kind: 'directory' as const },
	{ path: 'data/world/level.dat', size: 120 },
	{ path: 'data/world/playerdata/player.dat', size: 80 },
	{ path: 'data/world_nether/region/r.0.0.mca', size: 40 },
	{ path: 'data/config', kind: 'directory' as const },
	{ path: 'data/config/example.toml', size: 12 },
	{ path: 'data/ops.json', size: 2 }
];

describe('import archive contract', () => {
	it('accepts version one data-rooted world archives and optional paths', () => {
		const result = validateImportArchive({ schemaVersion: IMPORT_ARCHIVE_SCHEMA_VERSION, entries: validEntries });
		expect(result.schemaVersion).toBe(1);
		expect(result.includedPaths).toContain('data/world/playerdata/player.dat');
		expect(result.optionalPaths).toContain('data/config/example.toml');
		expect(result.entries.every((entry) => entry.path === 'data' || entry.path.startsWith('data/'))).toBe(true);
	});

	it('rejects missing data root, traversal, absolute, and malformed paths', () => {
		expect(() => inspectImportInventory([])).toThrow(WorldweaverError);
		for (const entries of [
			['world/level.dat'],
			['data'],
			['data/world/../server.properties'],
			['/data/world/level.dat'],
			['data\\world\\level.dat'],
			['data/world/level\u0000.dat']
		]) {
			expect(() => validateImportArchive(entries)).toThrow(WorldweaverError);
		}
	});

	it('rejects forbidden runtime and Worldweaver artifacts', () => {
		for (const path of [
			'data/server.properties',
			'data/mods/example.jar',
			'data/libraries/a.jar',
			'data/logs/latest.log',
			'data/crash-reports/crash.txt',
			'data/.env',
			'data/shard.json',
			'compose.yaml'
		]) {
			expect(() => validateImportArchive(['data', path])).toThrow(WorldweaverError);
		}
	});

	it('rejects duplicate and case-colliding entries', () => {
		expect(() => validateImportArchive(['data', 'data/world/a', 'data/world/a'])).toThrow(WorldweaverError);
		expect(() => validateImportArchive(['data', 'data/world/a', 'data/world/A'])).toThrow(WorldweaverError);
	});

	it('returns a bounded inventory and marks all suggestions unverified', () => {
		const inventory = inspectImportInventory(validEntries, {
			displayName: 'Source server',
			minecraftVersion: '1.21.1',
			memoryMb: 8192
		});
		expect(inventory.bounded).toBe(true);
		expect(inventory.entriesScanned).toBe(validEntries.length);
		expect(inventory.dimensions).toEqual({ overworld: true, nether: true, theEnd: false });
		expect(inventory.suggestions.displayName).toMatchObject({ value: 'Source server', verified: false });
		expect(inventory.suggestions.minecraftVersion).toMatchObject({ value: '1.21.1', verified: false });
		expect(inventory.suggestions.memoryMb).toMatchObject({ value: 8192, verified: false });
	});
});
