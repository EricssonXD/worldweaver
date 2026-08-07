import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import {
	cancelOwnedImportSession,
	createSameHostImportSession,
	getImportSessionForOwner,
	listImportSources
} from '../../../src/lib/server/use-cases/imports/sessions';

const root = `/tmp/worldweaver-import-sessions-${process.pid}`;
let db: Database;

beforeEach(() => {
	rmSync(root, { recursive: true, force: true });
	mkdirSync(join(root, 'imports'), { recursive: true });
	db = new Database(':memory:');
	applyTestMigrations(db);
	createOwner(db, 'admin', 'hash');
});
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

describe('same-host import sessions', () => {
	it('lists only supported regular archive files and rejects arbitrary paths', async () => {
		writeFileSync(join(root, 'imports', 'world.tar.zst'), 'archive');
		writeFileSync(join(root, 'imports', 'world.tar'), 'archive');
		writeFileSync(join(root, 'imports', 'world.zip'), 'archive');
		writeFileSync(join(root, 'imports', 'notes.txt'), 'ignore');
		expect(listImportSources(root).map((source) => source.name)).toEqual(['world.tar', 'world.tar.zst', 'world.zip']);
		await expect(createSameHostImportSession({ db, root, ownerId: 1, sourceName: '../world.tar.zst', sourceStopped: true })).rejects.toMatchObject({ code: 'IMPORT_ARCHIVE_PATH_FORBIDDEN' });
	});

	it('stages an acknowledged source, records its digest, and isolates owners on read/cancel', async () => {
		const body = Buffer.from('archive bytes');
		writeFileSync(join(root, 'imports', 'world.tar.zst'), body);
		const session = await createSameHostImportSession({ db, root, ownerId: 1, sourceName: 'world.tar.zst', sourceStopped: true });
		expect(session.state).toBe('verifying');
		expect(session.expectedSize).toBe(body.length);
		expect(session.expectedDigest).toBe(createHash('sha256').update(body).digest('hex'));
		expect(() => getImportSessionForOwner({ db, id: session.id, ownerId: 2 })).toThrow(/not found/i);
		const cancelled = cancelOwnedImportSession({ db, root, id: session.id, ownerId: 1 });
		expect(cancelled.state).toBe('cancelled');
	});
});
