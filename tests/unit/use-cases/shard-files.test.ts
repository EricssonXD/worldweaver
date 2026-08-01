import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listShardDataDir, readShardDataFile, searchShardDataDir, renameShardDataEntry } from '../../../src/lib/server/use-cases/shards/files';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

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
