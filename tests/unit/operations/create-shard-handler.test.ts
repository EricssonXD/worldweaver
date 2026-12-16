import { afterEach, describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOperation, getOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { readManifest, writeManifest } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { createCreateShardHandler } from '../../../src/lib/server/operations/handlers/create-shard';
import { DriverRegistry } from '../../../src/lib/server/drivers/registry';
import { PaperDriver } from '../../../src/lib/server/drivers/minecraft-paper';
import type { OperationRecord } from '../../../src/lib/server/core/operation';
import type { ContainerRuntime } from '../../../src/lib/server/contracts/container-runtime';

const root = `/tmp/worldweaver-test-create-shard-${process.pid}`;
let db: Database;

afterEach(() => {
	db?.close();
	rmSync(root, { recursive: true, force: true });
});

describe('createShardHandler', () => {
	it('accepts an explicitly duplicated port even when the automatic range is exhausted', async () => {
		db = new Database(':memory:');
		applyTestMigrations(db);
		db.run('UPDATE settings SET tcp_port_start = 25565, tcp_port_end = 25565 WHERE id = 1');
		const registry = new DriverRegistry();
		registry.register(PaperDriver);
		const manifest = PaperDriver.createManifest(PaperDriver.parseCreateInput({ displayName: 'New', slug: 'new-shard', minecraftVersion: '1.21.1', port: 25565 }), {});
		const shardRoot = join(root, 'servers', 'minecraft', 'new-shard');
		writeManifest(shardRoot, manifest);
		const runtime = { validateCompose: async () => {} } as unknown as ContainerRuntime;
		createOperation(db, 'op-create', 'CREATE_SHARD', manifest.id, 'minecraft', 'new-shard');
		const op = { id: 'op-create', kind: 'CREATE_SHARD', shardId: manifest.id, shardType: 'minecraft', shardSlug: 'new-shard', detailsJson: '{}' } as OperationRecord;
		await createCreateShardHandler(root, registry, runtime)(db, op);
		expect(getOperation(db, 'op-create')!.status).toBe('succeeded');
		expect(readManifest(shardRoot)!.runtime.ports[0].hostPort).toBe(25565);
	});

	it('selects a port from manifests without inspecting every managed container', async () => {
		db = new Database(':memory:');
		applyTestMigrations(db);
		const registry = new DriverRegistry();
		registry.register(PaperDriver);
		const input = PaperDriver.parseCreateInput({ displayName: 'New', slug: 'new-shard', minecraftVersion: '1.21.1', port: 0 });
		const manifest = PaperDriver.createManifest(input, {});
		const shardRoot = join(root, 'servers', 'minecraft', 'new-shard');
		writeManifest(shardRoot, manifest);

		const calls = { inspect: 0, listManaged: 0, validateCompose: 0 };
		const runtime = {
			inspect: async () => { calls.inspect++; return null; },
			listManaged: async () => { calls.listManaged++; return [1, 2, 3].map((n) => ({ containerName: `ww-${n}`, state: 'running', status: 'running', labels: {} })); },
			validateCompose: async () => { calls.validateCompose++; }
		} as unknown as ContainerRuntime;

		createOperation(db, 'op-create', 'CREATE_SHARD', manifest.id, 'minecraft', 'new-shard');
		const op = { id: 'op-create', kind: 'CREATE_SHARD', shardId: manifest.id, shardType: 'minecraft', shardSlug: 'new-shard', detailsJson: '{}' } as OperationRecord;
		await createCreateShardHandler(root, registry, runtime)(db, op);

		expect(getOperation(db, 'op-create')!.status).toBe('succeeded');
		expect(calls).toEqual({ inspect: 0, listManaged: 0, validateCompose: 1 });
		expect(readManifest(shardRoot)!.runtime.ports[0].hostPort).toBeGreaterThan(0);
	});
});
