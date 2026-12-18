import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDatabase } from '../../../src/lib/server/adapters/persistence/database';
import { writeManifest } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { DriverRegistry } from '../../../src/lib/server/drivers/registry';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import { writeTimeZoneSettings } from '../../../src/lib/server/adapters/filesystem/timezone';
import { applyTimeZoneToShards, listRunningShardsWithTimeZone, readComposeTimeZone } from '../../../src/lib/server/use-cases/shards/apply-timezone';

const ROOT = `/tmp/worldweaver-test-apply-tz-${process.pid}`;
const SHARD_ROOT = join(ROOT, 'shards', 'minecraft', 'my-pack');
process.env.WORLDWEAVER_ROOT = ROOT; // renderCompose reads the timezone setting from the resolved root
afterEach(() => rmSync(ROOT, { recursive: true, force: true }));

class FakeRuntime {
	calls: string[] = [];
	constructor(public state: string | null) {}
	inspect = async () => (this.state ? { state: this.state } : null);
	stop = async () => { this.calls.push('stop'); };
	up = async () => { this.calls.push('up'); };
}

function seed() {
	mkdirSync(join(SHARD_ROOT, 'data'), { recursive: true });
	writeManifest(SHARD_ROOT, {
		schemaVersion: 1, id: 'shard-1', slug: 'my-pack', displayName: 'My Pack', driver: 'minecraft.modrinth',
		createdAt: new Date().toISOString(),
		runtime: { projectName: 'ww-shard-1', containerName: 'ww-shard-1', autoRestart: false, image: 'itzg/minecraft-server:latest', resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 }, ports: [{ name: 'game', hostPort: 25566, containerPort: 25565, protocol: 'tcp' }] },
		game: { version: '1.21.1', modpackProjectId: 'p', modpackVersionId: 'v', loader: 'fabric', onlineMode: true, whitelistEnabled: false }
	} as any);
}

const run = (state: string | null, restartRunning?: boolean) => {
	seed();
	writeTimeZoneSettings(ROOT, { override: 'Asia/Hong_Kong' }); // compose renders the stored setting
	const runtime = new FakeRuntime(state);
	const registry = new DriverRegistry();
	registry.register(ModrinthDriver);
	const db = createTestDatabase(join(ROOT, 'test.db'));
	db.run(`CREATE TABLE operations (id TEXT PRIMARY KEY, kind TEXT, shard_id TEXT, status TEXT, created_at TEXT)`);
	return {
		db,
		runtime,
		result: applyTimeZoneToShards({
			root: ROOT,
			timeZone: 'Asia/Hong_Kong',
			db,
			runtime: runtime as any,
			driverFor: (n) => registry.get(n),
			restartRunning
		})
	};
};

describe('applyTimeZoneToShards', () => {
	it('defers a running shard by default without rewriting compose or restarting', async () => {
		const { runtime, result } = run('running');
		const applied = await result;
		expect(applied.restarted).toEqual([]);
		expect(applied.deferred).toEqual(['My Pack']);
		expect(runtime.calls).toEqual([]);
		expect(readComposeTimeZone(join(SHARD_ROOT, 'compose.yaml'))).toBeNull();
	});

	it('rewrites compose and recreates a running shard when restartRunning is true', async () => {
		const { runtime, result } = run('running', true);
		const applied = await result;
		expect(applied.restarted).toEqual(['My Pack']);
		expect(applied.deferred).toEqual([]);
		expect(runtime.calls).toEqual(['stop', 'up']);
		expect(readFileSync(join(SHARD_ROOT, 'compose.yaml'), 'utf8')).toContain('TZ: Asia/Hong_Kong\n');
	});

	it('only rewrites compose for a stopped shard', async () => {
		const { runtime, result } = run('exited');
		const applied = await result;
		expect(applied.restarted).toEqual([]);
		expect(applied.deferred).toEqual([]);
		expect(runtime.calls).toEqual([]);
		expect(readFileSync(join(SHARD_ROOT, 'compose.yaml'), 'utf8')).toContain('TZ: Asia/Hong_Kong\n');
	});
});

describe('listRunningShardsWithTimeZone', () => {
	it('lists running shards with their current compose TZ and ignores stopped shards', async () => {
		const { db, runtime, result } = run('running', true);
		await result;
		const running = await listRunningShardsWithTimeZone({ root: ROOT, db, runtime: runtime as any });
		expect(running).toEqual([{ id: 'shard-1', name: 'My Pack', timeZone: 'Asia/Hong_Kong', busy: false }]);

		const stopped = await listRunningShardsWithTimeZone({ root: ROOT, db, runtime: new FakeRuntime('exited') as any });
		expect(stopped).toEqual([]);
	});

	it('returns empty list when Docker inspect throws', async () => {
		seed();
		const db = createTestDatabase(join(ROOT, 'test.db'));
		db.run(`CREATE TABLE operations (id TEXT PRIMARY KEY, kind TEXT, shard_id TEXT, status TEXT, created_at TEXT)`);
		const failingRuntime = { inspect: async () => { throw new Error('docker down'); } };
		expect(await listRunningShardsWithTimeZone({ root: ROOT, db, runtime: failingRuntime as any })).toEqual([]);
	});
});
