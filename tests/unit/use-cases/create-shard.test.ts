import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { createShardUseCase } from '../../../src/lib/server/use-cases/shards/create-shard';
import { PaperDriver } from '../../../src/lib/server/drivers/minecraft-paper';
import { DriverRegistry } from '../../../src/lib/server/drivers/registry';
import { WorldweaverError } from '../../../src/lib/server/core/errors';
import { writeManifest, scanManifests } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { ensureDirectories } from '../../../src/lib/server/adapters/filesystem/root';

const TEST_ROOT = '/tmp/worldweaver-test-create';

function createTestDb(): Database {
	const db = new Database(':memory:');
	db.run(`CREATE TABLE owner (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		username TEXT NOT NULL UNIQUE,
		password_hash TEXT NOT NULL,
		created_at TEXT NOT NULL,
		password_changed_at TEXT NOT NULL
	)`);
	db.run(`CREATE TABLE sessions (
		id_hash TEXT PRIMARY KEY,
		owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		last_seen_at TEXT NOT NULL
	)`);
	db.run(`CREATE TABLE operations (
		id TEXT PRIMARY KEY,
		kind TEXT NOT NULL,
		shard_id TEXT,
		shard_type TEXT,
		shard_slug TEXT,
		status TEXT NOT NULL,
		stage TEXT NOT NULL,
		message TEXT NOT NULL,
		details_json TEXT NOT NULL DEFAULT '{}',
		error_code TEXT,
		created_at TEXT NOT NULL,
		started_at TEXT,
		finished_at TEXT
	)`);
	db.run(`CREATE TABLE audit_log (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		action TEXT NOT NULL,
		target TEXT,
		details_json TEXT NOT NULL DEFAULT '{}',
		ip_address TEXT,
		created_at TEXT NOT NULL
	)`);
	db.run(`CREATE TABLE settings (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		tcp_port_start INTEGER NOT NULL DEFAULT 25565,
		tcp_port_end INTEGER NOT NULL DEFAULT 26000,
		udp_port_start INTEGER NOT NULL DEFAULT 25565,
		udp_port_end INTEGER NOT NULL DEFAULT 26000
	)`);
	db.run(`INSERT INTO settings (id, tcp_port_start, tcp_port_end, udp_port_start, udp_port_end)
		VALUES (1, 25565, 26000, 25565, 26000)`);
	return db;
}

describe('createShardUseCase', () => {
	let db: Database;
	let registry: DriverRegistry;

	beforeEach(() => {
		rmSync(TEST_ROOT, { recursive: true, force: true });
		mkdirSync(TEST_ROOT, { recursive: true });
		ensureDirectories(TEST_ROOT);
		db = createTestDb();
		registry = new DriverRegistry();
		registry.register(new PaperDriver());
	});

	afterEach(() => {
		db.close();
		rmSync(TEST_ROOT, { recursive: true, force: true });
	});

	it('enqueues a create-shard operation with valid Paper input', () => {
		const result = createShardUseCase({
			db,
			root: TEST_ROOT,
			registry,
			input: {
				displayName: 'My Paper World',
				slug: 'my-paper-world',
				driver: 'minecraft.paper',
				minecraftVersion: '1.21.1',
				memoryMb: 2048,
				cpuLimit: 2,
				port: 0,
				onlineMode: true,
				whitelistEnabled: false
			}
		});

		expect(result.operationId).toBeTruthy();
		expect(result.shardId).toBeTruthy();

		// Operation should be queued
		const op = db.query('SELECT * FROM operations WHERE id = ?').get(result.operationId) as any;
		expect(op).toBeTruthy();
		expect(op.status).toBe('queued');
		expect(op.kind).toBe('CREATE_SHARD');
		expect(op.shard_id).toBe(result.shardId);
		expect(op.shard_slug).toBe('my-paper-world');

		// Manifest should be written
		const shardRoot = join(TEST_ROOT, 'shards/minecraft/my-paper-world');
		expect(existsSync(join(shardRoot, 'shard.json'))).toBe(true);
	});

	it('rejects unknown driver', () => {
		expect(() =>
			createShardUseCase({
				db,
				root: TEST_ROOT,
				registry,
				input: {
					displayName: 'Bad',
					slug: 'bad',
					driver: 'nonexistent.driver'
				} as any
			})
		).toThrow(WorldweaverError);
	});

	it('rejects duplicate slug', () => {
		// Create the first shard
		createShardUseCase({
			db, root: TEST_ROOT, registry,
			input: {
				displayName: 'First',
				slug: 'duplicate',
				driver: 'minecraft.paper',
				minecraftVersion: '1.21',
				memoryMb: 1024,
				cpuLimit: 2,
				port: 0,
				onlineMode: true,
				whitelistEnabled: false
			}
		});

		// Try to create a second with the same slug
		expect(() =>
			createShardUseCase({
				db, root: TEST_ROOT, registry,
				input: {
					displayName: 'Second',
					slug: 'duplicate',
					driver: 'minecraft.paper',
					minecraftVersion: '1.21',
					memoryMb: 1024,
					cpuLimit: 2,
					port: 0,
					onlineMode: true,
					whitelistEnabled: false
				}
			})
		).toThrow(WorldweaverError);
	});

	it('rejects invalid input', () => {
		expect(() =>
			createShardUseCase({
				db, root: TEST_ROOT, registry,
				input: {
					displayName: '',
					slug: 'bad-slug!!!',
					driver: 'minecraft.paper'
				} as any
			})
		).toThrow(WorldweaverError);
	});

	it('writes an audit event for the create request', () => {
		createShardUseCase({
			db, root: TEST_ROOT, registry,
			input: {
				displayName: 'Audit Test',
				slug: 'audit-test',
				driver: 'minecraft.paper',
				minecraftVersion: '1.21',
				memoryMb: 1024,
				cpuLimit: 2,
				port: 0,
				onlineMode: true,
				whitelistEnabled: false
			}
		});

		const events = db.query('SELECT * FROM audit_log ORDER BY created_at DESC').all() as any[];
		expect(events.length).toBeGreaterThanOrEqual(1);
		expect(events[0].action).toBe('shard.create.requested');
		expect(events[0].target).toContain('audit-test');
	});
});
