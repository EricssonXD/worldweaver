import { describe, it, expect, afterEach } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import { createImportSession, finalizeImportSession, updateImportOffset, getImportSession } from '../../../src/lib/server/adapters/persistence/import-store';
import { createOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { createVerifyImportHandler } from '../../../src/lib/server/operations/handlers/verify-import';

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
});
