import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	writeManifest,
	readManifest,
	scanManifests,
	validateManifest
} from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { WorldweaverError } from '../../../src/lib/server/core/errors';
import type { ShardManifestV1 } from '../../../src/lib/server/core/shard';

const TEST_ROOT = '/tmp/worldweaver-test-manifest';
const validManifest: ShardManifestV1 = {
	schemaVersion: 1,
	id: 'abc-123',
	slug: 'my-world',
	displayName: 'My World',
	driver: 'minecraft.paper',
	createdAt: '2026-01-01T00:00:00.000Z',
	runtime: {
		projectName: 'ww-abc-123',
		containerName: 'ww-abc-123',
		image: 'itzg/minecraft-server:latest',
		resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 },
		ports: [{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' }]
	},
	game: { version: '1.21' }
};

beforeEach(() => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
});

afterEach(() => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('validateManifest', () => {
	it('accepts a valid manifest', () => {
		const result = validateManifest(validManifest);
		expect(result.valid).toBe(true);
		expect(result.errors).toHaveLength(0);
	});

	it('accepts a custom Minecraft manifest', () => {
		const result = validateManifest({ ...validManifest, driver: 'minecraft.custom', game: { customServer: 'server.jar' } });
		expect(result.valid).toBe(true);
		expect(result.errors).toHaveLength(0);
	});

	it('rejects null', () => {
		const result = validateManifest(null);
		expect(result.valid).toBe(false);
	});

	it('rejects non-object', () => {
		const result = validateManifest('not-an-object');
		expect(result.valid).toBe(false);
	});

	it('rejects missing schemaVersion', () => {
		const { schemaVersion, ...rest } = validManifest;
		const result = validateManifest(rest);
		expect(result.valid).toBe(false);
		expect(result.errors.some((e: string) => e.includes('schemaVersion'))).toBe(true);
	});

	it('rejects unsupported schemaVersion', () => {
		const result = validateManifest({ ...validManifest, schemaVersion: 99 });
		expect(result.valid).toBe(false);
	});

	it('rejects missing id', () => {
		const { id, ...rest } = validManifest;
		const result = validateManifest(rest);
		expect(result.valid).toBe(false);
	});

	it('rejects missing slug', () => {
		const { slug, ...rest } = validManifest;
		const result = validateManifest(rest);
		expect(result.valid).toBe(false);
	});

	it('rejects invalid slug', () => {
		const result = validateManifest({ ...validManifest, slug: 'UPPERCASE' });
		expect(result.valid).toBe(false);
	});

	it('rejects missing displayName', () => {
		const { displayName, ...rest } = validManifest;
		const result = validateManifest(rest);
		expect(result.valid).toBe(false);
	});

	it('rejects unknown driver', () => {
		const result = validateManifest({ ...validManifest, driver: 'unknown.driver' });
		expect(result.valid).toBe(false);
	});

	it('rejects missing runtime', () => {
		const { runtime, ...rest } = validManifest;
		const result = validateManifest(rest);
		expect(result.valid).toBe(false);
	});

	it('rejects missing createdAt', () => {
		const { createdAt, ...rest } = validManifest;
		const result = validateManifest(rest);
		expect(result.valid).toBe(false);
	});
});

describe('writeManifest', () => {
	it('writes a valid manifest atomically', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/my-world');
		mkdirSync(shardRoot, { recursive: true });

		writeManifest(shardRoot, validManifest);

		const path = join(shardRoot, 'shard.json');
		expect(existsSync(path)).toBe(true);
		const content = JSON.parse(require('node:fs').readFileSync(path, 'utf-8'));
		expect(content.id).toBe('abc-123');
		expect(content.displayName).toBe('My World');
	});

	it('creates the shard root if it does not exist', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/brand-new');
		writeManifest(shardRoot, validManifest);
		expect(existsSync(join(shardRoot, 'shard.json'))).toBe(true);
	});

	it('throws on manifest that fails validation', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/bad');
		const badManifest = { ...validManifest, slug: 'BAD!' };
		expect(() => writeManifest(shardRoot, badManifest)).toThrow(WorldweaverError);
	});
});

describe('readManifest', () => {
	it('reads a valid manifest', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/my-world');
		mkdirSync(shardRoot, { recursive: true });
		writeManifest(shardRoot, validManifest);

		const result = readManifest(shardRoot);
		expect(result).not.toBeNull();
		expect(result!.id).toBe('abc-123');
		expect(result!.slug).toBe('my-world');
	});

	it('returns null when shard.json does not exist', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/nonexistent');
		mkdirSync(shardRoot, { recursive: true });
		expect(readManifest(shardRoot)).toBeNull();
	});

	it('returns null for invalid JSON', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/broken');
		mkdirSync(shardRoot, { recursive: true });
		writeFileSync(join(shardRoot, 'shard.json'), 'not valid json{{', 'utf-8');
		expect(readManifest(shardRoot)).toBeNull();
	});

	it('returns null for invalid manifest schema', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/bad-schema');
		mkdirSync(shardRoot, { recursive: true });
		writeManifest(shardRoot, validManifest);
		// Manually corrupt after write
		writeFileSync(join(shardRoot, 'shard.json'), JSON.stringify({ schemaVersion: 99 }), 'utf-8');
		expect(readManifest(shardRoot)).toBeNull();
	});
});

describe('scanManifests', () => {
	it('returns empty arrays when no shards exist', () => {
		const result = scanManifests(TEST_ROOT);
		expect(result.valid).toEqual([]);
		expect(result.invalid).toEqual([]);
	});

	it('discovers valid manifests across families', () => {
		const mcRoot = join(TEST_ROOT, 'shards/minecraft/survival');
		const ckRoot = join(TEST_ROOT, 'shards/corekeeper/main');
		mkdirSync(mcRoot, { recursive: true });
		mkdirSync(ckRoot, { recursive: true });

		writeManifest(mcRoot, { ...validManifest, id: 'mc-1', slug: 'survival' });
		writeManifest(ckRoot, {
			...validManifest,
			id: 'ck-1',
			slug: 'main',
			driver: 'corekeeper',
			runtime: {
				...validManifest.runtime,
				projectName: 'ww-ck-1',
				containerName: 'ww-ck-1',
				ports: [{ name: 'game', hostPort: 27015, containerPort: 27015, protocol: 'udp' }]
			}
		});

		const result = scanManifests(TEST_ROOT);
		expect(result.valid).toHaveLength(2);
		expect(result.invalid).toHaveLength(0);
	});

	it('detects duplicate shard IDs', () => {
		const shard1 = join(TEST_ROOT, 'shards/minecraft/one');
		const shard2 = join(TEST_ROOT, 'shards/minecraft/two');
		mkdirSync(shard1, { recursive: true });
		mkdirSync(shard2, { recursive: true });

		writeManifest(shard1, { ...validManifest, id: 'dup-id', slug: 'one' });
		writeManifest(shard2, { ...validManifest, id: 'dup-id', slug: 'two' });

		const result = scanManifests(TEST_ROOT);
		expect(result.valid).toHaveLength(0);
		expect(result.invalid).toHaveLength(2);
	});

	it('detects duplicate slugs', () => {
		const shard1 = join(TEST_ROOT, 'shards/minecraft/first');
		const shard2 = join(TEST_ROOT, 'shards/minecraft/second');
		mkdirSync(shard1, { recursive: true });
		mkdirSync(shard2, { recursive: true });

		writeManifest(shard1, { ...validManifest, id: 'id-1', slug: 'dup-slug' });
		writeManifest(shard2, { ...validManifest, id: 'id-2', slug: 'dup-slug' });

		const result = scanManifests(TEST_ROOT);
		expect(result.valid).toHaveLength(0);
		expect(result.invalid).toHaveLength(2);
	});

	it('reports invalid manifests separately', () => {
		const good = join(TEST_ROOT, 'shards/minecraft/good');
		const bad = join(TEST_ROOT, 'shards/minecraft/bad');
		mkdirSync(good, { recursive: true });
		mkdirSync(bad, { recursive: true });

		writeManifest(good, validManifest);
		writeFileSync(join(bad, 'shard.json'), 'corrupted', 'utf-8');

		const result = scanManifests(TEST_ROOT);
		expect(result.valid).toHaveLength(1);
		expect(result.invalid).toHaveLength(1);
		expect(result.invalid[0].errors.some((e: string) => e.includes('JSON'))).toBe(true);
	});

	it('returns shardRoot in the path for each result', () => {
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/findme');
		mkdirSync(shardRoot, { recursive: true });
		writeManifest(shardRoot, validManifest);

		const result = scanManifests(TEST_ROOT);
		expect(result.valid[0].shardRoot).toBe(shardRoot);
		expect(result.valid[0].manifest.id).toBe('abc-123');
	});
});
