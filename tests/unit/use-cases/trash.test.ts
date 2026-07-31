import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listTrash, purgeTrashEntry } from '../../../src/lib/server/use-cases/shards/trash';
import { MANAGED_LABELS } from '../../../src/lib/server/core/reconcile';
import { WorldweaverError } from '../../../src/lib/server/core/errors';
import type { ContainerRuntime } from '../../../src/lib/server/contracts/container-runtime';

const ROOT = join(tmpdir(), `worldweaver-trash-test-${process.pid}-${Date.now()}`);
const TRASH = join(ROOT, 'trash');
const SHARD_ID = '3f2a1b4c-5d6e-4f80-9a1b-2c3d4e5f6a7b';

function entryName(ts: number, slug: string): string {
	return `${ts}-${SHARD_ID}-${slug}`;
}

function fakeRuntime(containerShardIds: string[]): ContainerRuntime {
	return {
		listManaged: async () =>
			containerShardIds.map((id) => ({
				containerName: `ww-${id}`,
				state: 'running' as const,
				status: 'running',
				labels: { [MANAGED_LABELS.shardId]: id }
			}))
	} as ContainerRuntime;
}

beforeEach(() => {
	mkdirSync(TRASH, { recursive: true });
});

afterEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe('listTrash', () => {
	it('parses name, shard id, slug, and deletedAt', () => {
		const name = entryName(1753000000000, 'my-world');
		mkdirSync(join(TRASH, name), { recursive: true });

		const entries = listTrash(ROOT);
		expect(entries).toHaveLength(1);
		expect(entries[0].name).toBe(name);
		expect(entries[0].shardId).toBe(SHARD_ID);
		expect(entries[0].slug).toBe('my-world');
		expect(entries[0].deletedAt).toBe(new Date(1753000000000).toISOString());
	});

	it('sorts oldest first', () => {
		mkdirSync(join(TRASH, entryName(1000, 'old')), { recursive: true });
		mkdirSync(join(TRASH, entryName(3000, 'new')), { recursive: true });
		mkdirSync(join(TRASH, entryName(2000, 'mid')), { recursive: true });

		const entries = listTrash(ROOT);
		expect(entries.map((e) => e.slug)).toEqual(['old', 'mid', 'new']);
	});

	it('returns empty when trash dir is missing', () => {
		rmSync(ROOT, { recursive: true, force: true });
		expect(listTrash(ROOT)).toEqual([]);
	});
});

describe('purgeTrashEntry', () => {
	it('removes the entry on exact slug + no active container', async () => {
		const name = entryName(1753000000000, 'my-world');
		const dir = join(TRASH, name);
		mkdirSync(dir, { recursive: true });
		mkdirSync(join(dir, 'data'), { recursive: true });
		writeFileSync(join(dir, 'data', 'level.dat'), 'x');

		const result = await purgeTrashEntry(ROOT, name, 'my-world', fakeRuntime([]));
		expect(result).toEqual({ removed: true, name });
		expect(existsSync(dir)).toBe(false);
	});

	it('rejects a path escaping the trash dir (path attack)', async () => {
		const target = join(ROOT, 'victim');
		mkdirSync(target, { recursive: true });
		writeFileSync(join(target, 'file.txt'), 'keep me');

		await expect(
			purgeTrashEntry(ROOT, '../../../victim', 'victim', fakeRuntime([]))
		).rejects.toThrow(WorldweaverError);
		await expect(
			purgeTrashEntry(ROOT, '../../../victim', 'victim', fakeRuntime([]))
		).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' });
		expect(existsSync(join(target, 'file.txt'))).toBe(true);
	});

	it('rejects a mismatched slug', async () => {
		const name = entryName(1753000000000, 'my-world');
		mkdirSync(join(TRASH, name), { recursive: true });

		await expect(purgeTrashEntry(ROOT, name, 'wrong-slug', fakeRuntime([]))).rejects.toMatchObject({
			code: 'TRASH_SLUG_MISMATCH'
		});
		expect(existsSync(join(TRASH, name))).toBe(true);
	});

	it('refuses to purge while a container with the matching shard id exists', async () => {
		const name = entryName(1753000000000, 'my-world');
		mkdirSync(join(TRASH, name), { recursive: true });

		await expect(
			purgeTrashEntry(ROOT, name, 'my-world', fakeRuntime([SHARD_ID]))
		).rejects.toMatchObject({ code: 'TRASH_ENTRY_ACTIVE' });
		expect(existsSync(join(TRASH, name))).toBe(true);
	});

	it('refuses symlinked trash entries', async () => {
		const name = entryName(1753000000000, 'my-world');
		const outside = join(ROOT, 'outside');
		mkdirSync(outside, { recursive: true });
		symlinkSync(outside, join(TRASH, name));

		expect(() => listTrash(ROOT)).not.toThrow(); // listed, but not followed
		await expect(purgeTrashEntry(ROOT, name, 'my-world', fakeRuntime([]))).rejects.toMatchObject({
			code: 'TRASH_ENTRY_SYMLINK'
		});
		expect(existsSync(outside)).toBe(true); // symlink target untouched
		expect(existsSync(join(TRASH, name))).toBe(true);
	});
});
