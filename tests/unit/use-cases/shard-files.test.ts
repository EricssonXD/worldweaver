import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	copyShardDataEntries,
	copyShardDataEntry,
	createShardDataEntry,
	deleteShardDataEntries,
	deleteShardDataEntry,
	listShardDataDir,
	moveShardDataEntries,
	moveShardDataEntry,
	readShardDataFile,
	searchShardDataDir,
	renameShardDataEntry,
	saveShardDataStream,
	writeShardDataFile
} from '../../../src/lib/server/use-cases/shards/files';
import { WorldweaverError } from '../../../src/lib/server/core/errors';
import { assertNoSymlinkComponents } from '../../../src/lib/server/adapters/filesystem/path-guard';
import { EXTRA_MODS_COPY_MANIFEST, EXTRA_MODS_DIRECTORY } from '../../../src/lib/server/core/extra-mods';

let dataDir: string;

beforeAll(() => {
	dataDir = mkdtempSync(join(tmpdir(), 'worldweaver-files-'));
	mkdirSync(join(dataDir, 'world'));
	writeFileSync(join(dataDir, 'server.properties'), 'motd=Hello World\n');
	writeFileSync(join(dataDir, 'world', 'level.dat'), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
	// 600 KiB of 'a' — larger than the 512 KiB preview cap
	writeFileSync(join(dataDir, 'big.log'), Buffer.alloc(600 * 1024, 0x61));
	symlinkSync('/etc', join(dataDir, 'escape'));
});

afterAll(() => {
	rmSync(dataDir, { recursive: true, force: true });
});

describe('listShardDataDir', () => {
	it('lists the root with directories first', () => {
		const { path, entries } = listShardDataDir(dataDir, '');
		expect(path).toBe('');
		const names = entries.map(e => e.name);
		expect(names[0]).toBe('world');
		expect(names).toContain('server.properties');
		expect(names).toContain('big.log');
		expect(names).not.toContain('escape'); // symlinks omitted
	});

	it('lists a subdirectory', () => {
		const { path, entries } = listShardDataDir(dataDir, 'world');
		expect(path).toBe('world');
		expect(entries.map(e => e.name)).toEqual(['level.dat']);
		expect(entries[0].isDirectory).toBe(false);
	});

	it('treats a missing directory as empty', () => {
		expect(listShardDataDir(dataDir, 'missing').entries).toEqual([]);
	});

	it('rejects traversal and absolute paths', () => {
		for (const bad of ['..', '../shard.json', 'world/../../shard.json', '/etc', '/etc/passwd']) {
			expect(() => listShardDataDir(dataDir, bad)).toThrow(WorldweaverError);
		}
	});

	it('rejects symlink escape', () => {
		expect(() => listShardDataDir(dataDir, 'escape/passwd')).toThrow(WorldweaverError);
	});

	it('rejects listing a file', () => {
		expect(() => listShardDataDir(dataDir, 'server.properties')).toThrow(WorldweaverError);
	});
});

describe('readShardDataFile', () => {
	it('reads a text file', () => {
		const { content, truncated, binary } = readShardDataFile(dataDir, 'server.properties');
		expect(content).toBe('motd=Hello World\n');
		expect(truncated).toBe(false);
		expect(binary).toBe(false);
	});

	it('reads a file in a subdirectory', () => {
		const { binary } = readShardDataFile(dataDir, 'world/level.dat');
		expect(binary).toBe(true); // invalid UTF-8 + NUL bytes
	});

	it('truncates files larger than the preview cap', () => {
		const { truncated, content } = readShardDataFile(dataDir, 'big.log');
		expect(truncated).toBe(true);
		expect(content.length).toBe(512 * 1024);
	});

	it('does not truncate files under the cap', () => {
		const { truncated, content } = readShardDataFile(dataDir, 'server.properties', 2);
		expect(truncated).toBe(true); // cap is a parameter; 9 bytes > 2
		expect(content.length).toBe(2);
	});

	it('rejects traversal, absolute paths, and symlink escape', () => {
		for (const bad of ['../shard.json', '/etc/passwd', 'escape/passwd']) {
			expect(() => readShardDataFile(dataDir, bad)).toThrow(WorldweaverError);
		}
	});

	it('throws on missing files and directories', () => {
		expect(() => readShardDataFile(dataDir, 'nope.txt')).toThrow(WorldweaverError);
		expect(() => readShardDataFile(dataDir, 'world')).toThrow(WorldweaverError);
	});
});

describe('searchShardDataDir', () => {
	it('finds files by case-insensitive substring', () => {
		const results = searchShardDataDir(dataDir, 'PROPERTIES');
		expect(results.map(r => r.path)).toContain('server.properties');
	});

	it('returns relative paths for nested matches', () => {
		const results = searchShardDataDir(dataDir, 'level');
		expect(results.map(r => r.path)).toContain('world/level.dat');
	});

	it('searches only the selected subtree with root-relative paths', () => {
		expect(searchShardDataDir(dataDir, 'level', { path: 'world' }).map(r => r.path)).toEqual(['world/level.dat']);
		expect(searchShardDataDir(dataDir, 'properties', { path: 'world' })).toEqual([]);
	});

	it('rejects unsafe or non-directory search paths', () => {
		for (const path of ['../', '/etc', 'escape', 'escape/passwd', 'server.properties']) {
			expect(() => searchShardDataDir(dataDir, 'a', { path })).toThrow(WorldweaverError);
		}
	});

	it('skips symlinks', () => {
		expect(searchShardDataDir(dataDir, 'escape')).toEqual([]);
	});

	it('returns nothing for an empty query', () => {
		expect(searchShardDataDir(dataDir, '')).toEqual([]);
	});

	it('caps results and depth', () => {
		const limited = searchShardDataDir(dataDir, 'a', { maxResults: 3 });
		expect(limited.length).toBeLessThanOrEqual(3);
		expect(() => searchShardDataDir(dataDir, 'a', { maxDepth: 0 })).not.toThrow();
	});
});

describe('dangling symlinks inside /data', () => {
	let root: string;
	let data: string;
	let outside: string;

	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), 'worldweaver-test-dangling-'));
		data = join(root, 'data');
		outside = join(root, 'outside');
		mkdirSync(data);
		writeFileSync(join(data, 'source.txt'), 'source');
		// Both point outside /data at paths that do not exist yet.
		symlinkSync(join(outside, 'file.txt'), join(data, 'dangling-file'));
		symlinkSync(join(outside, 'dir'), join(data, 'dangling-dir'));
	});

	afterAll(() => rmSync(root, { recursive: true, force: true }));

	it('is rejected by every write path and creates nothing outside /data', async () => {
		for (const path of [join(data, 'dangling-file'), join(data, 'dangling-dir', 'x')]) {
			expect(() => assertNoSymlinkComponents(path)).toThrow(WorldweaverError);
		}
		for (const target of ['dangling-file', 'dangling-dir/x.txt']) {
			await expect(saveShardDataStream(data, target, [new Uint8Array([1])], 10)).rejects.toThrow(WorldweaverError);
			expect(() => copyShardDataEntry(data, 'source.txt', target)).toThrow(WorldweaverError);
			expect(() => createShardDataEntry(data, target)).toThrow(WorldweaverError);
			expect(() => createShardDataEntry(data, target, true)).toThrow(WorldweaverError);
			expect(() => moveShardDataEntry(data, 'source.txt', target)).toThrow(WorldweaverError);
		}
		expect(() => renameShardDataEntry(data, '', 'source.txt', 'dangling-file')).toThrow(WorldweaverError);
		expect(existsSync(outside)).toBe(false);
		// Nothing replaced the links or moved the source.
		expect(lstatSync(join(data, 'dangling-file')).isSymbolicLink()).toBe(true);
		expect(readFileSync(join(data, 'source.txt'), 'utf8')).toBe('source');
	});
});

describe('shard data mutations', () => {
	let mutationDir: string;

	beforeAll(() => {
		mutationDir = mkdtempSync(join(tmpdir(), 'worldweaver-mutations-'));
		mkdirSync(join(mutationDir, 'source-dir'));
		writeFileSync(join(mutationDir, 'source.txt'), 'source');
		writeFileSync(join(mutationDir, 'source-dir', 'nested.txt'), 'nested');
	});

	afterAll(() => rmSync(mutationDir, { recursive: true, force: true }));

	it('creates files and directories', () => {
		createShardDataEntry(mutationDir, 'new/note.txt');
		createShardDataEntry(mutationDir, 'new/folder', true);
		expect(existsSync(join(mutationDir, 'new/note.txt'))).toBe(true);
		expect(existsSync(join(mutationDir, 'new/folder'))).toBe(true);
	});

	it('uploads binary files without overwriting existing entries', async () => {
		await saveShardDataStream(mutationDir, 'upload.bin', [new Uint8Array([0, 255, 1])], 10);
		expect(readFileSync(join(mutationDir, 'upload.bin'))).toEqual(new Uint8Array([0, 255, 1]));
		await expect(saveShardDataStream(mutationDir, 'upload.bin', [new Uint8Array([2])], 10)).rejects.toThrow(WorldweaverError);
	});

	it('writes, copies, moves, and deletes guarded entries', () => {
		writeShardDataFile(mutationDir, 'source.txt', 'updated');
		copyShardDataEntry(mutationDir, 'source.txt', 'copy.txt');
		moveShardDataEntry(mutationDir, 'copy.txt', 'moved/copy.txt');
		deleteShardDataEntry(mutationDir, 'moved');
		expect(existsSync(join(mutationDir, 'moved'))).toBe(false);
		expect(readFileSync(join(mutationDir, 'source.txt'), 'utf8')).toBe('updated');
	});

	it('rejects saving over a file larger than the 512 KiB editor preview', () => {
		const original = Buffer.alloc(512 * 1024 + 1, 'a');
		writeFileSync(join(mutationDir, 'big.log'), original);
		expect(() => writeShardDataFile(mutationDir, 'big.log', 'truncated preview')).toThrow('too large to edit');
		expect(readFileSync(join(mutationDir, 'big.log')).equals(original)).toBe(true);
	});

	it('copies directories recursively', () => {
		copyShardDataEntry(mutationDir, 'source-dir', 'copy-dir');
		expect(readFileSync(join(mutationDir, 'copy-dir', 'nested.txt'), 'utf8')).toBe('nested');
	});

	it('copies, moves, and deletes multiple entries through one destination directory', () => {
		mkdirSync(join(mutationDir, 'batch-target'));
		copyShardDataEntries(mutationDir, ['source.txt', 'source-dir'], 'batch-target');
		expect(existsSync(join(mutationDir, 'batch-target', 'source.txt'))).toBe(true);
		expect(existsSync(join(mutationDir, 'batch-target', 'source-dir', 'nested.txt'))).toBe(true);

		mkdirSync(join(mutationDir, 'batch-moved'));
		moveShardDataEntries(mutationDir, ['batch-target/source.txt', 'batch-target/source-dir'], 'batch-moved');
		expect(existsSync(join(mutationDir, 'batch-moved', 'source.txt'))).toBe(true);
		expect(existsSync(join(mutationDir, 'batch-moved', 'source-dir'))).toBe(true);

		deleteShardDataEntries(mutationDir, ['batch-moved/source.txt', 'batch-moved/source-dir']);
		expect(existsSync(join(mutationDir, 'batch-moved'))).toBe(true);
	});

	it('preflights batch conflicts and rejects moving a directory into itself', () => {
		expect(() => copyShardDataEntries(mutationDir, ['source.txt', 'missing.txt'], 'batch-preflight')).toThrow(WorldweaverError);
		expect(existsSync(join(mutationDir, 'batch-preflight', 'source.txt'))).toBe(false);
		expect(() => moveShardDataEntry(mutationDir, 'source-dir', 'source-dir/child')).toThrow(WorldweaverError);
	});

	it('protects installed and pending extras and the mods directory in batch and single writes', async () => {
		mkdirSync(join(mutationDir, 'mods'));
		mkdirSync(join(mutationDir, EXTRA_MODS_DIRECTORY));
		const file = (path: string) => join(mutationDir, path);
		writeFileSync(file(`${EXTRA_MODS_DIRECTORY}/pending.jar`), 'pending');
		writeFileSync(file(`mods/${EXTRA_MODS_COPY_MANIFEST}`), JSON.stringify({ files: ['tracked.jar'] }));
		writeFileSync(file('mods/tracked.jar'), 'tracked');
		const deny = 'Manage extra mods';
		expect(() => writeShardDataFile(mutationDir, 'mods/tracked.jar', 'replacement')).toThrow(deny);
		await expect(saveShardDataStream(mutationDir, 'mods/pending.jar', [new Uint8Array()], 10)).rejects.toThrow(deny);
		expect(() => createShardDataEntry(mutationDir, 'mods/pending.jar/nested')).toThrow(deny);
		expect(() => renameShardDataEntry(mutationDir, '', 'mods', 'renamed')).toThrow(deny);
		for (const transfer of [copyShardDataEntries, moveShardDataEntries]) {
			expect(() => transfer(mutationDir, ['source.txt', 'mods'], 'cart')).toThrow(deny);
			expect(existsSync(file('cart'))).toBe(false);
		}
		expect(() => deleteShardDataEntries(mutationDir, ['source.txt', 'mods'])).toThrow(deny);
		expect(existsSync(file('source.txt'))).toBe(true);
		createShardDataEntry(mutationDir, 'mods/ordinary.txt');
		writeShardDataFile(mutationDir, 'mods/ordinary.txt', 'edited');
		expect(listShardDataDir(mutationDir, 'mods').entries.map(({ name }) => name)).toEqual(['ordinary.txt', 'tracked.jar']);
		expect(readShardDataFile(mutationDir, 'mods/ordinary.txt').content).toBe('edited');
	});

	it('rejects conflicts, missing entries, and traversal', () => {
		expect(() => createShardDataEntry(mutationDir, 'source.txt')).toThrow(WorldweaverError);
		expect(() => copyShardDataEntry(mutationDir, 'missing', 'copy')).toThrow(WorldweaverError);
		expect(() => deleteShardDataEntry(mutationDir, '../outside')).toThrow(WorldweaverError);
		expect(() => writeShardDataFile(mutationDir, 'source-dir', 'nope')).toThrow(WorldweaverError);
	});
});

describe('renameShardDataEntry', () => {
	let renameDir: string;

	beforeAll(() => {
		renameDir = mkdtempSync(join(tmpdir(), 'worldweaver-rename-'));
		writeFileSync(join(renameDir, 'old.txt'), 'x');
		mkdirSync(join(renameDir, 'olddir'));
		writeFileSync(join(renameDir, 'other.txt'), 'y');
		symlinkSync('/etc', join(renameDir, 'link'));
	});

	afterAll(() => {
		rmSync(renameDir, { recursive: true, force: true });
	});

	it('renames a file in the root', () => {
		renameShardDataEntry(renameDir, '', 'old.txt', 'new.txt');
		expect(existsSync(join(renameDir, 'new.txt'))).toBe(true);
		expect(existsSync(join(renameDir, 'old.txt'))).toBe(false);
	});

	it('renames a directory', () => {
		renameShardDataEntry(renameDir, '', 'olddir', 'newdir');
		expect(existsSync(join(renameDir, 'newdir'))).toBe(true);
		expect(existsSync(join(renameDir, 'olddir'))).toBe(false);
	});

	it('renames a file inside a subdirectory', () => {
		writeFileSync(join(renameDir, 'newdir', 'nested.txt'), 'z');
		renameShardDataEntry(renameDir, 'newdir', 'nested.txt', 'renamed.txt');
		expect(existsSync(join(renameDir, 'newdir', 'renamed.txt'))).toBe(true);
	});

	it('rejects traversal names', () => {
		for (const bad of ['../evil', '../../evil', '..']) {
			expect(() => renameShardDataEntry(renameDir, '', 'other.txt', bad)).toThrow(WorldweaverError);
		}
	});

	it('rejects names with separators', () => {
		expect(() => renameShardDataEntry(renameDir, '', 'other.txt', 'a/b')).toThrow(WorldweaverError);
	});

	it('rejects empty and same-name targets', () => {
		expect(() => renameShardDataEntry(renameDir, '', 'other.txt', '')).toThrow(WorldweaverError);
		expect(() => renameShardDataEntry(renameDir, '', 'other.txt', 'other.txt')).toThrow(WorldweaverError);
	});

	it('rejects renaming a symlink source', () => {
		expect(() => renameShardDataEntry(renameDir, '', 'link', 'moved')).toThrow(WorldweaverError);
	});

	it('rejects missing sources', () => {
		expect(() => renameShardDataEntry(renameDir, '', 'ghost.txt', 'new.txt')).toThrow(WorldweaverError);
	});

	it('rejects traversal in the directory path', () => {
		expect(() => renameShardDataEntry(renameDir, '../outside', 'other.txt', 'new.txt')).toThrow(WorldweaverError);
	});
});
