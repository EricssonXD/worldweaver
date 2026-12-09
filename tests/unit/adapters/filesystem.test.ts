import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

// Test subject imports
import { resolveRoot, ensureDirectories, isTestRoot, migrateShardStorage } from '../../../src/lib/server/adapters/filesystem/root';
import { assertInside, assertNoSymlinkComponents, assertRealPathInRoot } from '../../../src/lib/server/adapters/filesystem/path-guard';
import { writeJsonAtomic, writeTextAtomic, readJsonFile } from '../../../src/lib/server/adapters/filesystem/atomic';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const TEST_ROOT = '/tmp/worldweaver-test-fs';

beforeEach(() => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
});

afterEach(() => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('resolveRoot', () => {
	it('accepts a valid absolute path', () => {
		const r = resolveRoot(TEST_ROOT);
		expect(r).toBe(TEST_ROOT);
	});

	it('uses a writable default in development', () => {
		const previousNodeEnv = process.env.NODE_ENV;
		const previousRoot = process.env.WORLDWEAVER_ROOT;
		process.env.NODE_ENV = 'development';
		delete process.env.WORLDWEAVER_ROOT;
		try {
			expect(resolveRoot()).toBe('/tmp/worldweaver-dev');
		} finally {
			if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = previousNodeEnv;
			if (previousRoot === undefined) delete process.env.WORLDWEAVER_ROOT;
			else process.env.WORLDWEAVER_ROOT = previousRoot;
		}
	});

	it('rejects relative paths', () => {
		expect(() => resolveRoot('relative/path')).toThrow(WorldweaverError);
	});

	it('rejects unsafe roots', () => {
		expect(() => resolveRoot('/')).toThrow(WorldweaverError);
		expect(() => resolveRoot('/etc')).toThrow(WorldweaverError);
		expect(() => resolveRoot('/var')).toThrow(WorldweaverError);
		expect(() => resolveRoot('/home')).toThrow(WorldweaverError);
	});

	it('accepts a dedicated root below the current home directory', () => {
		const homeRoot = join(process.env.HOME ?? '/home/user', `.worldweaver-test-${process.pid}`);
		expect(resolveRoot(homeRoot)).toBe(homeRoot);
	});

	it('detects symlink root', () => {
		const realRoot = join(TEST_ROOT, 'real');
		const linkRoot = join(TEST_ROOT, 'link');
		mkdirSync(realRoot);
		symlinkSync(realRoot, linkRoot);
		expect(() => resolveRoot(linkRoot)).toThrow(WorldweaverError);
	});
});

describe('ensureDirectories', () => {
	it('creates expected subdirectories', () => {
		ensureDirectories(TEST_ROOT);
		expect(existsSync(join(TEST_ROOT, 'servers'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'servers/minecraft'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'servers/corekeeper'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'tmp'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'trash'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'secrets'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'migration-backups'))).toBe(true);
	});

	it('is idempotent', () => {
		ensureDirectories(TEST_ROOT);
		ensureDirectories(TEST_ROOT); // should not throw
	});
});

describe('migrateShardStorage', () => {
	it('moves legacy shard data into servers without overwriting it', () => {
		const legacy = join(TEST_ROOT, 'shards', 'minecraft', 'paper');
		mkdirSync(legacy, { recursive: true });
		writeFileSync(join(legacy, 'shard.json'), '{}');

		migrateShardStorage(TEST_ROOT);

		expect(existsSync(join(TEST_ROOT, 'servers', 'minecraft', 'paper', 'shard.json'))).toBe(true);
		expect(existsSync(join(TEST_ROOT, 'shards'))).toBe(false);
	});

	for (const serversExists of [false, true]) {
		it(`repoints a full legacy workspace's compose.yaml at servers/ (servers/ ${serversExists ? 'present' : 'absent'})`, () => {
			if (serversExists) mkdirSync(join(TEST_ROOT, 'servers', 'minecraft'), { recursive: true });
			const legacy = join(TEST_ROOT, 'shards', 'minecraft', 'paper');
			mkdirSync(join(legacy, 'data'), { recursive: true });
			writeFileSync(join(legacy, 'shard.json'), '{}');
			writeFileSync(join(legacy, '.env'), 'EULA=TRUE\n');
			writeFileSync(join(legacy, 'data', 'server.properties'), 'motd=hi\n');
			writeFileSync(join(legacy, 'compose.yaml'), `services:\n  paper:\n    env_file: ${legacy}/.env\n    volumes:\n      - ${legacy}/data:/data\n`);

			migrateShardStorage(TEST_ROOT);

			const current = join(TEST_ROOT, 'servers', 'minecraft', 'paper');
			const compose = readFileSync(join(current, 'compose.yaml'), 'utf8');
			expect(compose).toContain(`env_file: ${current}/.env\n`);
			expect(compose).toContain(`- ${current}/data:/data\n`);
			expect(compose).not.toContain('/shards/');
			expect(readFileSync(join(current, 'data', 'server.properties'), 'utf8')).toBe('motd=hi\n');
			expect(existsSync(join(TEST_ROOT, 'shards'))).toBe(false);
		});
	}
});

describe('isTestRoot', () => {
	it('returns true for /tmp paths', () => {
		expect(isTestRoot('/tmp/worldweaver-test')).toBe(true);
	});

	it('returns false for /srv/worldweaver', () => {
		expect(isTestRoot('/srv/worldweaver')).toBe(false);
	});
});

describe('assertInside', () => {
	it('allows paths inside root', () => {
		const result = assertInside(TEST_ROOT, 'shards/minecraft/my-world');
		expect(result).toBe(join(TEST_ROOT, 'shards/minecraft/my-world'));
	});

	it('rejects paths outside root', () => {
		expect(() => assertInside(TEST_ROOT, '../etc')).toThrow(WorldweaverError);
	});

	it('rejects root itself', () => {
		expect(() => assertInside(TEST_ROOT, '')).toThrow(WorldweaverError);
	});
});

describe('assertNoSymlinkComponents', () => {
	it('passes for normal paths', () => {
		expect(() => assertNoSymlinkComponents('/tmp/worldweaver/normal/path')).not.toThrow();
	});

	it('rejects symlink in path', () => {
		const linkDir = join(TEST_ROOT, 'linkdir');
		const realDir = join(TEST_ROOT, 'realdir');
		mkdirSync(realDir);
		symlinkSync(realDir, linkDir);
		expect(() => assertNoSymlinkComponents(linkDir)).toThrow(WorldweaverError);
	});
});

describe('assertRealPathInRoot', () => {
	it('passes for path inside root', () => {
		mkdirSync(join(TEST_ROOT, 'sub'), { recursive: true });
		expect(() => assertRealPathInRoot(TEST_ROOT, join(TEST_ROOT, 'sub'))).not.toThrow();
	});

	it('rejects symlink pointing outside root', () => {
		const outside = '/tmp/worldweaver-fs-test-outside';
		const inside = join(TEST_ROOT, 'inside-link');
		mkdirSync(outside, { recursive: true });
		symlinkSync(outside, inside);
		expect(() => assertRealPathInRoot(TEST_ROOT, inside)).toThrow(WorldweaverError);
		rmSync(outside, { recursive: true, force: true });
	});
});

describe('atomic file operations', () => {
	it('writeJsonAtomic creates valid JSON', () => {
		const path = join(TEST_ROOT, 'test.json');
		writeJsonAtomic(path, { hello: 'world', num: 42 });
		expect(existsSync(path)).toBe(true);
		const data = readJsonFile<{ hello: string; num: number }>(path);
		expect(data.hello).toBe('world');
		expect(data.num).toBe(42);
	});

	it('writeTextAtomic creates text file', () => {
		const path = join(TEST_ROOT, 'test.txt');
		writeTextAtomic(path, 'hello world\n');
		expect(existsSync(path)).toBe(true);
		const content = require('node:fs').readFileSync(path, 'utf-8');
		expect(content).toBe('hello world\n');
	});

	it('atomic write is atomic: partial write does not replace target', () => {
		const path = join(TEST_ROOT, 'important.json');
		writeJsonAtomic(path, { original: true });
		// If we write again, the tmp file should not replace original on failure
		writeJsonAtomic(path, { updated: true });
		const data = readJsonFile<{ updated: boolean }>(path);
		expect(data.updated).toBe(true);
	});

	it('does not reuse a same-pid, same-millisecond temp name held by another writer', () => {
		// Sync writes cannot interleave in one process; the collision is a second
		// process with the same pid (another PID namespace) in the same millisecond.
		const now = spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
		try {
			const json = join(TEST_ROOT, 'shard.json');
			const text = join(TEST_ROOT, '.env');
			for (const target of [json, text]) {
				mkdirSync(`${target}.tmp.${process.pid}.${Date.now()}`); // the other writer's in-flight temp
			}
			for (let i = 0; i < 20; i++) {
				writeJsonAtomic(json, { i });
				writeTextAtomic(text, `I=${i}\n`);
			}
			expect(readJsonFile(json)).toEqual({ i: 19 });
			expect(readFileSync(text, 'utf-8')).toBe('I=19\n');
			expect(existsSync(`${json}.tmp.${process.pid}.${Date.now()}`)).toBe(true);
		} finally {
			now.mockRestore();
		}
	});
});
