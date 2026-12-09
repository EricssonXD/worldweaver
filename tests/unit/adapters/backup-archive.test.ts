import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	createBackupArchive,
	readBackupManifest,
	backupArchivePath,
	listBackups,
	validateBackupManifest,
	backupIdFromDate
} from '../../../src/lib/server/adapters/backup/archive';
import type { ShardManifestV1 } from '../../../src/lib/server/core/shard';

const ROOT = join(tmpdir(), `worldweaver-backup-test-${process.pid}-${Date.now()}`);
const SHARD_ROOT = join(ROOT, 'shards', 'minecraft', 'test-world');

const manifest: ShardManifestV1 = {
	schemaVersion: 1,
	id: '3f2a1b4c-5d6e-4f80-9a1b-2c3d4e5f6a7b',
	slug: 'test-world',
	displayName: 'Test World',
	driver: 'minecraft.paper',
	createdAt: '2026-01-01T00:00:00.000Z',
	runtime: {
		projectName: 'ww-test',
		containerName: 'ww-test-1',
		image: 'itzg/minecraft-server:latest',
		resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 256 },
		ports: [{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' }]
	},
	game: { version: '1.21.1' }
};

function seedShard(): void {
	mkdirSync(join(SHARD_ROOT, 'data', 'world'), { recursive: true });
	writeFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'world-data');
	writeFileSync(join(SHARD_ROOT, 'data', 'server.properties'), 'online-mode=true');
	// Panel files that must never be archived:
	writeFileSync(join(SHARD_ROOT, 'compose.yaml'), 'services: {}');
	mkdirSync(join(SHARD_ROOT, 'backups'), { recursive: true });
	writeFileSync(join(SHARD_ROOT, 'backups', 'decoy.json'), '{}');
}

beforeEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
	seedShard();
});

afterEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe('createBackupArchive', () => {
	it('creates archive + manifest and publishes atomically', async () => {
		const created = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest,
			consistencyMethod: 'save-commands',
			tmpWorkspace: join(ROOT, 'tmp', 'op-1')
		});

		expect(existsSync(created.archivePath)).toBe(true);
		expect(existsSync(created.manifestPath)).toBe(true);
		expect(created.backupManifest.schemaVersion).toBe(1);
		expect(created.backupManifest.shardId).toBe(manifest.id);
		expect(created.backupManifest.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(created.backupManifest.archiveSizeBytes).toBeGreaterThan(0);
		expect(created.backupManifest.consistencyMethod).toBe('save-commands');
	});

	it('archive contains only data/ — no compose.yaml, no backups/', async () => {
		const created = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest,
			consistencyMethod: 'stopped',
			tmpWorkspace: join(ROOT, 'tmp', 'op-1')
		});

		const result = Bun.spawnSync(['tar', '-tf', created.archivePath]);
		expect(result.exitCode).toBe(0);
		const listing = result.stdout.toString();
		expect(listing).toContain('data/world/level.dat');
		expect(listing).toContain('data/server.properties');
		expect(listing).not.toContain('compose.yaml');
		expect(listing).not.toContain('backups');
		expect(listing).not.toContain('decoy');
	});

	it('produces the plan-style backup id', () => {
		expect(backupIdFromDate(new Date('2026-07-27T10:00:00.000Z'))).toBe('2026-07-27T100000Z');
	});
});

describe('reading backups', () => {
	it('listBackups parses and returns valid manifests only', async () => {
		const a = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest,
			consistencyMethod: 'save-commands',
			tmpWorkspace: join(ROOT, 'tmp', 'op-1')
		});
		// Corrupt an unrelated manifest file — must be ignored, not trusted.
		writeFileSync(join(SHARD_ROOT, 'backups', 'garbage.json'), 'not-json');

		const backups = listBackups(join(SHARD_ROOT, 'backups'));
		expect(backups).toHaveLength(1);
		expect(backups[0].backupId).toBe(a.backupId);
		expect(readdirSync(join(SHARD_ROOT, 'backups'))).toContain(`${a.backupId}.tar.zst`);
	});

	it('readBackupManifest returns null for missing or invalid entries', () => {
		expect(readBackupManifest(join(SHARD_ROOT, 'backups'), 'nope')).toBeNull();
		writeFileSync(join(SHARD_ROOT, 'backups', 'bad.json'), '{"schemaVersion":1}');
		expect(readBackupManifest(join(SHARD_ROOT, 'backups'), 'bad')).toBeNull();
	});

	it('rejects backup ids that traverse outside backups/', async () => {
		const created = await createBackupArchive({ shardRoot: SHARD_ROOT, manifest, consistencyMethod: 'save-commands', tmpWorkspace: join(ROOT, 'tmp', 'op-1') });
		// A valid manifest reachable via ../ must still be refused.
		writeFileSync(join(SHARD_ROOT, 'shard.json'), JSON.stringify(created.backupManifest));
		mkdirSync(join(ROOT, 'other', 'backups'), { recursive: true });
		writeFileSync(join(ROOT, 'other.json'), JSON.stringify(created.backupManifest));
		const backups = join(SHARD_ROOT, 'backups');
		for (const id of ['../shard', '../../../other', '../../shard', '/etc/passwd', 'a/b', '..', '']) {
			expect(readBackupManifest(backups, id)).toBeNull();
			expect(() => backupArchivePath(backups, id)).toThrow('Invalid backup id');
		}
		expect(readBackupManifest(backups, created.backupId)?.backupId).toBe(created.backupId);
		expect(backupArchivePath(backups, created.backupId)).toBe(created.archivePath);
	});
});

describe('validateBackupManifest', () => {
	it('rejects wrong schema version and malformed fields', () => {
		expect(validateBackupManifest({ schemaVersion: 2 })).toBeNull();
		expect(validateBackupManifest(null)).toBeNull();
		expect(validateBackupManifest('x')).toBeNull();
		expect(
			validateBackupManifest({
				schemaVersion: 1,
				backupId: 'b',
				shardId: 's',
				shardSlug: 'sl',
				createdAt: 'now',
				manifestHash: 'zzz',
				archiveSizeBytes: 1,
				sha256: '000',
				consistencyMethod: 'save-commands'
			})
		).toBeNull();
	});
});
