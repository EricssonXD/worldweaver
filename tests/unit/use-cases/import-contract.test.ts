import { describe, expect, it } from 'bun:test';
import {
	detectImportRuntimeHints,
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

	it('accepts regular runtime files while still rejecting entries outside data', () => {
		for (const path of ['data/server.properties', 'data/mods/example.jar', 'data/libraries/a.jar', 'data/logs/latest.log', 'data/.env', 'data/shard.json']) {
			expect(() => validateImportArchive([{ path: 'data', kind: 'directory' }, path])).not.toThrow();
		}
		expect(() => validateImportArchive([{ path: 'data', kind: 'directory' }, 'compose.yaml'])).toThrow(WorldweaverError);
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

	it('does not mistake a NeoForge loader version for Minecraft', () => {
		const hints = detectImportRuntimeHints([
			{ path: 'Server/libraries/net/neoforged/neoforge/21.1.216/unix_args.txt', kind: 'file' }
		], { 'Server/manifest.json': 'minecraftVersion: 1.21.1\nmodloader: NeoForge\nmodloaderVersion: 21.1.216' });
		expect(hints.driver?.value).toBe('minecraft.neoforge');
		expect(hints.minecraftVersion).toMatchObject({ value: '1.21.1' });
		expect(hints.loaderVersion?.value).toBe('21.1.216');
		expect(hints.conflicts).toEqual([]);
	});

	it('detects a server JAR for the custom runtime', () => {
		const hints = detectImportRuntimeHints([{ path: 'data/server.jar', kind: 'file', size: 10 }]);
		expect(hints.customServer?.value).toBe('server.jar');
		expect(hints.runtimeAvailable).toBe(true);
	});

	it('leaves the JAR unresolved when runtime metadata is absent', () => {
		expect(detectImportRuntimeHints([]).customServer).toBeUndefined();
	});

	it('only detects root-level JARs and asks when multiple remain', () => {
		expect(detectImportRuntimeHints([
			{ path: 'data/server.jar', kind: 'file' },
			{ path: 'data/mods/example.jar', kind: 'file' }
		]).customServer?.value).toBe('server.jar');
		expect(detectImportRuntimeHints([
			{ path: 'data/mods/server.jar', kind: 'file' }
		]).customServer).toBeUndefined();
		expect(detectImportRuntimeHints([
			{ path: 'data/a.jar', kind: 'file' },
			{ path: 'data/b.jar', kind: 'file' },
			{ path: 'data/mods/ignored.jar', kind: 'file' }
		]).customServer).toBeUndefined();
	});

	it('fails closed on conflicting runtime markers', () => {
		const hints = detectImportRuntimeHints([
			{ path: 'paper-1.21.1.jar', kind: 'file' },
			{ path: 'fabric-server-launch.jar', kind: 'file' },
			{ path: 'forge-1.20.1.jar', kind: 'file' }
		]);
		expect(hints.driver).toBeUndefined();
		expect(hints.minecraftVersion).toBeUndefined();
		expect(hints.conflicts).toEqual(expect.arrayContaining([
			expect.objectContaining({ field: 'driver' }),
			expect.objectContaining({ field: 'minecraftVersion' })
		]));
	});
});
