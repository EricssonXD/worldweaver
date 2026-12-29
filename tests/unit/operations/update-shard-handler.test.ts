import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { createTestDatabase } from '../../../src/lib/server/adapters/persistence/database';
import { createOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { createUpdateShardHandler } from '../../../src/lib/server/operations/handlers/update-shard';
import { writeManifest, readManifest } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { DriverRegistry } from '../../../src/lib/server/drivers/registry';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import { CurseForgeDriver, FtbDriver } from '../../../src/lib/server/drivers/minecraft-mod-platform';
import { renderCompose } from '../../../src/lib/server/adapters/compose/render';
import { writeTextAtomic } from '../../../src/lib/server/adapters/filesystem/atomic';
import { EXTRA_MODS_COPY_MANIFEST } from '../../../src/lib/server/core/extra-mods';
import { isPtyTerminalEnabled } from '../../../src/lib/server/terminal/config';

const ROOT = '/tmp/worldweaver-test-update';
const SHARD_ROOT = join(ROOT, 'shards', 'minecraft', 'my-pack');

class FakeRuntime {
	upCalls = 0;
	stopCalls = 0;
	validateCalls: string[] = [];
	state: string | null = 'running';
	inspect = async () => (this.state ? { state: this.state } : null);
	up = async () => { this.upCalls++; };
	stop = async () => { this.stopCalls++; };
	downCalls = 0;
	down = async () => { this.downCalls++; this.state = null; };
	assertStopped = async () => { if (this.state === 'running') throw new Error('Container is not stopped'); };
	streamLogs = () => new ReadableStream<Uint8Array>({ start: (c) => c.close() });
	validateCompose = async (path: string) => { this.validateCalls.push(path); };
}

class FakeCatalog {
	versions: { versionId: string; loaders: string[]; gameVersions: string[] }[] = [];
	unavailable = false;
	async getVersions(): Promise<{ versionId: string; loaders: string[]; gameVersions: string[] }[]> {
		if (this.unavailable) throw new Error('catalog down');
		return this.versions;
	}
}

function makeDb(): Database {
	const db = createTestDatabase(join(ROOT, 'test.db'));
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
	return db;
}

function getOp(db: Database, id: string): any {
	return db.query(
		`SELECT id, kind, shard_id AS shardId, shard_type AS shardType, shard_slug AS shardSlug,
		        status, stage, message, details_json AS detailsJson, error_code AS errorCode,
		        created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt
		 FROM operations WHERE id = ?`
	).get(id);
}

function seedShard(): { manifest: any } {
	mkdirSync(join(SHARD_ROOT, 'data', 'world'), { recursive: true });
	writeFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'world-data');

	const manifest = {
		schemaVersion: 1,
		id: 'shard-1',
		slug: 'my-pack',
		displayName: 'My Pack',
		driver: 'minecraft.modrinth',
		createdAt: new Date().toISOString(),
		runtime: {
			projectName: 'ww-shard-1',
			containerName: 'ww-shard-1',
			autoRestart: false,
			image: 'itzg/minecraft-server:latest',
			resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 },
			ports: [{ name: 'game', hostPort: 25566, containerPort: 25565, protocol: 'tcp' }]
		},
		game: {
			version: '1.21.1',
			modpackProjectId: 'proj-1',
			modpackVersionId: 'ver-old',
			loader: 'fabric',
			onlineMode: true,
			whitelistEnabled: false
		}
	};
	writeManifest(SHARD_ROOT, manifest);

	// Generate the compose/env the handler expects to exist.
	const registry = new DriverRegistry();
	registry.register(ModrinthDriver);
	const spec = ModrinthDriver.createDeployment(manifest, { rconPassword: 'x' });
	const compose = renderCompose({
		manifest,
		spec,
		workspacePath: SHARD_ROOT,
		dataPath: join(SHARD_ROOT, 'data'),
		envFilePath: join(SHARD_ROOT, '.env')
	});
	writeTextAtomic(join(SHARD_ROOT, 'compose.yaml'), compose);
	writeTextAtomic(join(SHARD_ROOT, '.env'), 'EULA=TRUE\n');

	return { manifest };
}

let db: Database;
let runtime: FakeRuntime;
let catalog: FakeCatalog;
let registry: DriverRegistry;

beforeEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(ROOT, { recursive: true });
	seedShard();
	db = makeDb();
	runtime = new FakeRuntime();
	catalog = new FakeCatalog();
	registry = new DriverRegistry();
	registry.register(ModrinthDriver);
	registry.register(CurseForgeDriver);
	registry.register(FtbDriver);
	process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
});

afterEach(() => {
	db.close();
	rmSync(ROOT, { recursive: true, force: true });
	delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
});

function makeHandler(options?: { readinessTimeoutMs?: number; resolveMissingMods?: (versionId: string) => Promise<string[]>; waitOutcome?: () => () => Promise<'ready' | 'exited' | 'timeout'> }) {
	// Hermetic by default: never reach Modrinth from unit tests.
	return createUpdateShardHandler(ROOT, registry, runtime, { modrinth: catalog, curseforge: catalog, ftb: catalog } as any, { resolveMissingMods: async () => [], waitOutcome: () => async () => (runtime.state === 'running' ? 'ready' : 'exited'), ...options });
}

function enqueueOp(db: Database, id: string, details: unknown) {
	createOperation(db, id, 'UPDATE_SHARD', 'shard-1', 'minecraft', 'my-pack');
	db.run('UPDATE operations SET details_json = ? WHERE id = ?', [JSON.stringify(details), id]);
	return getOp(db, id);
}

describe('UPDATE operation', () => {
	it('fails when the target version is not in the catalog (invalid target)', async () => {
		catalog.versions = [{ versionId: 'ver-new', loaders: ['serverpack', 'fabric'], gameVersions: ['1.21.1'] }];
		const op = enqueueOp(db, 'op-invalid', { targetVersionId: 'ver-nonexistent' });
		await makeHandler()(db, op);

		const result = getOp(db, 'op-invalid');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('does not exist');
		// Manifest untouched
		expect(readManifest(SHARD_ROOT)!.game.modpackVersionId).toBe('ver-old');
		// No backup, no compose validation
		expect(runtime.validateCalls).toHaveLength(0);
	});

	it('fails when the catalog is unreachable (fail closed)', async () => {
		catalog.unavailable = true;
		const op = enqueueOp(db, 'op-down', { targetVersionId: 'ver-new' });
		await makeHandler()(db, op);

		const result = getOp(db, 'op-down');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('Could not verify');
		expect(readManifest(SHARD_ROOT)!.game.modpackVersionId).toBe('ver-old');
	});

	it('rejects a target equal to the installed version', async () => {
		catalog.versions = [{ versionId: 'ver-old', loaders: ['serverpack', 'fabric'], gameVersions: ['1.21.1'] }];
		const op = enqueueOp(db, 'op-same', { targetVersionId: 'ver-old' });
		await makeHandler()(db, op);

		const result = getOp(db, 'op-same');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('currently installed');
	});

	it('blocks the update when the pre-update backup fails', async () => {
		catalog.versions = [{ versionId: 'ver-new', loaders: ['serverpack', 'fabric'], gameVersions: ['1.21.1'] }];
		// Remove data dir so createBackupArchive throws.
		rmSync(join(SHARD_ROOT, 'data'), { recursive: true, force: true });

		const op = enqueueOp(db, 'op-nobackup', { targetVersionId: 'ver-new' });
		await makeHandler()(db, op);

		const result = getOp(db, 'op-nobackup');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('data directory');
		expect(readManifest(SHARD_ROOT)!.game.modpackVersionId).toBe('ver-old');
	});

	it('publishes the new version and keeps the pre-update backup on success', async () => {
		catalog.versions = [{ versionId: 'ver-new', loaders: ['serverpack', 'fabric'], gameVersions: ['1.21.1'] }];
		const op = enqueueOp(db, 'op-ok', { targetVersionId: 'ver-new' });
		await makeHandler()(db, op);

		const result = getOp(db, 'op-ok');
		expect(result.status).toBe('succeeded');

		// Manifest + env + compose published.
		const manifest = readManifest(SHARD_ROOT)!;
		expect(manifest.game.modpackVersionId).toBe('ver-new');
		expect(manifest.game.version).toBe('1.21.1');
		const env = readFileSync(join(SHARD_ROOT, '.env'), 'utf8');
		expect(env).toContain('MODRINTH_VERSION=ver-new');
		expect(env).not.toContain('MODRINTH_LOADER');

		// Compose references the env file (version lives in .env).
		const compose = readFileSync(join(SHARD_ROOT, 'compose.yaml'), 'utf8');
		expect(compose).toContain('env_file:');

		// Pre-update backup exists.
		const backups = readdir(join(SHARD_ROOT, 'backups'));
		expect(backups.some((f) => f.endsWith('.json'))).toBe(true);

		// Shard stopped then started.
		expect(runtime.stopCalls).toBe(1);
		expect(runtime.upCalls).toBe(1);
	});

	it('re-resolves missing-mod URLs for the target version and replaces stale ones', async () => {
		const url = 'https://edge.forgecdn.net/files/7296/748/ftb-library-forge-2001.2.12.jar';
		const manifest = readManifest(SHARD_ROOT)!;
		writeManifest(SHARD_ROOT, { ...manifest, game: { ...manifest.game, missingModUrls: ['https://edge.forgecdn.net/files/1/2/stale.jar'] } });
		catalog.versions = [{ versionId: 'ver-new', loaders: ['fabric'], gameVersions: ['1.21.1'] }];
		const asked: string[] = [];
		await makeHandler({ resolveMissingMods: async (id) => { asked.push(id); return [url]; } })(db, enqueueOp(db, 'op-missing', { targetVersionId: 'ver-new' }));

		expect(getOp(db, 'op-missing').status).toBe('succeeded');
		expect(asked).toEqual(['ver-new']);
		expect(readManifest(SHARD_ROOT)!.game.missingModUrls).toEqual([url]);
		expect(readManifest(SHARD_ROOT)!.game.previousMissingModUrls).toEqual(['https://edge.forgecdn.net/files/1/2/stale.jar']);
		expect(readFileSync(join(SHARD_ROOT, '.env'), 'utf8')).toContain(`MODS=${url}\n`);
	});

	it('leaves a stopped shard stopped after updating it', async () => {
		catalog.versions = [{ versionId: 'ver-new', loaders: ['serverpack', 'fabric'], gameVersions: ['1.21.1'] }];
		runtime.state = 'exited';
		const op = enqueueOp(db, 'op-stopped', { targetVersionId: 'ver-new' });
		await makeHandler({ readinessTimeoutMs: 300 })(db, op);

		expect(getOp(db, 'op-stopped').status).toBe('succeeded');
		expect(readManifest(SHARD_ROOT)!.game.modpackVersionId).toBe('ver-new');
		expect(runtime.stopCalls).toBe(0);
		expect(runtime.upCalls).toBe(0);
	});

	for (const pack of [
		{ driver: 'minecraft.curseforge', game: { curseforgeSlug: 'pack' }, field: 'curseforgeFileId', env: 'CF_FILE_ID=200' },
		{ driver: 'minecraft.ftb', game: { ftbModpackId: '126' }, field: 'ftbVersionId', env: 'FTB_MODPACK_VERSION_ID=200' }
	]) {
		const seed = (pinned: boolean) => {
			const manifest = readManifest(SHARD_ROOT)!;
			writeManifest(SHARD_ROOT, { ...manifest, driver: pack.driver, game: { version: '1.20.1', onlineMode: true, whitelistEnabled: false, ...pack.game, ...(pinned ? { [pack.field]: '100' } : {}) } } as any);
			catalog.versions = [{ versionId: '200', loaders: ['neoforge'], gameVersions: ['1.21.1'] }];
		};
		const noMissingMods = { resolveMissingMods: async () => { throw new Error('Modrinth only'); } };

		it(`updates a pinned ${pack.driver} pack`, async () => {
			seed(true);
			await makeHandler(noMissingMods)(db, enqueueOp(db, 'op-pack', { targetVersionId: '200' }));

			expect(getOp(db, 'op-pack')).toMatchObject({ status: 'succeeded' });
			const { game } = readManifest(SHARD_ROOT)!;
			expect(game).toMatchObject({ [pack.field]: '200', version: '1.21.1' });
			expect(game.modpackVersionId).toBeUndefined();
			expect(readFileSync(join(SHARD_ROOT, '.env'), 'utf8')).toContain(pack.env);
			expect(readdir(join(SHARD_ROOT, 'backups')).some((f) => f.endsWith('.json'))).toBe(true);
			expect([runtime.stopCalls, runtime.upCalls]).toEqual([1, 1]);
		});

		it(`fails when an updated ${pack.driver} pack never becomes ready`, async () => {
			seed(true);
			runtime.up = async () => { runtime.state = 'exited'; };
			await makeHandler(noMissingMods)(db, enqueueOp(db, 'op-pack', { targetVersionId: '200' }));
			expect(getOp(db, 'op-pack')).toMatchObject({ status: 'failed', errorCode: 'READINESS_TIMEOUT' });
		});

		it(`rejects an unpinned ${pack.driver} pack before touching it`, async () => {
			seed(false);
			await makeHandler(noMissingMods)(db, enqueueOp(db, 'op-pack', { targetVersionId: '200' }));
			const op = getOp(db, 'op-pack');
			expect(op.status).toBe('failed');
			expect(op.message).toContain('pinned');
			expect(runtime.stopCalls).toBe(0);
		});
	}

	it('fails when the updated container never becomes ready', async () => {
		catalog.versions = [{ versionId: 'ver-new', loaders: ['serverpack', 'fabric'], gameVersions: ['1.21.1'] }];
		runtime.up = async () => { runtime.upCalls++; runtime.state = 'exited'; };
		const op = enqueueOp(db, 'op-fail', { targetVersionId: 'ver-new' });
		await makeHandler({ readinessTimeoutMs: 300 })(db, op);

		const result = getOp(db, 'op-fail');
		expect(result.status).toBe('failed');
		expect(result.message).toContain('did not become ready');
	});
});

describe('UPDATE recovery', () => {
	const FILES = ['shard.json', '.env', 'compose.yaml'];
	const LEVEL = join(SHARD_ROOT, 'data', 'world', 'level.dat');
	const files = () => FILES.map((name) => readFileSync(join(SHARD_ROOT, name), 'utf8'));
	const run = async (options?: Parameters<typeof makeHandler>[0], targetVersionId = 'ver-new') => {
		await makeHandler(options)(db, enqueueOp(db, 'op-recover', { targetVersionId }));
		return getOp(db, 'op-recover');
	};
	/** The new version changes the world and dies; the previous version starts fine. */
	const crashFirstStart = () => {
		runtime.up = async () => {
			if (++runtime.upCalls > 1) { runtime.state = 'running'; return; }
			writeFileSync(LEVEL, 'new-version-world');
			writeFileSync(join(SHARD_ROOT, 'data', 'new-file'), 'x');
			runtime.state = 'exited';
		};
	};

	beforeEach(() => {
		catalog.versions = ['ver-new', '200'].map((versionId) => ({ versionId, loaders: ['fabric'], gameVersions: ['1.21.4'] }));
	});

	for (const driver of ['minecraft.modrinth', 'minecraft.ftb']) {
		it(`restores world and configuration when an updated ${driver} server dies`, async () => {
			const ftb = driver === 'minecraft.ftb';
			if (ftb) writeManifest(SHARD_ROOT, { ...readManifest(SHARD_ROOT)!, driver, game: { version: '1.20.1', ftbModpackId: '126', ftbVersionId: '100' } } as any);
			const before = files();
			crashFirstStart();
			const op = await run(undefined, ftb ? '200' : 'ver-new');

			expect(op).toMatchObject({ status: 'failed', errorCode: 'READINESS_TIMEOUT' });
			expect(op.message).toContain('did not become ready');
			expect(op.message).toContain('The previous version was restored and the server was started again.');
			expect(files()).toEqual(before);
			expect(readFileSync(LEVEL, 'utf8')).toBe('world-data');
			expect(existsSync(join(SHARD_ROOT, 'data', 'new-file'))).toBe(false);
			expect(existsSync(join(SHARD_ROOT, 'data.pre-restore-op-recover'))).toBe(false);
			expect([runtime.stopCalls, runtime.downCalls, runtime.upCalls, runtime.state]).toEqual([2, 1, 2, 'running']);
		});
	}

	it('keeps the new version running when it is only slow to load', async () => {
		const op = await run({ waitOutcome: () => async () => 'timeout' });
		const [backup] = readdir(join(SHARD_ROOT, 'backups')).filter((f) => f.endsWith('.json'));
		expect(op).toMatchObject({ status: 'failed', errorCode: 'READINESS_TIMEOUT' });
		expect(op.message).toContain('left running');
		expect(op.message).toContain(backup.slice(0, -'.json'.length));
		expect(readManifest(SHARD_ROOT)!.game.modpackVersionId).toBe('ver-new');
		expect([runtime.downCalls, runtime.upCalls, runtime.state]).toEqual([0, 1, 'running']);
	});

	for (const wasRunning of [true, false]) {
		for (const failure of ['backup', 'validation']) {
			it(`${failure} failure keeps the previous version of a ${wasRunning ? 'running' : 'stopped'} server`, async () => {
				if (!wasRunning) runtime.state = 'exited';
				if (failure === 'backup') rmSync(join(SHARD_ROOT, 'data'), { recursive: true });
				else runtime.validateCompose = async () => { throw new Error('bad compose'); };
				const before = files();
				const op = await run();

				expect(op.status).toBe('failed');
				expect(op.message).toContain(failure === 'backup' ? 'data directory' : 'bad compose');
				expect(op.message).toEndWith(wasRunning ? 'The previous version was kept and the server was started again.' : 'The previous version was kept.');
				expect(files()).toEqual(before);
				expect([runtime.stopCalls, runtime.upCalls, runtime.downCalls]).toEqual(wasRunning ? [1, 1, 0] : [0, 0, 0]);
			});
		}
	}

	it('says so when the previous version cannot be started again', async () => {
		runtime.validateCompose = async () => { throw new Error('bad compose'); };
		runtime.up = async () => { throw new Error('port taken'); };
		expect((await run()).message).toBe('bad compose. The previous version was kept, but the server could not be started again: port taken.');
	});

	it('leaves the failed data in place and does not restart when the backup cannot be restored', async () => {
		crashFirstStart();
		runtime.down = async () => {
			const backups = join(SHARD_ROOT, 'backups');
			writeFileSync(join(backups, readdir(backups).find((f) => f.endsWith('.tar.zst'))!), 'corrupt');
		};
		const op = await run();
		expect(op.errorCode).toBe('READINESS_TIMEOUT');
		expect(op.message).toContain('Restoring the previous version also failed');
		expect(op.message).toContain('was not restarted');
		expect(op.message).toContain('Pre-update backup: ');
		expect(readFileSync(LEVEL, 'utf8')).toBe('new-version-world');
		expect(runtime.upCalls).toBe(1);
	});

	it('keeps the moved-aside data when restoring the configuration fails', async () => {
		crashFirstStart();
		runtime.down = async () => {
			runtime.state = null;
			rmSync(join(SHARD_ROOT, 'compose.yaml'));
			mkdirSync(join(SHARD_ROOT, 'compose.yaml', 'blocker'), { recursive: true });
		};
		const op = await run();
		const aside = join(SHARD_ROOT, 'data.pre-restore-op-recover');
		expect(op.message).toContain(aside);
		expect(readFileSync(join(aside, 'world', 'level.dat'), 'utf8')).toBe('new-version-world');
		expect(readFileSync(LEVEL, 'utf8')).toBe('world-data');
		expect(runtime.upCalls).toBe(1);
	});
});

describe('UPDATE reinstall', () => {
	const DATA = join(SHARD_ROOT, 'data');
	const MODS = join(DATA, 'mods');
	const url = 'https://edge.forgecdn.net/files/1/2/url.jar';
	const mods = () => readdir(MODS).sort();
	const all = ['off.jar.disabled', 'pack.jar', 'player.jar', 'url.jar'];
	const run = async (targetVersionId: string, options?: Parameters<typeof makeHandler>[0]) => {
		await makeHandler({ resolveMissingMods: async () => [url], ...options })(db, enqueueOp(db, 'op-re', { targetVersionId, reinstall: true }));
		return getOp(db, 'op-re');
	};
	const seed = (driver: string) => {
		const manifest = readManifest(SHARD_ROOT)!;
		const modrinth = driver === 'minecraft.modrinth';
		const game = modrinth ? manifest.game : { version: '1.21.1', onlineMode: true, whitelistEnabled: false, curseforgeSlug: 'pack', curseforgeFileId: '100' };
		writeManifest(SHARD_ROOT, { ...manifest, driver, game: { ...game, disabledMods: ['mods/off.jar'], ...(modrinth ? { missingModUrls: [url] } : {}) } } as any);
		mkdirSync(MODS);
		for (const name of all) writeFileSync(join(MODS, name), name);
		mkdirSync(join(DATA, 'config'));
		writeFileSync(join(DATA, 'config', 'pack.toml'), 'edited');
		const files = ['mods/pack.jar', 'mods/off.jar', 'config/pack.toml', 'mods/../world/level.dat'];
		writeFileSync(join(DATA, modrinth ? '.modrinth-modpack-manifest.json' : '.curseforge-manifest.json'), JSON.stringify(modrinth ? { versionId: 'ver-old', files } : { fileId: 100, slug: 'pack', files }));
		if (modrinth) writeFileSync(join(MODS, EXTRA_MODS_COPY_MANIFEST), JSON.stringify({ files: ['url.jar'] }));
	};

	beforeEach(() => {
		// Withdrawn, yet installed: still reinstallable.
		catalog.versions = ['ver-old', '100'].map((versionId) => ({ versionId, loaders: ['fabric'], gameVersions: ['1.21.1'], archived: true }));
	});

	for (const driver of ['minecraft.modrinth', 'minecraft.curseforge']) {
		it(`removes only installer-owned jars of a ${driver} pack before starting`, async () => {
			seed(driver);
			let atStart: string[] = [];
			runtime.up = async () => { atStart = mods().filter((name) => !name.startsWith('.')); };
			expect(await run(driver === 'minecraft.modrinth' ? 'ver-old' : '100')).toMatchObject({ status: 'succeeded', message: 'Modpack reinstalled' });
			expect(atStart).toEqual(driver === 'minecraft.modrinth' ? ['off.jar.disabled', 'player.jar'] : ['off.jar.disabled', 'player.jar', 'url.jar']);
			expect(readFileSync(join(DATA, 'world', 'level.dat'), 'utf8')).toBe('world-data');
			expect(readdir(join(SHARD_ROOT, 'backups')).some((name) => name.endsWith('.json'))).toBe(true);
		});
	}

	it('clears the FTB install marker and leaves a stopped server stopped', async () => {
		writeManifest(SHARD_ROOT, { ...readManifest(SHARD_ROOT)!, driver: 'minecraft.ftb', game: { version: '1.21.1', ftbModpackId: '126', ftbVersionId: '100' } } as any);
		writeFileSync(join(DATA, '.ftb-installed'), '100');
		runtime.state = 'exited';
		expect(await run('100')).toMatchObject({ status: 'succeeded', message: 'Modpack will be reinstalled on the next start' });
		expect(existsSync(join(DATA, '.ftb-installed'))).toBe(false);
		expect(runtime.upCalls).toBe(0);
	});

	it('puts the jars back when the reinstalled server dies', async () => {
		seed('minecraft.modrinth');
		const before = mods();
		runtime.up = async () => { runtime.state = ++runtime.upCalls > 1 ? 'running' : 'exited'; };
		const op = await run('ver-old');
		expect(op.status).toBe('failed');
		expect(op.message).toContain('The previous version was restored');
		expect(mods()).toEqual(before);
	});

	it('puts the jars back when a stopped server fails after the reset', async () => {
		seed('minecraft.modrinth');
		const before = mods();
		runtime.state = 'exited';
		// Publishing cannot replace a directory.
		runtime.validateCompose = async () => {
			rmSync(join(SHARD_ROOT, '.env'));
			mkdirSync(join(SHARD_ROOT, '.env', 'blocker'), { recursive: true });
		};
		expect((await run('ver-old')).status).toBe('failed');
		expect(mods()).toEqual(before);
		expect(runtime.upCalls).toBe(0);
	});

	it('deletes nothing when the installed files belong to another version', async () => {
		seed('minecraft.modrinth');
		writeFileSync(join(DATA, '.modrinth-modpack-manifest.json'), JSON.stringify({ versionId: 'other', files: ['mods/pack.jar'] }));
		const op = await run('ver-old');
		expect(op.status).toBe('failed');
		expect(op.message).toContain('could not be verified');
		expect(mods()).toContain('pack.jar');
	});

	it('refuses to reinstall a version that is not installed', async () => {
		expect((await run('ver-new')).message).toContain('Only the currently installed version');
		expect(runtime.stopCalls).toBe(0);
	});
});

function readdir(dir: string): string[] {
	return existsSync(dir) ? require('node:fs').readdirSync(dir) : [];
}
