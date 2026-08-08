import { describe, it, expect, afterEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import { createImportSession, finalizeImportSession, updateImportOffset, getImportSession } from '../../../src/lib/server/adapters/persistence/import-store';
import { createOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { createVerifyImportHandler } from '../../../src/lib/server/operations/handlers/verify-import';
import { hashFile } from '../../../src/lib/server/adapters/backup/archive';

const root = `/tmp/worldweaver-import-verify-${process.pid}`;
let db: Database;
afterEach(() => { db?.close(); rmSync(root, { recursive: true, force: true }); });

describe('IMPORT_VERIFY operation', () => {
	it('fails safely and marks preflight_failed on digest mismatch', async () => {
		db = new Database(':memory:'); applyTestMigrations(db); createOwner(db, 'admin', 'hash');
		const staged = join(root, 'tmp', 'imports', 'session-1');
		mkdirSync(staged, { recursive: true });
		writeFileSync(join(staged, 'archive.tar.zst'), 'bad');
		createImportSession(db, { id: 'session-1', ownerId: 1, sourceMode: 'same_host', stagingPath: join(staged, 'archive.tar.zst'), expectedSize: 3, expectedDigest: '0'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' });
		updateImportOffset(db, 'session-1', 0, 3);
		finalizeImportSession(db, 'session-1', 'verify-1');
		const op = db.query('SELECT * FROM operations WHERE id = ?').get('verify-1') as any;
		await createVerifyImportHandler(root)(db, { ...op, id: 'verify-1', kind: 'IMPORT_VERIFY', shardId: null, shardType: null, shardSlug: null } as any);
		expect(getImportSession(db, 'session-1')?.state).toBe('preflight_failed');
		expect((db.query('SELECT status, error_code FROM operations WHERE id = ?').get('verify-1') as any).status).toBe('failed');
	});

	it('re-verifies the persisted layout instead of selecting another root', async () => {
		db = new Database(':memory:'); applyTestMigrations(db); createOwner(db, 'admin', 'hash');
		const source = join(root, 'source');
		mkdirSync(join(source, 'data', 'world'), { recursive: true });
		writeFileSync(join(source, 'data', 'world', 'level.dat'), 'world');
		const tar = join(root, 'source.tar');
		const staged = join(root, 'tmp', 'imports', 'session-2', 'archive.tar');
		mkdirSync(join(root, 'tmp', 'imports', 'session-2'), { recursive: true });
		execFileSync('tar', ['--format=ustar', '-cf', tar, '-C', source, 'data']);
		execFileSync('cp', [tar, staged]);
		const digest = await hashFile(staged);
		createImportSession(db, { id: 'session-2', ownerId: 1, sourceMode: 'same_host', stagingPath: staged, expectedSize: statSync(staged).size, expectedDigest: digest, expiresAt: '2099-01-01T00:00:00.000Z' });
		updateImportOffset(db, 'session-2', 0, statSync(staged).size);
		finalizeImportSession(db, 'session-2', 'verify-2');
		db.run('UPDATE import_sessions SET selected_layout_json = ? WHERE id = ?', [JSON.stringify({ kind: 'data', rootPath: 'data', digest, candidateId: 'persisted' }), 'session-2']);
		const op = db.query('SELECT * FROM operations WHERE id = ?').get('verify-2') as any;
		await createVerifyImportHandler(root)(db, { ...op, id: 'verify-2', kind: 'IMPORT_VERIFY', shardId: null, shardType: null, shardSlug: null } as any);
		const session = getImportSession(db, 'session-2');
		expect(session?.state).toBe('ready_to_create');
		expect(session?.selectedLayout).toMatchObject({ kind: 'data', rootPath: 'data', candidateId: 'persisted', digest });
	});
});
