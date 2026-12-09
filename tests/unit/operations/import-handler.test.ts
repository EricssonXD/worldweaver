import { describe, expect, it, afterEach } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import { createImportSession } from '../../../src/lib/server/adapters/persistence/import-store';
import { createOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { hashFile } from '../../../src/lib/server/adapters/backup/archive';
import { runProcess } from '../../../src/lib/server/adapters/runtime/process-runner';
import { writeManifest } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { createImportShardHandler } from '../../../src/lib/server/operations/handlers/import-shard';
import type { ContainerRuntime } from '../../../src/lib/server/contracts/container-runtime';

const root = `/tmp/worldweaver-import-apply-${process.pid}`;
const shardId = '3f2a1b4c-5d6e-4f80-9a1b-2c3d4e5f6a7b';
let db: Database;

afterEach(() => { db?.close(); rmSync(root, { recursive: true, force: true }); });

function runtime(): ContainerRuntime {
	return {
		inspect: async () => ({ containerName: 'ww-import', state: 'stopped', status: 'stopped', labels: {} }),
		stop: async () => {}, up: async () => {},
		validateCompose: async () => {}, pull: async () => {}, streamPull: () => new ReadableStream(),
		down: async () => {}, streamLogs: () => new ReadableStream(), execute: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
		kill: async () => {}, updateRestartPolicy: async () => {}, currentStats: async () => null,
		listManaged: async () => [], removeContainer: async () => {}
	} as ContainerRuntime;
}

async function seed(stagedContents = 'imported-world', layout: 'data' | 'container' | 'flat' = 'data'): Promise<{ archive: string; digest: string; size: number; data: string }> {
	mkdirSync(join(root, 'tmp', 'session-1'), { recursive: true });
	const legacy = layout !== 'data';
	const sourceRoot = { data: join(root, 'source', 'data', 'world'), container: join(root, 'source', 'server', 'worlds', 'world'), flat: join(root, 'source', 'server') }[layout];
	mkdirSync(sourceRoot, { recursive: true });
	writeFileSync(join(sourceRoot, 'level.dat'), stagedContents);
	if (legacy) writeFileSync(join(root, 'source', 'server', 'server.properties'), 'level-name=world');
	const tar = join(root, 'source.tar');
	const archive = join(root, 'tmp', 'session-1', 'archive.tar.zst');
	await runProcess({ executable: 'tar', args: ['--format=ustar', '-cf', tar, '-C', join(root, 'source'), legacy ? 'server' : 'data'], timeoutMs: 5000 });
	await runProcess({ executable: 'zstd', args: ['-q', '-f', '-o', archive, '--', tar], timeoutMs: 5000 });
	return { archive, digest: await hashFile(archive), size: statSync(archive).size, data: join(root, 'shards', 'minecraft', 'imported', 'data') };
}

function setupSession(archive: string, size: number, digest: string, state = 'applying', layout: Record<string, unknown> = { kind: 'data', rootPath: 'data' }): void {
	db = new Database(':memory:');
	applyTestMigrations(db); createOwner(db, 'admin', 'hash');
	createImportSession(db, { id: 'session-1', ownerId: 1, sourceMode: 'same_host', stagingPath: archive, expectedSize: size, expectedDigest: digest, expiresAt: '2099-01-01T00:00:00.000Z', reservationId: 'res-1' });
	db.run("INSERT INTO import_reservations (id, session_id, reserved_bytes, state, created_at) VALUES ('res-1', 'session-1', 1024 * 1024 * 1024, 'active', ?)", [new Date().toISOString()]);
	db.run(`UPDATE import_sessions SET target_shard_id = ?, apply_operation_id = 'apply-1', detected_inventory_json = '{}', selected_layout_json = ?, start_choice = 'stopped', state = ? WHERE id = 'session-1'`, [shardId, JSON.stringify({ ...layout, digest }), state]);
	createOperation(db, 'apply-1', 'IMPORT_APPLY', shardId, 'minecraft', 'imported');
	db.run('INSERT INTO mutation_leases (target_shard_id, session_id, owner_id, acquired_at) VALUES (?, ?, 1, ?)', [shardId, 'session-1', new Date().toISOString()]);
}

function seedTarget(dataFile?: string): string {
	const target = join(root, 'shards', 'minecraft', 'imported');
	mkdirSync(join(target, 'data'), { recursive: true });
	writeManifest(target, {
		schemaVersion: 1, id: shardId, slug: 'imported', displayName: 'Imported', driver: 'minecraft.paper',
		createdAt: '2026-01-01T00:00:00.000Z',
		runtime: { projectName: 'ww-imported', containerName: 'ww-import', image: 'itzg/minecraft-server:latest', resources: { memoryMb: 2048, cpuLimit: 1, pidsLimit: 128 }, ports: [{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' }] },
		game: { version: '1.21.1' }
	});
	if (dataFile) writeFileSync(join(target, 'data', dataFile), 'existing');
	return target;
}

function operation() {
	return { id: 'apply-1', kind: 'IMPORT_APPLY', shardId, shardType: 'minecraft', shardSlug: 'imported', status: 'running', stage: 'started', message: '', detailsJson: '{}', errorCode: null, createdAt: '', startedAt: '', finishedAt: null } as any;
}

describe('IMPORT_APPLY operation', () => {
	it('applies a verified archive while stopped and preserves target artifacts', async () => {
		const archive = await seed(); const target = seedTarget(); setupSession(archive.archive, archive.size, archive.digest);
		await createImportShardHandler(root, runtime())(db, operation());
		expect((db.query('SELECT status FROM operations WHERE id = ?').get('apply-1') as any).status).toBe('succeeded');
		expect((db.query('SELECT state FROM import_sessions WHERE id = ?').get('session-1') as any).state).toBe('applied_unverified');
		expect(readFileSync(join(target, 'data', 'world', 'level.dat'), 'utf8')).toBe('imported-world');
		expect(db.query("SELECT state FROM import_reservations WHERE id = 'res-1'").get()).toMatchObject({ state: 'released' });
		expect(readFileSync(join(target, 'shard.json'), 'utf8')).toContain('imported');
	});

	it('restarts a running target when extraction fails before the swap', async () => {
		const archive = await seed(); const target = seedTarget(); setupSession(archive.archive, archive.size, archive.digest);
		let restartCount = 0;
		const failingRuntime = {
			...runtime(),
			inspect: async () => ({ containerName: 'ww-import', state: 'running', status: 'running', labels: {} }),
			stop: async () => { writeFileSync(archive.archive, 'not-an-archive'); },
			up: async () => { restartCount++; }
		} as ContainerRuntime;
		const warnings: unknown[][] = [];
		const originalWarn = console.warn;
		console.warn = (...args: unknown[]) => { warnings.push(args); };
		try {
			await createImportShardHandler(root, failingRuntime)(db, operation());
		} finally {
			console.warn = originalWarn;
		}
		expect(warnings.find(([event]) => event === '[import] extract-failed')?.[1]).toMatchObject({ phase: 'detect-format' });
		expect(warnings.find(([event]) => event === '[import] apply-failed')?.[1]).toMatchObject({ stage: 'extract', internalMessage: 'Unsupported archive format; expected .tar.zst, .tar, or .zip' });
		expect(restartCount).toBe(1);
		expect((db.query('SELECT status FROM operations WHERE id = ?').get('apply-1') as any).status).toBe('failed');
		expect(existsSync(join(target, 'data', 'world', 'level.dat'))).toBe(false);
	});

	it('rejects a digest mismatch without touching target data', async () => {
		const archive = await seed(); const target = seedTarget(); setupSession(archive.archive, archive.size, createHash('sha256').update('wrong').digest('hex'));
		await createImportShardHandler(root, runtime())(db, operation());
		const failed = db.query('SELECT status, message, error_code FROM operations WHERE id = ?').get('apply-1') as any;
		expect(failed.error_code).toBe('IMPORT_CHECKSUM_MISMATCH');
		expect(failed.message).toBe('Import archive verification failed');
		expect((db.query('SELECT state FROM import_sessions WHERE id = ?').get('session-1') as any).state).toBe('failed');
		expect(existsSync(join(target, 'data', 'world', 'level.dat'))).toBe(false);
	});

	// The runtime reads data/world/level.dat; review normalizes every layout there, so apply must too.
	for (const [layout, selected] of [
		['container', { kind: 'worlds', rootPath: 'server', worldsPath: 'server/worlds', mode: 'named', source: 'container' }],
		['flat', { kind: 'worlds', rootPath: 'server', worldsPath: 'server', mode: 'direct', source: 'root' }]
	] as const) {
		it(`applies a selected ${layout} legacy layout into data/world without rediscovering roots`, async () => {
			const archive = await seed('legacy-world', layout); const target = seedTarget();
			setupSession(archive.archive, archive.size, archive.digest, 'applying', selected);
			await createImportShardHandler(root, runtime())(db, operation());
			expect((db.query('SELECT status FROM operations WHERE id = ?').get('apply-1') as any).status).toBe('succeeded');
			expect(readFileSync(join(target, 'data', 'world', 'level.dat'), 'utf8')).toBe('legacy-world');
			expect(existsSync(join(target, 'data', 'worlds'))).toBe(false);
			expect(existsSync(join(target, 'data', 'level.dat'))).toBe(false);
		});
	}

	it('rejects a non-empty newly created target', async () => {
		const archive = await seed(); const target = seedTarget('existing.txt'); setupSession(archive.archive, archive.size, archive.digest);
		await createImportShardHandler(root, runtime())(db, operation());
		expect((db.query('SELECT status FROM operations WHERE id = ?').get('apply-1') as any).status).toBe('failed');
		expect(readFileSync(join(target, 'data', 'existing.txt'), 'utf8')).toBe('existing');
	});

	it('keeps imported data when readiness fails', async () => {
		const archive = await seed(); const target = seedTarget(); setupSession(archive.archive, archive.size, archive.digest);
		db.run("UPDATE import_sessions SET start_choice = 'start' WHERE id = 'session-1'");
		await createImportShardHandler(root, runtime(), { connect: async () => { throw new Error('server is not listening'); } })(db, operation());
		const completed = db.query('SELECT status, message, error_code FROM operations WHERE id = ?').get('apply-1') as any;
		expect(completed).toEqual({ status: 'succeeded', message: 'Import applied, but server readiness check failed', error_code: null });
		expect((db.query('SELECT state, recovery_metadata_json FROM import_sessions WHERE id = ?').get('session-1') as any).state).toBe('applied_unverified');
		expect(JSON.parse((db.query('SELECT recovery_metadata_json FROM import_sessions WHERE id = ?').get('session-1') as any).recovery_metadata_json).readinessFailed).toBe(true);
		expect(readFileSync(join(target, 'data', 'world', 'level.dat'), 'utf8')).toBe('imported-world');
	});

	it('starts the selected direct runtime and records readiness success', async () => {
		const archive = await seed(); const target = seedTarget(); setupSession(archive.archive, archive.size, archive.digest);
		db.run("UPDATE import_sessions SET start_choice = 'start' WHERE id = 'session-1'");
		let starts = 0;
		let attempts = 0;
		const startingRuntime = { ...runtime(), up: async () => { starts++; } } as ContainerRuntime;
		await createImportShardHandler(root, startingRuntime, {
			connect: async () => {
				attempts++;
				if (attempts < 3) {
					const error = new Error('connection refused') as NodeJS.ErrnoException;
					error.code = 'ECONNREFUSED';
					throw error;
				}
			}
		})(db, operation());
		expect(starts).toBe(1);
		expect(attempts).toBe(3);
		expect((db.query('SELECT status FROM operations WHERE id = ?').get('apply-1') as any).status).toBe('succeeded');
		expect((db.query('SELECT state FROM import_sessions WHERE id = ?').get('session-1') as any).state).toBe('succeeded');
		expect(readFileSync(join(target, 'data', 'world', 'level.dat'), 'utf8')).toBe('imported-world');
	});
});
