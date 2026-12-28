import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, renameSync, copyFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabase } from '../../../src/lib/server/adapters/persistence/database';
import { claimOperation, createOperation, hasPendingBackupOrRestore, interruptRunningOperations } from '../../../src/lib/server/adapters/persistence/operation-store';
import { autoCleanupReconciliation } from '../../../src/lib/server/use-cases/shards/reconcile';
import { createBackupShardHandler } from '../../../src/lib/server/operations/handlers/backup-shard';
import { createRestoreShardHandler, recoverInterruptedRestores } from '../../../src/lib/server/operations/handlers/restore-shard';
import { DriverRegistry } from '../../../src/lib/server/drivers/registry';
import { PaperDriver } from '../../../src/lib/server/drivers/minecraft-paper';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import { installExtraMod } from '../../../src/lib/server/adapters/filesystem/extra-mods';
import { EXTRA_MODS_DIRECTORY } from '../../../src/lib/server/core/extra-mods';
import { modJar } from '../../helpers/mod-jar';
import { createBackupArchive } from '../../../src/lib/server/adapters/backup/archive';
import { readManifest } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import type { ContainerRuntime, CommandResult } from '../../../src/lib/server/contracts/container-runtime';
import type { ContainerObservation } from '../../../src/lib/server/core/runtime-state';
import type { Database } from 'bun:sqlite';

const ROOT = join(tmpdir(), `worldweaver-op-test-${process.pid}-${Date.now()}`);
const SHARD_ROOT = join(ROOT, 'shards', 'minecraft', 'test-world');
const SHARD_ID = '3f2a1b4c-5d6e-4f80-9a1b-2c3d4e5f6a7b';

class FakeRuntime implements ContainerRuntime {
	state: ContainerObservation['state'] = 'running';
	execCalls: string[][] = [];
	stopCalls = 0;
	upCalls = 0;

	async validateCompose(): Promise<void> {}
	async pull(): Promise<void> {}
	streamPull(): ReadableStream<Uint8Array> { return new ReadableStream(); }
	async up(): Promise<void> { this.state = 'running'; this.upCalls++; }
	async stop(): Promise<void> { this.state = 'stopped'; this.stopCalls++; }
	async assertStopped(): Promise<void> {
		if (!['created', 'stopped', 'exited'].includes(this.state)) throw new Error('Container is not stopped');
	}
	async removeContainer(): Promise<void> { this.state = 'stopped'; }
	async down(): Promise<void> { this.state = 'stopped'; }
	async inspect(): Promise<ContainerObservation | null> {
		return { containerName: 'ww-test-1', state: this.state, status: this.state, labels: {} };
	}
	streamLogs(): ReadableStream<Uint8Array> { return new ReadableStream(); }
	async execute(_container: string, argv: string[]): Promise<CommandResult> {
		this.execCalls.push(argv);
		return { exitCode: 0, stdout: '', stderr: '' };
	}
	async kill(): Promise<void> { this.state = 'stopped'; }
	async updateRestartPolicy(): Promise<void> {}
	async currentStats(): Promise<null> { return null; }
	async listManaged(): Promise<ContainerObservation[]> { return []; }
}

function seedShard(): void {
	mkdirSync(join(SHARD_ROOT, 'data', 'world'), { recursive: true });
	writeFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'original-world');
	const manifest = {
		schemaVersion: 1,
		id: SHARD_ID,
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
	writeFileSync(join(SHARD_ROOT, 'shard.json'), JSON.stringify(manifest, null, 2) + '\n');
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

function getOp(db: Database, id: string) {
	return db.query('SELECT * FROM operations WHERE id = ?').get(id) as { status: string; stage: string; message: string };
}

let db: Database;
let runtime: FakeRuntime;
let registry: DriverRegistry;

beforeEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(ROOT, { recursive: true });
	seedShard();
	db = makeDb();
	runtime = new FakeRuntime();
	registry = new DriverRegistry();
	registry.register(PaperDriver);
	process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
});

afterEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
	delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
});

describe('BACKUP operation', () => {
	it('sends save commands, archives data, re-enables saving', async () => {
		const handler = createBackupShardHandler(ROOT, registry, runtime);
		const opId = 'op-backup-1';
		createOperation(db, opId, 'BACKUP', SHARD_ID, 'minecraft', 'test-world');

		await handler(db, { ...getOp(db, opId), id: opId, kind: 'BACKUP', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world' } as never);

		const op = getOp(db, opId);
		expect(op.status).toBe('succeeded');
		// save-all, save-off, then save-on in the finally path
		expect(runtime.execCalls.map((c) => c.join(' '))).toEqual([
			'rcon-cli save-all',
			'rcon-cli save-off',
			'rcon-cli save-on'
		]);
		expect(runtime.stopCalls).toBe(0);
		const backups = readdirSync(join(SHARD_ROOT, 'backups'));
		expect(backups.some((f) => f.endsWith('.tar.zst'))).toBe(true);
	});

	it('stops the shard when PTY mode cannot prove online consistency', async () => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'pty';
		const handler = createBackupShardHandler(ROOT, registry, runtime);
		const opId = 'op-backup-2';
		createOperation(db, opId, 'BACKUP', SHARD_ID, 'minecraft', 'test-world');

		expect(hasPendingBackupOrRestore(db, SHARD_ID)).toBe(true);
		claimOperation(db, opId);
		const up = runtime.up.bind(runtime);
		runtime.up = async () => {
			expect(getOp(db, opId)).toMatchObject({ status: 'running', stage: 'restart' });
			expect(hasPendingBackupOrRestore(db, SHARD_ID)).toBe(true);
			await up();
		};
		await handler(db, { ...getOp(db, opId), id: opId, kind: 'BACKUP', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world' } as never);

		expect(getOp(db, opId).status).toBe('succeeded');
		expect(hasPendingBackupOrRestore(db, SHARD_ID)).toBe(false);
		expect(runtime.stopCalls).toBe(1); // stopped for consistency
		expect(runtime.upCalls).toBe(1); // restarted after
		expect(runtime.execCalls).toHaveLength(0); // no rcon
	});

	it.each([false, true])('reports archive or restart failure (archive fails: %s)', async (noData) => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'pty';
		const stop = runtime.stop.bind(runtime);
		runtime.stop = async () => {
			await stop();
			if (noData) rmSync(join(SHARD_ROOT, 'data'), { recursive: true });
		};
		runtime.up = async () => { throw new Error('restart failed'); };
		const opId = 'op-backup-cleanup';
		createOperation(db, opId, 'BACKUP', SHARD_ID, 'minecraft', 'test-world');
		await createBackupShardHandler(ROOT, registry, runtime)(db, { id: opId, shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world' } as never);
		const op = getOp(db, opId);
		expect(op.status).toBe('failed');
		if (noData) expect(op.message).not.toBe('restart failed');
		else expect(op.message).toBe('restart failed');
	});

	it('marks the operation failed when a save command fails', async () => {
		runtime.execute = async () => ({ exitCode: 1, stdout: '', stderr: 'rcon failed' });
		const handler = createBackupShardHandler(ROOT, registry, runtime);
		const opId = 'op-backup-3';
		createOperation(db, opId, 'BACKUP', SHARD_ID, 'minecraft', 'test-world');

		await handler(db, { ...getOp(db, opId), id: opId, kind: 'BACKUP', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world' } as never);

		expect(getOp(db, opId).status).toBe('failed');
	});
});

describe('RESTORE operation', () => {
	it.each([false, true])('checks live state after extraction and never swaps before a confirmed stop (stop works: %s)', async (stopWorks) => {
		// Create a backup, then corrupt the live data.
		const created = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest: readManifest(SHARD_ROOT)!,
			consistencyMethod: 'save-commands',
			tmpWorkspace: join(ROOT, 'tmp', 'pre')
		});
		writeFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'corrupted-world');

		const handler = createRestoreShardHandler(ROOT, runtime);
		const opId = 'op-restore-1';
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');
		db.run('UPDATE operations SET details_json = ? WHERE id = ?', [JSON.stringify({ backupId: created.backupId }), opId]);
		const inspect = runtime.inspect.bind(runtime);
		runtime.state = 'stopped';
		runtime.inspect = async () => {
			if (getOp(db, opId).stage === 'extract') runtime.state = 'running';
			return inspect();
		};
		if (!stopWorks) runtime.stop = async () => { runtime.stopCalls++; };

		await handler(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson: JSON.stringify({ backupId: created.backupId }) } as never);

		const op = getOp(db, opId);
		expect(runtime.stopCalls).toBe(1);
		const previous = join(SHARD_ROOT, `data.pre-restore-${opId}`, 'world', 'level.dat');
		if (!stopWorks) {
			expect(op.status).toBe('failed');
			expect(readFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'utf8')).toBe('corrupted-world');
			expect(existsSync(previous)).toBe(false);
			return;
		}
		expect(op.status).toBe('succeeded');
		expect(readFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'utf8')).toBe('original-world');
		expect(readFileSync(previous, 'utf8')).toBe('corrupted-world');
		expect(runtime.upCalls).toBe(1);
	});

	it('keeps the pre-restore world when a crash between the swap renames is followed by startup cleanup', async () => {
		const created = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest: readManifest(SHARD_ROOT)!,
			consistencyMethod: 'save-commands',
			tmpWorkspace: join(ROOT, 'tmp', 'pre')
		});
		writeFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'pre-restore-world');

		const opId = randomUUID();
		const detailsJson = JSON.stringify({ backupId: created.backupId });
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');
		db.run('UPDATE operations SET details_json = ? WHERE id = ?', [detailsJson, opId]);
		await createRestoreShardHandler(ROOT, runtime)(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson } as never);

		// Rewind to the crash boundary: data/ moved aside, restored tree still in tmp/<op-id>,
		// operation still running when the process died.
		renameSync(join(SHARD_ROOT, 'data'), join(ROOT, 'tmp', opId, 'restored-data'));
		db.run(`UPDATE operations SET status = 'running' WHERE id = ?`, [opId]);

		// Startup: interrupt stale operations, then automatic reconciliation cleanup.
		interruptRunningOperations(db);
		await autoCleanupReconciliation(ROOT, db, runtime);

		expect(existsSync(join(ROOT, 'tmp', opId))).toBe(false);
		expect(readFileSync(join(SHARD_ROOT, `data.pre-restore-${opId}`, 'world', 'level.dat'), 'utf8')).toBe('pre-restore-world');
	});

	it.each(['RESTORE', 'UPDATE_SHARD'] as const)('moves the previous world back to data/ on startup after a %s crash between the renames', (kind) => {
		const opId = randomUUID();
		createOperation(db, opId, kind, SHARD_ID, 'minecraft', 'test-world');
		db.run(`UPDATE operations SET status = 'running' WHERE id = ?`, [opId]);
		// Crash boundary: data/ renamed aside, restored tree never moved in.
		renameSync(join(SHARD_ROOT, 'data'), join(SHARD_ROOT, `data.pre-restore-${opId}`));

		interruptRunningOperations(db);
		recoverInterruptedRestores(db, ROOT);

		expect(readFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'utf8')).toBe('original-world');
		expect(existsSync(join(SHARD_ROOT, `data.pre-restore-${opId}`))).toBe(false);
		const audit = db.query("SELECT target, details_json AS details FROM audit_log WHERE action = 'shard.restore.recovered'").get() as { target: string; details: string };
		expect(audit.target).toBe('test-world');
		expect(JSON.parse(audit.details).operationId).toBe(opId);
	});

	it('leaves data/ alone when an interrupted restore already swapped the restored tree in', () => {
		const opId = randomUUID();
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');
		db.run(`UPDATE operations SET status = 'interrupted' WHERE id = ?`, [opId]);
		mkdirSync(join(SHARD_ROOT, `data.pre-restore-${opId}`));

		recoverInterruptedRestores(db, ROOT);

		expect(readFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'utf8')).toBe('original-world');
		expect(existsSync(join(SHARD_ROOT, `data.pre-restore-${opId}`))).toBe(true);
	});

	it('after a successful restore prunes only copies from other succeeded restores', async () => {
		const created = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest: readManifest(SHARD_ROOT)!,
			consistencyMethod: 'save-commands',
			tmpWorkspace: join(ROOT, 'tmp', 'pre')
		});
		const copies: Record<string, string> = {};
		for (const status of ['succeeded', 'failed', 'interrupted']) {
			const id = randomUUID();
			createOperation(db, id, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');
			db.run('UPDATE operations SET status = ? WHERE id = ?', [status, id]);
			copies[status] = `data.pre-restore-${id}`;
		}
		copies.unknown = `data.pre-restore-${randomUUID()}`;
		for (const name of Object.values(copies)) mkdirSync(join(SHARD_ROOT, name));

		const opId = randomUUID();
		const detailsJson = JSON.stringify({ backupId: created.backupId });
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');
		await createRestoreShardHandler(ROOT, runtime)(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson } as never);

		expect(getOp(db, opId).status).toBe('succeeded');
		expect(existsSync(join(SHARD_ROOT, copies.succeeded))).toBe(false);
		for (const kept of [copies.failed, copies.interrupted, copies.unknown, `data.pre-restore-${opId}`]) {
			expect(existsSync(join(SHARD_ROOT, kept))).toBe(true);
		}
		const audit = db.query("SELECT details_json AS details FROM audit_log WHERE action = 'shard.restore.succeeded'").get() as { details: string };
		expect(JSON.parse(audit.details).prunedSafetyBackups).toEqual([copies.succeeded]);
	});

	it.each(['packA', 'packB'])('restores extra mods only when their installed pack matches %s', async (currentPin) => {
		const data = join(SHARD_ROOT, 'data');
		const manifest = { ...readManifest(SHARD_ROOT)!, driver: 'minecraft.modrinth' as const, game: { modpackProjectId: 'packP', modpackVersionId: 'packA' } };
		writeFileSync(join(data, '.modrinth-modpack-manifest.json'), JSON.stringify({ versionId: 'packA', files: [], dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' } }));
		installExtraMod(data, manifest, 'extra.jar', modJar('extra'));
		const created = await createBackupArchive({ shardRoot: SHARD_ROOT, manifest, consistencyMethod: 'stopped', tmpWorkspace: join(ROOT, 'tmp', 'prior') });
		writeFileSync(join(SHARD_ROOT, 'shard.json'), JSON.stringify({ ...manifest, game: { ...manifest.game, modpackVersionId: currentPin } }));
		rmSync(join(data, EXTRA_MODS_DIRECTORY), { recursive: true });
		registry.register(ModrinthDriver);
		const handler = createRestoreShardHandler(ROOT, runtime, undefined, registry);
		const opId = 'op-restore-extras';
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');
		await handler(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson: JSON.stringify({ backupId: created.backupId }) } as never);
		if (currentPin === 'packA') {
			expect(getOp(db, opId).status).toBe('succeeded');
			expect(readFileSync(join(data, EXTRA_MODS_DIRECTORY, 'extra.jar'))).toEqual(modJar('extra'));
			expect(readFileSync(join(SHARD_ROOT, 'compose.yaml'), 'utf8')).toContain('MODS: /extras');
			expect(runtime.upCalls).toBe(1);
		} else {
			expect(getOp(db, opId).status).toBe('failed');
			expect(existsSync(join(data, EXTRA_MODS_DIRECTORY))).toBe(false);
			expect(runtime.stopCalls).toBe(0);
		}
	});

	it('rejects a backup for a different shard without touching data', async () => {
		const created = await createBackupArchive({
			shardRoot: SHARD_ROOT,
			manifest: readManifest(SHARD_ROOT)!,
			consistencyMethod: 'save-commands',
			tmpWorkspace: join(ROOT, 'tmp', 'pre')
		});
		// Tamper with the backup manifest so it claims another shard.
		const manifestPath = join(SHARD_ROOT, 'backups', `${created.backupId}.json`);
		const tampered = JSON.parse(readFileSync(manifestPath, 'utf8'));
		tampered.shardId = 'other-shard-id';
		writeFileSync(manifestPath, JSON.stringify(tampered));

		const handler = createRestoreShardHandler(ROOT, runtime);
		const opId = 'op-restore-2';
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');

		await handler(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson: JSON.stringify({ backupId: created.backupId }) } as never);

		expect(getOp(db, opId).status).toBe('failed');
		expect(readFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'utf8')).toBe('original-world');
		expect(runtime.stopCalls).toBe(0);
	});

	it('fails without touching data when the backup id traverses outside backups/', async () => {
		const created = await createBackupArchive({ shardRoot: SHARD_ROOT, manifest: readManifest(SHARD_ROOT)!, consistencyMethod: 'save-commands', tmpWorkspace: join(ROOT, 'tmp', 'seed') });
		// Plant a matching manifest + archive one level up, as a /data upload could.
		copyFileSync(created.manifestPath, join(SHARD_ROOT, 'planted.json'));
		copyFileSync(created.archivePath, join(SHARD_ROOT, 'planted.tar.zst'));
		const handler = createRestoreShardHandler(ROOT, runtime);
		const opId = 'op-restore-traversal';
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');

		await handler(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson: JSON.stringify({ backupId: '../planted' }) } as never);

		expect(getOp(db, opId).status).toBe('failed');
		expect(readFileSync(join(SHARD_ROOT, 'data', 'world', 'level.dat'), 'utf8')).toBe('original-world');
		expect(runtime.stopCalls).toBe(0);
	});

	it('fails when the backup id is missing from details', async () => {
		const handler = createRestoreShardHandler(ROOT, runtime);
		const opId = 'op-restore-3';
		createOperation(db, opId, 'RESTORE', SHARD_ID, 'minecraft', 'test-world');

		await handler(db, { ...getOp(db, opId), id: opId, kind: 'RESTORE', shardId: SHARD_ID, shardType: 'minecraft', shardSlug: 'test-world', detailsJson: '{}' } as never);

		expect(getOp(db, opId).status).toBe('failed');
	});
});
