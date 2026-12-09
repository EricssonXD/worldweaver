import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertExtraModsAllowPackUpdate, assertExtraModsReady, installedExtraModPack, installExtraMod, listExtraMods, prepareExtraModsMount, removeExtraMod } from '../../../src/lib/server/adapters/filesystem/extra-mods';
import { EXTRA_MODS_COPY_MANIFEST, EXTRA_MODS_DIRECTORY } from '../../../src/lib/server/core/extra-mods';
import type { ShardManifestV1 } from '../../../src/lib/server/core/shard';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import { generateCompose } from '../../../src/lib/server/adapters/compose/write-shard';
import { modJar } from '../../helpers/mod-jar';

let root: string;
let data: string;
let shard: ShardManifestV1;
const packMarker = '.modrinth-modpack-manifest.json';
const packData = { versionId: 'packA', dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.16.0' }, files: ['mods/missing.jar', 'mods/pack.jar'] };

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'worldweaver-test-extras-'));
	data = join(root, 'data');
	mkdirSync(join(data, 'mods'), { recursive: true });
	writeFileSync(join(data, packMarker), JSON.stringify(packData));
	writeFileSync(join(data, 'mods', 'pack.jar.disabled'), modJar('owned'));
	shard = {
		schemaVersion: 1, id: 'extra', slug: 'extra', displayName: 'Extra', driver: 'minecraft.modrinth', createdAt: new Date().toISOString(),
		runtime: { projectName: 'ww-extra', containerName: 'ww-extra', image: 'itzg/minecraft-server:java17', resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 }, ports: [{ name: 'game', hostPort: 25570, containerPort: 25565, protocol: 'tcp' }] },
		game: { version: 'LATEST', modpackProjectId: 'projectA', modpackVersionId: 'packA', disabledMods: ['mods/pack.jar'] }
	};
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('managed extra mods', () => {
	it.each(['forge', 'neoforge'] as const)('accepts %s metadata with a comment after the mods header', (loader) => {
		writeFileSync(join(data, packMarker), JSON.stringify({ ...packData, dependencies: { minecraft: '1.20.1', [loader]: '1.0' } }));
		installExtraMod(data, shard, 'extra.jar', modJar('extra', '1.20.1', loader));
		expect(listExtraMods(data)).toEqual(['extra.jar']);
	});
	it('rejects unsafe names, bad structures, incompatible versions and installed or disabled pack collisions', () => {
		const jar = modJar('extra');
		expect(() => installExtraMod(data, shard, '../escape.jar', jar)).toThrow('plain .jar filename');
		expect(() => installExtraMod(data, shard, 'broken.jar', Buffer.from('PK\x03\x04'))).toThrow('supported Minecraft mod JAR');
		expect(() => installExtraMod(data, shard, 'too-big.jar', Buffer.alloc(15 * 1024 * 1024 + 1))).toThrow('15 MiB');
		expect(() => installExtraMod(data, shard, 'wrong.jar', modJar('other', '1.21.1'))).toThrow('does not match');
		expect(() => installExtraMod(data, shard, 'missing.jar', jar)).toThrow('uses that filename');
		expect(() => installExtraMod(data, shard, 'PACK.jar', jar)).toThrow('uses that filename');
		expect(() => installExtraMod(data, shard, 'renamed.jar', modJar('owned'))).toThrow('same mod ID');
		expect(listExtraMods(data)).toEqual([]);
	});

	it.each(['fabric', 'quilt'] as const)('rejects %s JARs marked client-only', (loader) => {
		writeFileSync(join(data, packMarker), JSON.stringify({ ...packData, dependencies: { minecraft: '1.20.1', [`${loader}-loader`]: '1.0' } }));
		expect(() => installExtraMod(data, shard, 'client.jar', modJar('client', '1.20.1', loader, 'client'))).toThrow('client-only');
		expect(listExtraMods(data)).toEqual([]);
	});

	it('skips oversized installed JAR descriptors but still reserves their filenames', () => {
		const large = join(data, 'mods', 'large.jar');
		writeFileSync(large, 'existing');
		truncateSync(large, 64 * 1024 * 1024 + 1);
		expect(() => installExtraMod(data, shard, 'large.jar', modJar('extra'))).toThrow('uses that filename');
		installExtraMod(data, shard, 'extra.jar', modJar('extra'));
		expect(listExtraMods(data)).toEqual(['extra.jar']);
	});

	it('adds atomically, preserves the mount and only removes verified copies while keeping pack mods', () => {
		installExtraMod(data, shard, 'extra.jar', modJar('extra'));
		expect(() => installExtraMod(data, shard, 'extra.jar', modJar('other'))).toThrow('uses that filename');
		expect(readFileSync(join(data, EXTRA_MODS_DIRECTORY, 'extra.jar'))).toEqual(modJar('extra'));
		expect(listExtraMods(data)).toEqual(['extra.jar']);
		expect(existsSync(join(data, 'mods', 'extra.jar'))).toBe(false);
		generateCompose(root, shard, ModrinthDriver);
		const compose = readFileSync(join(root, 'compose.yaml'), 'utf8');
		expect(compose).toContain('MODS: /extras');
		expect(compose).toContain(`source: "${join(data, EXTRA_MODS_DIRECTORY)}"\n        target: /extras\n        read_only: true`);
		expect(() => removeExtraMod(data, shard, 'pack.jar')).toThrow('Extra mod not found');
		expect(() => assertExtraModsAllowPackUpdate(data)).toThrow('Remove extra mods');
		const runtime = join(data, 'mods', 'extra.jar');
		const tracker = join(data, 'mods', EXTRA_MODS_COPY_MANIFEST);
		writeFileSync(tracker, JSON.stringify({ files: ['extra.jar'] }));
		writeFileSync(runtime, modJar('unrelated'));
		expect(() => prepareExtraModsMount(data, shard)).toThrow('does not match its managed source');
		expect(() => removeExtraMod(data, shard, 'extra.jar')).toThrow('does not match its managed source');
		expect(readFileSync(runtime)).toEqual(modJar('unrelated'));
		expect(existsSync(tracker)).toBe(true);
		writeFileSync(runtime, modJar('extra'));
		writeFileSync(join(data, packMarker), JSON.stringify({ ...packData, files: [...packData.files, 'mods/extra.jar'] }));
		expect(() => removeExtraMod(data, shard, 'extra.jar')).toThrow('overlaps a pack-owned mod');
		writeFileSync(join(data, packMarker), JSON.stringify(packData));
		removeExtraMod(data, shard, 'extra.jar');
		expect(existsSync(runtime)).toBe(false);
		expect(existsSync(tracker)).toBe(false);
		expect(existsSync(join(data, 'mods', 'pack.jar.disabled'))).toBe(true);
		expect(() => assertExtraModsAllowPackUpdate(data)).not.toThrow();
		prepareExtraModsMount(data, shard);
		generateCompose(root, shard, ModrinthDriver);
		expect(readFileSync(join(root, 'compose.yaml'), 'utf8')).toBe(compose);
	});

	it('refuses to run image cleanup for a legacy tracked JAR with no staged source', () => {
		writeFileSync(join(data, 'mods', EXTRA_MODS_COPY_MANIFEST), JSON.stringify({ files: ['legacy.jar'] }));
		const legacy = join(data, 'mods', 'legacy.jar');
		writeFileSync(legacy, modJar('legacy'));
		expect(() => assertExtraModsReady(data, shard)).toThrow('no managed source');
		expect(readFileSync(legacy)).toEqual(modJar('legacy'));
	});

	it('rejects symlink storage rather than writing beyond the shard', () => {
		const outside = join(root, 'outside');
		mkdirSync(outside);
		symlinkSync(outside, join(data, EXTRA_MODS_DIRECTORY));
		expect(() => installExtraMod(data, shard, 'extra.jar', modJar('extra'))).toThrow('symbolic link');
		expect(existsSync(join(outside, 'extra.jar'))).toBe(false);
	});

	it('uses the installed release, not editable Minecraft settings, including CurseForge pins', () => {
		expect(installedExtraModPack(data, shard)).toMatchObject({ minecraft: '1.20.1', loader: 'fabric' });
		expect(() => installedExtraModPack(data, { ...shard, game: { ...shard.game, modpackVersionId: 'different' } })).toThrow('pinned pack once');
		shard = { ...shard, driver: 'minecraft.curseforge', game: { curseforgeSlug: 'cf-pack', curseforgeFileId: '123' } };
		writeFileSync(join(data, '.curseforge-manifest.json'), JSON.stringify({ slug: 'cf-pack', fileId: 123, minecraftVersion: '1.21.1', modLoaderId: 'neoforge-21.1.77', files: [] }));
		expect(installedExtraModPack(data, shard)).toMatchObject({ minecraft: '1.21.1', loader: 'neoforge' });
		writeFileSync(join(data, '.curseforge-manifest.json'), JSON.stringify({ slug: 'cf-pack', fileId: 123, minecraftVersion: '1.20.1', modLoaderId: 'fabric-0.19.5', files: [] }));
		expect(installedExtraModPack(data, shard)).toMatchObject({ minecraft: '1.20.1', loader: 'fabric' });
	});
});
